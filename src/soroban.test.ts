import assert from 'node:assert/strict';
import test from 'node:test';
import { getSorobanStatus, toStroops } from './soroban.js';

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
