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
        path: [],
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

  for (const seat of state.seats) {
    if (seat.status !== 'armed') continue;
    if (seat.assetId !== alert.assetId) continue;

    const maskMatches = (seat.triggerMask & alert.triggerMask) !== 0;
    const severityMatches = alert.severity >= seat.minSeverity;

    if (maskMatches && severityMatches) {
      const exec = await executeLiveTestnetEscape(state, seat);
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
