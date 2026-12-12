import {
  Asset,
  AuthClawbackEnabledFlag,
  AuthFlag,
  AuthRevocableFlag,
  BASE_FEE,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { HORIZON_URLS } from './horizon.js';
import { StoreState, WatchedAsset } from './types.js';

const FRIENDBOT_URL = 'https://friendbot.stellar.org';

async function fundWithFriendbot(publicKey: string): Promise<void> {
  const res = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Friendbot failed for ${publicKey}: ${res.status} ${text}`);
  }
}

export async function createTestnetSandbox(state: StoreState): Promise<{
  asset: WatchedAsset;
  issuerPublic: string;
  holderPublic: string;
  setupTxHash: string;
}> {
  const server = new Horizon.Server(HORIZON_URLS.testnet);
  const issuerKp = Keypair.random();
  const holderKp = Keypair.random();

  await Promise.all([
    fundWithFriendbot(issuerKp.publicKey()),
    fundWithFriendbot(holderKp.publicKey()),
  ]);

  const assetCode = 'CNRY';
  const cnryAsset = new Asset(assetCode, issuerKp.publicKey());

  // 1. Holder establishes trustline to CNRY
  const holderAccount = await server.loadAccount(holderKp.publicKey());
  const trustTx = new TransactionBuilder(holderAccount, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.changeTrust({
        asset: cnryAsset,
        limit: '1000000',
      })
    )
    .setTimeout(60)
    .build();
  trustTx.sign(holderKp);
  await server.submitTransaction(trustTx);

  // 2. Issuer mints 1000 CNRY to holder & posts an SDEX buyback offer (CNRY -> XLM)
  //    so an automated exit pathPaymentStrictSend has real on-chain Testnet liquidity!
  const issuerAccount = await server.loadAccount(issuerKp.publicKey());
  const setupTx = new TransactionBuilder(issuerAccount, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.payment({
        destination: holderKp.publicKey(),
        asset: cnryAsset,
        amount: '1000',
      })
    )
    .addOperation(
      Operation.manageBuyOffer({
        selling: Asset.native(),
        buying: cnryAsset,
        buyAmount: '500',
        price: '1',
      })
    )
    .setTimeout(60)
    .build();
  setupTx.sign(issuerKp);
  const setupRes = await server.submitTransaction(setupTx);

  const assetId = `testnet:${assetCode}:${issuerKp.publicKey()}`;

  // Remove any old sandbox asset
  state.assets = state.assets.filter((a) => !a.isSandbox);

  const watchedAsset: WatchedAsset = {
    id: assetId,
    network: 'testnet',
    code: assetCode,
    issuer: issuerKp.publicKey(),
    label: 'Canary Sandbox Token (Live Testnet)',
    addedAt: new Date().toISOString(),
    isSandbox: true,
  };
  state.assets.unshift(watchedAsset);

  state.sandbox = {
    active: true,
    issuerPublic: issuerKp.publicKey(),
    issuerSecret: issuerKp.secret(),
    holderPublic: holderKp.publicKey(),
    holderSecret: holderKp.secret(),
    assetCode,
    assetId,
    createdAt: new Date().toISOString(),
    lastTxHash: setupRes.hash,
    lastAction: 'created',
  };

  return {
    asset: watchedAsset,
    issuerPublic: issuerKp.publicKey(),
    holderPublic: holderKp.publicKey(),
    setupTxHash: setupRes.hash,
  };
}

export async function mutateTestnetSandbox(
  state: StoreState,
  action: 'enable_clawback' | 'rotate_signer' | 'mint_spike'
): Promise<{ txHash: string; action: string }> {
  const sandbox = state.sandbox;
  if (!sandbox || !sandbox.active || !sandbox.issuerSecret || !sandbox.holderPublic) {
    throw new Error('Testnet Sandbox is not initialized yet. Create it first.');
  }

  const server = new Horizon.Server(HORIZON_URLS.testnet);
  const issuerKp = Keypair.fromSecret(sandbox.issuerSecret);
  const issuerAccount = await server.loadAccount(issuerKp.publicKey());

  const builder = new TransactionBuilder(issuerAccount, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  });

  if (action === 'enable_clawback') {
    builder.addOperation(
      Operation.setOptions({
        setFlags: (AuthRevocableFlag | AuthClawbackEnabledFlag) as AuthFlag,
      })
    );
  } else if (action === 'rotate_signer') {
    const newSigner = Keypair.random();
    builder.addOperation(
      Operation.setOptions({
        signer: {
          ed25519PublicKey: newSigner.publicKey(),
          weight: 10,
        },
        medThreshold: 5,
        highThreshold: 10,
      })
    );
  } else if (action === 'mint_spike') {
    const cnryAsset = new Asset(sandbox.assetCode, sandbox.issuerPublic);
    builder.addOperation(
      Operation.payment({
        destination: sandbox.holderPublic,
        asset: cnryAsset,
        amount: '5000',
      })
    );
  }

  const tx = builder.setTimeout(60).build();
  tx.sign(issuerKp);
  const res = await server.submitTransaction(tx);

  sandbox.lastTxHash = res.hash;
  sandbox.lastAction = action;

  return { txHash: res.hash, action };
}
