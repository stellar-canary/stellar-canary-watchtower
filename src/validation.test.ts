import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_TRIGGER_MASK,
  isValidAssetCode,
  isValidPositiveAmount,
  isValidSeverity,
  isValidStellarPublicKey,
  isValidTriggerMask,
  isValidTriggerType,
} from './validation.js';

test('isValidStellarPublicKey validates 56-char G-prefixed base32 keys', () => {
  assert.equal(
    isValidStellarPublicKey('GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'),
    true
  );
  assert.equal(isValidStellarPublicKey('SA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'), false);
  assert.equal(isValidStellarPublicKey('GSHORT'), false);
  assert.equal(isValidStellarPublicKey('GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZ18'), false);
});

test('isValidAssetCode enforces 1-12 alphanumeric characters', () => {
  assert.equal(isValidAssetCode('USDC'), true);
  assert.equal(isValidAssetCode('LONGASSET123'), true);
  assert.equal(isValidAssetCode(''), false);
  assert.equal(isValidAssetCode('TOOLONGASSET1'), false);
  assert.equal(isValidAssetCode('USD-C'), false);
});

test('isValidPositiveAmount enforces positive numbers with up to 7 decimals', () => {
  assert.equal(isValidPositiveAmount('100'), true);
  assert.equal(isValidPositiveAmount('0.0000001'), true);
  assert.equal(isValidPositiveAmount('0'), false);
  assert.equal(isValidPositiveAmount('0.0000000'), false);
  assert.equal(isValidPositiveAmount('-5'), false);
  assert.equal(isValidPositiveAmount('1.12345678'), false);
  assert.equal(isValidPositiveAmount('abc'), false);
});

test('isValidTriggerMask and isValidSeverity enforce contract bounds', () => {
  assert.equal(isValidTriggerMask(1), true);
  assert.equal(isValidTriggerMask(MAX_TRIGGER_MASK), true);
  assert.equal(isValidTriggerMask(0), false);
  assert.equal(isValidTriggerMask(MAX_TRIGGER_MASK + 1), false);
  assert.equal(isValidTriggerMask(2.5), false);

  assert.equal(isValidSeverity(0), true);
  assert.equal(isValidSeverity(100), true);
  assert.equal(isValidSeverity(-1), false);
  assert.equal(isValidSeverity(101), false);
  assert.equal(isValidSeverity(75.5), false);
});

test('isValidTriggerType accepts known trigger types only', () => {
  assert.equal(isValidTriggerType('FLAG_TOGGLE'), true);
  assert.equal(isValidTriggerType('CRITICAL_SCORE'), true);
  assert.equal(isValidTriggerType('UNKNOWN_TRIGGER'), false);
});
