import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { HORIZON_URLS } from './horizon.js';
import { publishAlertOnChain, signAlertAttestation, triggerEjectOnChain } from './soroban.js';
import { CanaryAlert, EjectorSeat, NetworkId, StoreState } from './types.js';

const MAINNET_USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const TESTNET_USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

export function resolveExitAsset(network: NetworkId, exitAsset: 'USDC' | 'XLM'): Asset {
  if (exitAsset === 'XLM') {
    return Asset.native();
  }
  const issuer = network === 'mainnet' ? MAINNET_USDC_ISSUER : TESTNET_USDC_ISSUER;
  return new Asset('USDC', issuer);
}

export function calculateMinExitAmount(estimatedAmount: string, slippageBps: number): string {
  const est = Number.parseFloat(estimatedAmount);
  if (!Number.isFinite(est) || est <= 0) {
    return '0';
  }
  const clampedBps = Math.max(0, Math.min(5000, Math.round(slippageBps)));
  const minVal = est * (1 - clampedBps / 10_000);
  if (minVal <= 0) {
    return '0';
  }
  return minVal.toFixed(7).replace(/\.?0+$/, '') || '0';
}

export async function quoteEscapeExit(params: {
  network: NetworkId;
  watchedCode: string;
  watchedIssuer: string;
  exitAsset: 'USDC' | 'XLM';
  amount: string;
  slippageBps?: number;
}): Promise<{
  hasLiquidity: boolean;
  estimatedExitAmount: string;
  suggestedMinExitAmount: string;
  pricePerUnit: string;
  path: string[];
  slippageBps: number;
}> {
  const slippageBps = Math.max(0, Math.min(5000, Math.round(params.slippageBps ?? 300)));
  const server = new Horizon.Server(HORIZON_URLS[params.network]);
  const sendAsset = new Asset(params.watchedCode, params.watchedIssuer);
  const destAsset = resolveExitAsset(params.network, params.exitAsset);

  try {
    const res = await server
      .strictSendPaths(sendAsset, params.amount, [destAsset])
      .limit(1)
      .call();
    const first = res.records[0];
    if (!first || !first.destination_amount) {
      return {
        hasLiquidity: false,
        estimatedExitAmount: '0',
        suggestedMinExitAmount: '0',
        pricePerUnit: '0',
        path: [],
        slippageBps,
      };
    }

    const estNum = Number.parseFloat(first.destination_amount);
    const inNum = Number.parseFloat(params.amount);
    const pricePerUnit =
      Number.isFinite(estNum) && Number.isFinite(inNum) && inNum > 0
        ? (estNum / inNum).toFixed(7).replace(/\.?0+$/, '')
        : '0';

    const hopLabels = (first.path || []).map((p) =>
      p.asset_type === 'native' ? 'XLM' : p.asset_code || 'UNKNOWN'
    );

    return {
      hasLiquidity: estNum > 0,
      estimatedExitAmount: first.destination_amount,
      suggestedMinExitAmount: calculateMinExitAmount(first.destination_amount, slippageBps),
      pricePerUnit,
      path: [params.watchedCode, ...hopLabels, params.exitAsset],
      slippageBps,
    };
  } catch {
    return {
      hasLiquidity: false,
      estimatedExitAmount: '0',
      suggestedMinExitAmount: '0',
      pricePerUnit: '0',
      path: [],
      slippageBps,
    };
  }
}

export async function buildUnsignedEscapeXdr(params: {
  network: NetworkId;
  owner: string;
  watchedCode: string;
  watchedIssuer: string;
  exitAsset: 'USDC' | 'XLM';
  amount: string;
  minExitAmount: string;
}): Promise<string> {
  const { network, owner, watchedCode, watchedIssuer, exitAsset, amount, minExitAmount } = params;
  const server = new Horizon.Server(HORIZON_URLS[network]);
  const networkPassphrase = network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET;

  let account;
  try {
    account = await server.loadAccount(owner);
  } catch {
    // Fallback dummy sequence if owner account is unfunded or Horizon is temporarily unreachable
    const dummy = new (await import('@stellar/stellar-sdk')).Account(owner, '0');
    account = dummy;
  }

  const sendAsset = new Asset(watchedCode, watchedIssuer);
  const destAsset = resolveExitAsset(network, exitAsset);

  // Discover SDEX liquidity path if available (falls back to direct [] path)
  let discoveredPath: Asset[] = [];
  try {
    const pathResult = await server
      .strictSendPaths(sendAsset, amount, [destAsset])
      .limit(1)
      .call();
    const first = pathResult.records[0];
    if (first?.path) {
      discoveredPath = first.path.map((p) =>
        p.asset_type === 'native'
          ? Asset.native()
          : new Asset(p.asset_code!, p.asset_issuer!)
      );
    }
  } catch {
    discoveredPath = [];
  }

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(
      Operation.pathPaymentStrictSend({
        sendAsset,
        sendAmount: amount,
        destination: owner,
        destAsset,
        destMin: minExitAmount,
        path: discoveredPath,
      })
    )
    .setTimeout(0)
    .build();

  return tx.toXDR();
}

export async function executeLiveTestnetEscape(
  state: StoreState,
  seat: EjectorSeat
): Promise<{ txHash?: string; note: string }> {
  const sandbox = state.sandbox;
  if (
    !sandbox ||
    !sandbox.active ||
    !sandbox.holderSecret ||
    seat.network !== 'testnet' ||
    seat.owner !== sandbox.holderPublic ||
    seat.watchedIssuer !== sandbox.issuerPublic
  ) {
    return {
      note: 'Non-custodial Ejector Seat condition met; ready for Soroban trigger_eject / signed XDR broadcast.',
    };
  }

  try {
    const server = new Horizon.Server(HORIZON_URLS.testnet);
    const holderKp = Keypair.fromSecret(sandbox.holderSecret);
    const account = await server.loadAccount(holderKp.publicKey());

    const sendAsset = new Asset(seat.watchedCode, seat.watchedIssuer);
    const destAsset = resolveExitAsset('testnet', seat.exitAsset);

    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.pathPaymentStrictSend({
          sendAsset,
          sendAmount: seat.amount,
          destination: holderKp.publicKey(),
          destAsset,
          destMin: seat.minExitAmount,
          path: [],
        })
      )
      .setTimeout(60)
      .build();

    tx.sign(holderKp);
    const res = await server.submitTransaction(tx);
    return {
      txHash: res.hash,
      note: `Executed real Testnet SDEX escape swap (${seat.amount} ${seat.watchedCode} -> ${seat.exitAsset})`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Testnet tx failed';
    return {
      note: `Triggered alert matched policy (Testnet SDEX execution note: ${msg})`,
    };
  }
}

export async function evaluateSeatsForAlert(
  state: StoreState,
  alert: CanaryAlert
): Promise<EjectorSeat[]> {
  const triggered: EjectorSeat[] = [];

  if (!alert.simulated && !alert.signature) {
    const attestation = signAlertAttestation(alert);
    if (attestation) {
      alert.watchtowerPubKey = attestation.watchtowerPubKey;
      alert.signature = attestation.signature;
    }
  }

  if (!alert.simulated && !alert.onChainTxHash) {
    const txHash = await publishAlertOnChain(alert);
    if (txHash) {
      alert.onChainTxHash = txHash;
    }
  }

  for (const seat of state.seats) {
    if (seat.status !== 'armed') continue;
    if (seat.assetId !== alert.assetId) continue;

    const maskMatches = (seat.triggerMask & alert.triggerMask) !== 0;
    const severityMatches = alert.severity >= seat.minSeverity;

    if (maskMatches && severityMatches) {
      const isSandboxSeat = Boolean(
        state.sandbox?.active &&
          state.sandbox.holderSecret &&
          seat.network === 'testnet' &&
          seat.owner === state.sandbox.holderPublic &&
          seat.watchedIssuer === state.sandbox.issuerPublic
      );
      const exec = isSandboxSeat
        ? await executeLiveTestnetEscape(state, seat)
        : await triggerEjectOnChain(seat);
      seat.status = 'triggered';
      seat.triggeredAt = new Date().toISOString();
      seat.triggeredByAlertId = alert.id;
      seat.executionTxHash = exec.txHash;
      seat.executionNote = exec.note;
      triggered.push(seat);
    }
  }

  return triggered;
}
