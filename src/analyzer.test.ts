import assert from 'node:assert/strict';
import test from 'node:test';
import { computeRiskBreakdown, diffSnapshots } from './analyzer.js';
import { AssetSnapshot } from './types.js';

function makeSnapshot(overrides: Partial<AssetSnapshot> = {}): AssetSnapshot {
  const base: Omit<AssetSnapshot, 'risk'> = {
    id: 'snap_1',
    assetId: 'mainnet:USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    network: 'mainnet',
    code: 'USDC',
    issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    checkedAt: '2026-12-14T00:00:00.000Z',
    ledgerSequence: 1000,
    flags: {
      authRequired: false,
      authRevocable: false,
      authImmutable: true,
      authClawbackEnabled: false,
    },
    signers: [
      { key: 'GKEY1', weight: 1, type: 'ed25519_public_key' },
      { key: 'GKEY2', weight: 1, type: 'ed25519_public_key' },
    ],
    thresholds: { low: 1, med: 2, high: 2 },
    homeDomain: 'example.com',
    toml: {
      domain: 'example.com',
      url: 'https://example.com/.well-known/stellar.toml',
      reachable: true,
      sha256: 'abc123',
      assetListed: true,
    },
    supply: '1000000',
    numAccounts: 100,
    xlmBidDepth: '5000.00',
  };
  const merged = { ...base, ...overrides };
  return {
    ...merged,
    risk: overrides.risk ?? computeRiskBreakdown(merged, 0),
  };
}

test('computeRiskBreakdown scores clean multisig immutable asset at 100 A+', () => {
  const snap = makeSnapshot();
  assert.equal(snap.risk.score, 100);
  assert.equal(snap.risk.grade, 'A+');
});

test('computeRiskBreakdown penalizes clawback, single signer, unlisted TOML, and recent alerts', () => {
  const base = makeSnapshot({
    flags: {
      authRequired: false,
      authRevocable: true,
      authImmutable: false,
      authClawbackEnabled: true,
    },
    signers: [{ key: 'GKEY1', weight: 1, type: 'ed25519_public_key' }],
    toml: {
      domain: 'example.com',
      url: 'https://example.com/.well-known/stellar.toml',
      reachable: true,
      sha256: 'abc123',
      assetListed: false,
    },
  });
  const risk = computeRiskBreakdown(base, 1);
  // 100 - 28 (clawback) - 20 (revocable) - 12 (mutable) - 18 (single) - 8 (unlisted) - 25 (alerts) = 0 (clamped)
  assert.equal(risk.score, 0);
  assert.equal(risk.grade, 'F');
  assert.ok(risk.factors.some((f) => f.code === 'TOML_ASSET_UNLISTED'));
});

test('diffSnapshots detects flag toggle, signer change, TOML takedown, and TOML delist', () => {
  const prev = makeSnapshot();
  const next = makeSnapshot({
    flags: {
      authRequired: false,
      authRevocable: true,
      authImmutable: true,
      authClawbackEnabled: true,
    },
    signers: [{ key: 'GROGUE', weight: 10, type: 'ed25519_public_key' }],
    toml: {
      domain: 'example.com',
      url: 'https://example.com/.well-known/stellar.toml',
      reachable: false,
      sha256: null,
      assetListed: false,
      error: 'HTTP 404',
    },
  });

  const alerts = diffSnapshots(prev, next);
  const types = new Set(alerts.map((a) => a.triggerType));
  assert.ok(types.has('FLAG_TOGGLE'));
  assert.ok(types.has('SIGNER_CHANGE'));
  assert.ok(types.has('TOML_TAMPER'));
});

test('computeRiskBreakdown does not penalize compliance flags under regulated profile', () => {
  const regulated = makeSnapshot({
    governanceProfile: 'regulated',
    flags: {
      authRequired: true,
      authRevocable: true,
      authImmutable: false,
      authClawbackEnabled: true,
    },
  });
  const risk = computeRiskBreakdown(regulated, 0);
  assert.equal(risk.score, 100);
  assert.equal(risk.grade, 'A+');
  assert.ok(risk.factors.some((f) => f.code === 'CLAWBACK_REGULATED'));
  assert.ok(risk.factors.some((f) => f.code === 'REVOCABLE_REGULATED'));
});

test('diffSnapshots catches gradual supply mint across rolling history window', () => {
  const oldest = makeSnapshot({ supply: '1000' });
  const prev = makeSnapshot({ supply: '1100' }); // +10% (below 15% single-tick)
  const next = makeSnapshot({ supply: '1200' }); // +9.1% single-tick, but +20% vs oldest!

  const alerts = diffSnapshots(prev, next, [prev, oldest]);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].triggerType, 'SUPPLY_SPIKE');
});
