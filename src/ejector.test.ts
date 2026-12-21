import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateMinExitAmount, evaluateSeatsForAlert, resolveExitAsset } from './ejector.js';
import {
  CanaryAlert,
  EjectorSeat,
  StoreState,
  TRIGGER_FLAG_TOGGLE,
  TRIGGER_SIGNER_CHANGE,
} from './types.js';

function makeSeat(overrides: Partial<EjectorSeat> = {}): EjectorSeat {
  return {
    id: 'seat_1',
    network: 'mainnet',
    owner: 'GOWNER',
    assetId: 'mainnet:USDC:GISSUER',
    watchedCode: 'USDC',
    watchedIssuer: 'GISSUER',
    exitAsset: 'XLM',
    amount: '100',
    minExitAmount: '90',
    triggerMask: TRIGGER_FLAG_TOGGLE,
    minSeverity: 80,
    status: 'armed',
    unsignedXdr: 'AAAA',
    sorobanCallParams: {
      method: 'arm_seat',
      watchedCode: 'USDC',
      exitAsset: 'XLM',
      maxAmount: '100',
      minExitAmount: '90',
      triggerMask: TRIGGER_FLAG_TOGGLE,
      minSeverity: 80,
    },
    createdAt: '2026-12-21T00:00:00.000Z',
    ...overrides,
  };
}

function makeAlert(overrides: Partial<CanaryAlert> = {}): CanaryAlert {
  return {
    id: 'alt_1',
    assetId: 'mainnet:USDC:GISSUER',
    network: 'mainnet',
    code: 'USDC',
    issuer: 'GISSUER',
    triggerType: 'FLAG_TOGGLE',
    triggerMask: TRIGGER_FLAG_TOGGLE,
    severity: 95,
    title: 'Clawback enabled',
    details: 'Details',
    evidenceHash: 'hash',
    ledgerSequence: 100,
    createdAt: '2026-12-21T00:00:00.000Z',
    simulated: true,
    ...overrides,
  };
}

test('resolveExitAsset returns native XLM and network-specific USDC', () => {
  assert.equal(resolveExitAsset('mainnet', 'XLM').isNative(), true);
  assert.equal(
    resolveExitAsset('mainnet', 'USDC').getIssuer(),
    'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'
  );
  assert.equal(
    resolveExitAsset('testnet', 'USDC').getIssuer(),
    'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
  );
});

test('calculateMinExitAmount applies clamped slippage bps cleanly', () => {
  assert.equal(calculateMinExitAmount('100', 300), '97');
  assert.equal(calculateMinExitAmount('123.456789', 500), '117.2839495');
  assert.equal(calculateMinExitAmount('100', 9999), '50'); // clamped to 5000 bps (50%)
  assert.equal(calculateMinExitAmount('0', 300), '0');
});

test('evaluateSeatsForAlert triggers only armed seats matching mask and minSeverity', async () => {
  const matchingSeat = makeSeat({ id: 'seat_match' });
  const lowSevSeat = makeSeat({ id: 'seat_high_threshold', minSeverity: 99 });
  const wrongMaskSeat = makeSeat({ id: 'seat_wrong_mask', triggerMask: TRIGGER_SIGNER_CHANGE });
  const disarmedSeat = makeSeat({ id: 'seat_disarmed', status: 'disarmed' });

  const state: StoreState = {
    assets: [],
    snapshots: {},
    history: {},
    alerts: [],
    seats: [matchingSeat, lowSevSeat, wrongMaskSeat, disarmedSeat],
    latestLedgers: { mainnet: 0, testnet: 0 },
    lastTickAt: { mainnet: null, testnet: null },
    sandbox: null,
  };

  const triggered = await evaluateSeatsForAlert(state, makeAlert());
  assert.equal(triggered.length, 1);
  assert.equal(triggered[0].id, 'seat_match');
  assert.equal(matchingSeat.status, 'triggered');
  assert.equal(matchingSeat.triggeredByAlertId, 'alt_1');
  assert.equal(lowSevSeat.status, 'armed');
  assert.equal(wrongMaskSeat.status, 'armed');
  assert.equal(disarmedSeat.status, 'disarmed');
});
