import assert from 'node:assert/strict';
import test from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import {
  computeProportionalExitAmounts,
  fromStroops,
  getSorobanStatus,
  runSeatTtlKeeper,
  signAlertAttestation,
  toStroops,
  verifyAlertAttestation,
} from './soroban.js';
import { renderTrustBadgeSvg } from './trustBadge.js';
import { CanaryAlert } from './types.js';

test('toStroops converts decimal amounts to 7-decimal stroops without float drift', () => {
  assert.equal(toStroops('1'), 10_000_000n);
  assert.equal(toStroops('12.3456789'), 123_456_789n);
  assert.equal(toStroops('0.0000001'), 1n);
  assert.equal(toStroops('1000.5'), 10_005_000_000n);
});

test('toStroops rejects invalid Stellar amount strings', () => {
  assert.throws(() => toStroops('-10'), /Invalid Stellar amount/);
  assert.throws(() => toStroops('abc'), /Invalid Stellar amount/);
  assert.throws(() => toStroops(''), /Invalid Stellar amount/);
});

test('getSorobanStatus reports unconfigured when contract env is absent', () => {
  const prev = process.env.EJECTOR_CONTRACT_TESTNET;
  delete process.env.EJECTOR_CONTRACT_TESTNET;
  try {
    const status = getSorobanStatus('testnet');
    assert.equal(status.configured, false);
    assert.equal(status.contractId, null);
  } finally {
    if (prev !== undefined) {
      process.env.EJECTOR_CONTRACT_TESTNET = prev;
    }
  }
});

test('computeProportionalExitAmounts clamps partial balance and preserves ceiling slippage floor', () => {
  // Seat armed for 100 tokens -> min 90 exit, but owner only has 50 tokens left
  const res = computeProportionalExitAmounts(1_000_000_000n, 900_000_000n, 500_000_000n);
  assert.deepEqual(res, { amountIn: 500_000_000n, minExit: 450_000_000n });

  // Zero balance returns null so relayer skips instead of reverting
  assert.equal(computeProportionalExitAmounts(1_000_000_000n, 900_000_000n, 0n), null);
});

test('signAlertAttestation and verifyAlertAttestation round-trip Ed25519 signature', () => {
  const kp = Keypair.random();
  const prev = process.env.WATCHTOWER_SECRET;
  process.env.WATCHTOWER_SECRET = kp.secret();
  try {
    const alert: CanaryAlert = {
      id: 'alt_test1',
      assetId: 'mainnet:USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
      network: 'mainnet',
      code: 'USDC',
      issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
      triggerType: 'FLAG_TOGGLE',
      triggerMask: 2,
      severity: 95,
      title: 'Test alert',
      details: 'Test details',
      evidenceHash: 'ab'.repeat(32),
      ledgerSequence: 12345,
      createdAt: '2026-12-26T00:00:00.000Z',
      simulated: false,
    };
    const sig = signAlertAttestation(alert);
    assert.ok(sig);
    assert.equal(sig.watchtowerPubKey, kp.publicKey());
    assert.equal(verifyAlertAttestation({ ...alert, ...sig }), true);
    assert.equal(verifyAlertAttestation({ ...alert, ...sig, severity: 10 }), false);
  } finally {
    if (prev !== undefined) process.env.WATCHTOWER_SECRET = prev;
    else delete process.env.WATCHTOWER_SECRET;
  }
});

test('renderTrustBadgeSvg escapes XML and renders grade and score', () => {
  const svg = renderTrustBadgeSvg({
    code: 'USDC<1>',
    grade: 'A+',
    score: 100,
    watched: true,
  });
  assert.ok(svg.includes('USDC&lt;1&gt;'));
  assert.ok(svg.includes('A+ (100/100)'));
  assert.ok(svg.includes('#10b981'));
});

test('fromStroops converts stroops back to trimmed Stellar decimal strings', () => {
  assert.equal(fromStroops(10_000_000n), '1');
  assert.equal(fromStroops(123_456_789n), '12.3456789');
  assert.equal(fromStroops(10_005_000_000n), '1000.5');
  assert.equal(fromStroops(0n), '0');
});

test('runSeatTtlKeeper returns empty list when Soroban contract env is not configured', async () => {
  const prev = process.env.EJECTOR_CONTRACT_MAINNET;
  delete process.env.EJECTOR_CONTRACT_MAINNET;
  try {
    const res = await runSeatTtlKeeper([
      {
        id: 'seat_1',
        network: 'mainnet',
        owner: 'GABC',
        assetId: 'mainnet:USDC:GDEF',
        watchedCode: 'USDC',
        watchedIssuer: 'GDEF',
        exitAsset: 'XLM',
        amount: '100',
        minExitAmount: '90',
        triggerMask: 2,
        minSeverity: 80,
        status: 'armed',
        unsignedXdr: 'AAAA',
        sorobanCallParams: {
          method: 'arm_seat',
          watchedCode: 'USDC',
          exitAsset: 'XLM',
          maxAmount: '100',
          minExitAmount: '90',
          triggerMask: 2,
          minSeverity: 80,
        },
        createdAt: '2026-12-26T00:00:00.000Z',
      },
    ]);
    assert.deepEqual(res, []);
  } finally {
    if (prev !== undefined) process.env.EJECTOR_CONTRACT_MAINNET = prev;
  }
});
