import {
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from '@stellar/stellar-sdk';
import { HORIZON_URLS } from './horizon.js';
import { CanaryAlert, EjectorSeat, NetworkId, SorobanStatus } from './types.js';

const SOROBAN_RPC_URLS: Record<NetworkId, string> = {
  testnet: process.env.SOROBAN_RPC_TESTNET || 'https://soroban-testnet.stellar.org',
  mainnet: process.env.SOROBAN_RPC_MAINNET || 'https://mainnet.sorobanrpc.com',
};

function getContractId(network: NetworkId): string | null {
  const id =
    network === 'mainnet'
      ? process.env.EJECTOR_CONTRACT_MAINNET
      : process.env.EJECTOR_CONTRACT_TESTNET;
  return id && /^C[A-Z2-7]{55}$/.test(id.trim()) ? id.trim() : null;
}

function getNetworkPassphrase(network: NetworkId): string {
  return network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET;
}

export function getSorobanStatus(network: NetworkId): SorobanStatus {
  const contractId = getContractId(network);
  return {
    configured: Boolean(contractId),
    contractId,
    rpcUrl: SOROBAN_RPC_URLS[network],
    watchtowerConfigured: Boolean(process.env.WATCHTOWER_SECRET),
    fillerConfigured: Boolean(process.env.FILLER_SECRET),
  };
}

/**
 * Convert decimal string (up to 7 decimal places) into Stellar stroops (i128/bigint)
 * without floating-point precision loss.
 */
export function toStroops(amount: string): bigint {
  const cleaned = amount.trim();
  if (!/^\d+(\.\d+)?$/.test(cleaned)) {
    throw new Error(`Invalid Stellar amount: ${amount}`);
  }
  const [whole, frac = ''] = cleaned.split('.');
  const paddedFrac = (frac + '0000000').slice(0, 7);
  return BigInt(whole) * 10_000_000n + BigInt(paddedFrac);
}

export function fromStroops(stroops: bigint): string {
  if (stroops <= 0n) return '0';
  const whole = stroops / 10_000_000n;
  const frac = (stroops % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/**
 * Clamp `amountIn` to the owner's available balance and scale `minExit` using
 * ceiling division so it matches the Soroban contract's proportional slippage check.
 */
export function computeProportionalExitAmounts(
  seatAmountStroops: bigint,
  minExitStroops: bigint,
  availableBalanceStroops: bigint
): { amountIn: bigint; minExit: bigint } | null {
  if (seatAmountStroops <= 0n || availableBalanceStroops <= 0n) {
    return null;
  }
  const amountIn =
    availableBalanceStroops < seatAmountStroops
      ? availableBalanceStroops
      : seatAmountStroops;
  const minExit =
    (minExitStroops * amountIn + seatAmountStroops - 1n) / seatAmountStroops;
  return { amountIn, minExit };
}

function buildAttestationPayload(alert: CanaryAlert): Buffer {
  return Buffer.from(
    `${alert.network}:${alert.assetId}:${alert.triggerMask}:${alert.severity}:${alert.evidenceHash}:${alert.ledgerSequence}`,
    'utf8'
  );
}

export function signAlertAttestation(
  alert: CanaryAlert
): { watchtowerPubKey: string; signature: string } | null {
  const secret = process.env.WATCHTOWER_SECRET?.trim();
  if (!secret) return null;
  try {
    const kp = Keypair.fromSecret(secret);
    const sig = kp.sign(buildAttestationPayload(alert));
    return {
      watchtowerPubKey: kp.publicKey(),
      signature: sig.toString('hex'),
    };
  } catch {
    return null;
  }
}

export function verifyAlertAttestation(alert: CanaryAlert): boolean {
  if (!alert.watchtowerPubKey || !alert.signature) return false;
  try {
    const kp = Keypair.fromPublicKey(alert.watchtowerPubKey);
    return kp.verify(
      buildAttestationPayload(alert),
      Buffer.from(alert.signature, 'hex')
    );
  } catch {
    return false;
  }
}

async function fetchOwnerAssetBalanceStroops(
  network: NetworkId,
  owner: string,
  code: string,
  issuer: string
): Promise<bigint | null> {
  try {
    const server = new Horizon.Server(HORIZON_URLS[network]);
    const account = await server.loadAccount(owner);
    const match = account.balances.find((b) => {
      if (code === 'XLM' && !issuer) {
        return b.asset_type === 'native';
      }
      return (
        'asset_code' in b &&
        'asset_issuer' in b &&
        b.asset_code === code &&
        b.asset_issuer === issuer
      );
    });
    if (!match) return 0n;
    return toStroops(match.balance);
  } catch {
    return null;
  }
}

function resolveSacContractId(
  network: NetworkId,
  code: string,
  issuer: string
): string {
  const asset =
    code === 'XLM' && !issuer ? Asset.native() : new Asset(code, issuer);
  return asset.contractId(getNetworkPassphrase(network));
}

function resolveExitSacContractId(
  network: NetworkId,
  exitAsset: 'USDC' | 'XLM'
): string {
  const passphrase = getNetworkPassphrase(network);
  if (exitAsset === 'XLM') {
    return Asset.native().contractId(passphrase);
  }
  const usdcIssuer =
    network === 'mainnet'
      ? 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'
      : 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
  return new Asset('USDC', usdcIssuer).contractId(passphrase);
}

async function prepareOrFallbackXdr(
  network: NetworkId,
  tx: ReturnType<TransactionBuilder['build']>
): Promise<string> {
  try {
    const server = new rpc.Server(SOROBAN_RPC_URLS[network]);
    const prepared = await server.prepareTransaction(tx);
    return prepared.toXDR();
  } catch {
    return tx.toXDR();
  }
}

export async function buildSacApproveXdr(params: {
  network: NetworkId;
  owner: string;
  watchedCode: string;
  watchedIssuer: string;
  amount: string;
}): Promise<string | undefined> {
  const contractId = getContractId(params.network);
  if (!contractId) return undefined;

  const server = new rpc.Server(SOROBAN_RPC_URLS[params.network]);
  const account = await server.getAccount(params.owner).catch(async () => {
    const { Account } = await import('@stellar/stellar-sdk');
    return new Account(params.owner, '0');
  });

  const sacId = resolveSacContractId(
    params.network,
    params.watchedCode,
    params.watchedIssuer
  );
  const sac = new Contract(sacId);
  const ledgerInfo = await server.getLatestLedger().catch(() => ({ sequence: 1000 }));
  const expirationLedger = ledgerInfo.sequence + 100_000;

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: getNetworkPassphrase(params.network),
  })
    .addOperation(
      sac.call(
        'approve',
        new Address(params.owner).toScVal(),
        new Address(contractId).toScVal(),
        nativeToScVal(toStroops(params.amount), { type: 'i128' }),
        nativeToScVal(expirationLedger, { type: 'u32' })
      )
    )
    .setTimeout(300)
    .build();

  return prepareOrFallbackXdr(params.network, tx);
}

export async function buildSorobanArmSeatXdr(params: {
  network: NetworkId;
  owner: string;
  watchedCode: string;
  watchedIssuer: string;
  exitAsset: 'USDC' | 'XLM';
  amount: string;
  minExitAmount: string;
  triggerMask: number;
  minSeverity: number;
}): Promise<string | undefined> {
  const contractId = getContractId(params.network);
  if (!contractId) return undefined;

  const server = new rpc.Server(SOROBAN_RPC_URLS[params.network]);
  const account = await server.getAccount(params.owner).catch(async () => {
    const { Account } = await import('@stellar/stellar-sdk');
    return new Account(params.owner, '0');
  });

  const contract = new Contract(contractId);
  const watchedSac = resolveSacContractId(
    params.network,
    params.watchedCode,
    params.watchedIssuer
  );
  const exitSac = resolveExitSacContractId(params.network, params.exitAsset);

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: getNetworkPassphrase(params.network),
  })
    .addOperation(
      contract.call(
        'arm_seat',
        new Address(params.owner).toScVal(),
        new Address(watchedSac).toScVal(),
        new Address(exitSac).toScVal(),
        nativeToScVal(toStroops(params.amount), { type: 'i128' }),
        nativeToScVal(toStroops(params.minExitAmount), { type: 'i128' }),
        nativeToScVal(params.triggerMask, { type: 'u32' }),
        nativeToScVal(params.minSeverity, { type: 'u32' })
      )
    )
    .setTimeout(300)
    .build();

  return prepareOrFallbackXdr(params.network, tx);
}

async function submitSorobanInvocation(
  network: NetworkId,
  signer: Keypair,
  op: xdr.Operation
): Promise<string | undefined> {
  const server = new rpc.Server(SOROBAN_RPC_URLS[network]);
  const account = await server.getAccount(signer.publicKey());

  const built = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: getNetworkPassphrase(network),
  })
    .addOperation(op)
    .setTimeout(60)
    .build();

  const prepared = await server.prepareTransaction(built);
  prepared.sign(signer);
  const sendRes = await server.sendTransaction(prepared);
  if (sendRes.status === 'ERROR') {
    throw new Error(`Soroban sendTransaction failed: ${sendRes.hash}`);
  }
  return sendRes.hash;
}

export async function publishAlertOnChain(
  alert: CanaryAlert
): Promise<string | undefined> {
  const contractId = getContractId(alert.network);
  const secret = process.env.WATCHTOWER_SECRET;
  if (!contractId || !secret) return undefined;

  try {
    const reporter = Keypair.fromSecret(secret.trim());
    const contract = new Contract(contractId);
    const assetSac = resolveSacContractId(alert.network, alert.code, alert.issuer);
    const evidenceBytes = Buffer.from(alert.evidenceHash, 'hex');

    const op = contract.call(
      'publish_alert',
      new Address(reporter.publicKey()).toScVal(),
      new Address(assetSac).toScVal(),
      nativeToScVal(alert.triggerMask, { type: 'u32' }),
      nativeToScVal(alert.severity, { type: 'u32' }),
      xdr.ScVal.scvBytes(evidenceBytes)
    );

    return await submitSorobanInvocation(alert.network, reporter, op);
  } catch (err) {
    console.error('[Soroban] publish_alert failed:', err);
    return undefined;
  }
}

export async function triggerEjectOnChain(
  seat: EjectorSeat
): Promise<{ txHash?: string; note: string }> {
  const contractId = getContractId(seat.network);
  const secret = process.env.FILLER_SECRET;
  if (!contractId || !secret) {
    return {
      note: 'Non-custodial Ejector Seat condition met; ready for Soroban trigger_eject / signed XDR broadcast.',
    };
  }

  try {
    const filler = Keypair.fromSecret(secret.trim());
    const contract = new Contract(contractId);
    const watchedSac = resolveSacContractId(
      seat.network,
      seat.watchedCode,
      seat.watchedIssuer
    );

    const seatMaxStroops = toStroops(seat.amount);
    const seatMinExitStroops = toStroops(seat.minExitAmount);
    const liveBalance = await fetchOwnerAssetBalanceStroops(
      seat.network,
      seat.owner,
      seat.watchedCode,
      seat.watchedIssuer
    );

    let amountInStroops = seatMaxStroops;
    let minExitStroops = seatMinExitStroops;
    if (liveBalance !== null) {
      const clamped = computeProportionalExitAmounts(
        seatMaxStroops,
        seatMinExitStroops,
        liveBalance
      );
      if (!clamped) {
        return {
          note: `Skipped trigger_eject: owner ${seat.owner} holds 0 ${seat.watchedCode}.`,
        };
      }
      amountInStroops = clamped.amountIn;
      minExitStroops = clamped.minExit;
    }

    const op = contract.call(
      'trigger_eject',
      new Address(seat.owner).toScVal(),
      new Address(watchedSac).toScVal(),
      new Address(filler.publicKey()).toScVal(),
      nativeToScVal(amountInStroops, { type: 'i128' }),
      nativeToScVal(minExitStroops, { type: 'i128' })
    );

    const txHash = await submitSorobanInvocation(seat.network, filler, op);
    let unwindNote = '';
    if (txHash && process.env.FILLER_AUTO_UNWIND === 'true') {
      const unwindHash = await unwindFillerInventoryOnSdex({
        network: seat.network,
        filler,
        watchedCode: seat.watchedCode,
        watchedIssuer: seat.watchedIssuer,
        exitAsset: seat.exitAsset,
        amount: fromStroops(amountInStroops),
        minExitAmount: fromStroops(minExitStroops),
      });
      if (unwindHash) {
        unwindNote = ` · SDEX unwind tx ${unwindHash.slice(0, 8)}`;
      }
    }
    const partialTag =
      amountInStroops < seatMaxStroops
        ? ` (partial balance-clamped exit)`
        : '';
    return {
      txHash,
      note: `Submitted Soroban trigger_eject via filler relayer${partialTag}${unwindNote}`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Soroban trigger_eject failed';
    return {
      note: `Triggered alert matched policy (Soroban relayer note: ${msg})`,
    };
  }
}

export async function submitSignedXdr(
  network: NetworkId,
  signedXdr: string,
  target: 'horizon' | 'soroban' = 'horizon'
): Promise<{ hash: string; status: string }> {
  const passphrase = getNetworkPassphrase(network);
  const tx = TransactionBuilder.fromXDR(signedXdr, passphrase);

  if (target === 'soroban') {
    const server = new rpc.Server(SOROBAN_RPC_URLS[network]);
    const res = await server.sendTransaction(tx);
    if (res.status === 'ERROR') {
      throw new Error(`Soroban transaction rejected (${res.hash})`);
    }
    return { hash: res.hash, status: res.status };
  }

  const horizon = new Horizon.Server(HORIZON_URLS[network]);
  const res = await horizon.submitTransaction(tx);
  return { hash: res.hash, status: 'SUCCESS' };
}

async function unwindFillerInventoryOnSdex(params: {
  network: NetworkId;
  filler: Keypair;
  watchedCode: string;
  watchedIssuer: string;
  exitAsset: 'USDC' | 'XLM';
  amount: string;
  minExitAmount: string;
}): Promise<string | undefined> {
  try {
    const server = new Horizon.Server(HORIZON_URLS[params.network]);
    const account = await server.loadAccount(params.filler.publicKey());
    const sendAsset = new Asset(params.watchedCode, params.watchedIssuer);
    const destAsset =
      params.exitAsset === 'XLM'
        ? Asset.native()
        : new Asset(
            'USDC',
            params.network === 'mainnet'
              ? 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'
              : 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
          );

    const paths = await server
      .strictSendPaths(sendAsset, params.amount, [destAsset])
      .limit(1)
      .call()
      .catch(() => ({ records: [] }));
    const discoveredPath = (paths.records[0]?.path || []).map((p) =>
      p.asset_type === 'native'
        ? Asset.native()
        : new Asset(p.asset_code!, p.asset_issuer!)
    );

    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: getNetworkPassphrase(params.network),
    })
      .addOperation(
        (await import('@stellar/stellar-sdk')).Operation.pathPaymentStrictSend({
          sendAsset,
          sendAmount: params.amount,
          destination: params.filler.publicKey(),
          destAsset,
          destMin: params.minExitAmount,
          path: discoveredPath,
        })
      )
      .setTimeout(60)
      .build();

    tx.sign(params.filler);
    const res = await server.submitTransaction(tx);
    return res.hash;
  } catch (err) {
    console.error('[Soroban] SDEX filler unwind failed:', err);
    return undefined;
  }
}

export async function extendSeatTtlOnChain(
  seat: EjectorSeat
): Promise<string | undefined> {
  const contractId = getContractId(seat.network);
  const secret = process.env.FILLER_SECRET || process.env.WATCHTOWER_SECRET;
  if (!contractId || !secret) return undefined;

  try {
    const keeper = Keypair.fromSecret(secret.trim());
    const contract = new Contract(contractId);
    const watchedSac = resolveSacContractId(
      seat.network,
      seat.watchedCode,
      seat.watchedIssuer
    );
    const op = contract.call(
      'extend_seat_ttl',
      new Address(seat.owner).toScVal(),
      new Address(watchedSac).toScVal()
    );
    return await submitSorobanInvocation(seat.network, keeper, op);
  } catch (err) {
    console.error('[Soroban] extend_seat_ttl failed:', err);
    return undefined;
  }
}

export async function runSeatTtlKeeper(
  seats: EjectorSeat[]
): Promise<Array<{ seatId: string; network: NetworkId; assetId: string; txHash: string }>> {
  const extended: Array<{
    seatId: string;
    network: NetworkId;
    assetId: string;
    txHash: string;
  }> = [];

  for (const seat of seats) {
    if (seat.status !== 'armed') continue;
    if (!getContractId(seat.network)) continue;
    const txHash = await extendSeatTtlOnChain(seat);
    if (txHash) {
      extended.push({
        seatId: seat.id,
        network: seat.network,
        assetId: seat.assetId,
        txHash,
      });
    }
  }
  return extended;
}
