import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { saveState } from './store.js';
import { StoreState } from './types.js';

test('saveState strips sandbox secrets from disk without mutating in-memory state', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canary-store-test-'));
  const targetFile = path.join(tmpDir, 'state.json');

  const state: StoreState = {
    assets: [],
    snapshots: {},
    history: {},
    alerts: [],
    seats: [],
    latestLedgers: { mainnet: 0, testnet: 0 },
    lastTickAt: { mainnet: null, testnet: null },
    sandbox: {
      active: true,
      issuerPublic: 'GISSUER',
      issuerSecret: 'SSECRET_ISSUER',
      holderPublic: 'GHOLDER',
      holderSecret: 'SSECRET_HOLDER',
      assetCode: 'CNRY',
      assetId: 'testnet:CNRY:GISSUER',
      createdAt: '2026-12-14T00:00:00.000Z',
    },
  };

  saveState(state, targetFile);

  const written = JSON.parse(fs.readFileSync(targetFile, 'utf-8')) as StoreState;
  assert.equal(written.sandbox?.issuerPublic, 'GISSUER');
  assert.equal(written.sandbox?.issuerSecret, undefined);
  assert.equal(written.sandbox?.holderSecret, undefined);

  // In-memory secrets remain intact for the active sandbox session
  assert.equal(state.sandbox?.issuerSecret, 'SSECRET_ISSUER');
  assert.equal(state.sandbox?.holderSecret, 'SSECRET_HOLDER');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
