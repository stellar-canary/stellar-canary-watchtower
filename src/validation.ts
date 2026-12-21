import { TriggerType } from './types.js';

export const MAX_TRIGGER_MASK = 31; // 1 | 2 | 4 | 8 | 16

export const VALID_TRIGGER_TYPES: ReadonlySet<TriggerType> = new Set([
  'SIGNER_CHANGE',
  'FLAG_TOGGLE',
  'TOML_TAMPER',
  'SUPPLY_SPIKE',
  'CRITICAL_SCORE',
]);

export function isValidStellarPublicKey(value: string): boolean {
  return /^G[A-Z2-7]{55}$/.test(value);
}

export function isValidAssetCode(value: string): boolean {
  return /^[A-Za-z0-9]{1,12}$/.test(value);
}

export function isValidPositiveAmount(value: string): boolean {
  if (!/^\d+(\.\d{1,7})?$/.test(value)) {
    return false;
  }
  const num = Number(value);
  return Number.isFinite(num) && num > 0;
}

export function isValidTriggerMask(mask: number): boolean {
  return Number.isInteger(mask) && mask >= 1 && mask <= MAX_TRIGGER_MASK;
}

export function isValidSeverity(severity: number): boolean {
  return Number.isInteger(severity) && severity >= 0 && severity <= 100;
}

export function isValidTriggerType(value: string): value is TriggerType {
  return VALID_TRIGGER_TYPES.has(value as TriggerType);
}
