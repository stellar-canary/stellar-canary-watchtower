import crypto from 'node:crypto';
import {
  AssetSnapshot,
  CanaryAlert,
  RiskBreakdown,
  RiskFactor,
  TRIGGER_CRITICAL_SCORE,
  TRIGGER_FLAG_TOGGLE,
  TRIGGER_SIGNER_CHANGE,
  TRIGGER_SUPPLY_SPIKE,
  TRIGGER_TOML_TAMPER,
} from './types.js';

export function computeRiskBreakdown(
  snapshot: Omit<AssetSnapshot, 'risk'>,
  recentAlertsCount = 0
): RiskBreakdown {
  let score = 100;
  const factors: RiskFactor[] = [];
  const isRegulated = snapshot.governanceProfile === 'regulated';

  if (snapshot.flags.authClawbackEnabled) {
    if (isRegulated) {
      factors.push({
        code: 'CLAWBACK_REGULATED',
        label: 'Clawback enabled (expected under regulated issuer profile)',
        impact: 0,
        severity: 'ok',
      });
    } else {
      score -= 28;
      factors.push({
        code: 'CLAWBACK_ENABLED',
        label: 'Issuer has AUTH_CLAWBACK_ENABLED (can burn/reclaim held balances)',
        impact: -28,
        severity: 'danger',
      });
    }
  } else {
    factors.push({
      code: 'NO_CLAWBACK',
      label: 'Clawback disabled',
      impact: 0,
      severity: 'ok',
    });
  }

  if (snapshot.flags.authRevocable) {
    if (isRegulated) {
      factors.push({
        code: 'REVOCABLE_REGULATED',
        label: 'Trustline freeze enabled (expected under regulated issuer profile)',
        impact: 0,
        severity: 'ok',
      });
    } else {
      score -= 20;
      factors.push({
        code: 'AUTH_REVOCABLE',
        label: 'Issuer has AUTH_REVOCABLE (can freeze holder trustlines)',
        impact: -20,
        severity: 'warn',
      });
    }
  } else {
    factors.push({
      code: 'NO_FREEZE',
      label: 'Trustlines cannot be frozen',
      impact: 0,
      severity: 'ok',
    });
  }

  if (!snapshot.flags.authImmutable) {
    if (isRegulated) {
      factors.push({
        code: 'MUTABLE_REGULATED',
        label: 'Mutable flags (expected under regulated issuer profile)',
        impact: 0,
        severity: 'ok',
      });
    } else {
      score -= 12;
      factors.push({
        code: 'NOT_IMMUTABLE',
        label: 'Issuer flags are mutable (AUTH_IMMUTABLE not set)',
        impact: -12,
        severity: 'warn',
      });
    }
  } else {
    factors.push({
      code: 'IMMUTABLE',
      label: 'Issuer flags permanently locked (AUTH_IMMUTABLE)',
      impact: 0,
      severity: 'ok',
    });
  }

  const activeSigners = snapshot.signers.filter((s) => s.weight > 0);
  if (activeSigners.length <= 1) {
    score -= 18;
    factors.push({
      code: 'SINGLE_SIGNER',
      label: 'Single-key control (no multisig quorum)',
      impact: -18,
      severity: 'danger',
    });
  } else {
    factors.push({
      code: 'MULTISIG',
      label: `Multisig active (${activeSigners.length} signers, high threshold ${snapshot.thresholds.high})`,
      impact: 0,
      severity: 'ok',
    });
  }

  if (!snapshot.homeDomain || !snapshot.toml.reachable) {
    score -= 12;
    factors.push({
      code: 'TOML_MISSING',
      label: snapshot.homeDomain
        ? `stellar.toml unreachable at ${snapshot.homeDomain}`
        : 'No home_domain set on issuer account',
      impact: -12,
      severity: 'warn',
    });
  } else {
    factors.push({
      code: 'TOML_VERIFIED',
      label: `stellar.toml verified (${snapshot.toml.sha256?.slice(0, 10)}...)`,
      impact: 0,
      severity: 'ok',
    });
    if (!snapshot.toml.assetListed) {
      score -= 8;
      factors.push({
        code: 'TOML_ASSET_UNLISTED',
        label: `Asset ${snapshot.code} not listed in stellar.toml [[CURRENCIES]]`,
        impact: -8,
        severity: 'warn',
      });
    }
  }

  if (recentAlertsCount > 0) {
    score -= 25;
    factors.push({
      code: 'RECENT_ALERTS',
      label: `${recentAlertsCount} active red-flag alert(s) detected`,
      impact: -25,
      severity: 'danger',
    });
  }

  score = Math.max(0, Math.min(100, score));

  let grade: RiskBreakdown['grade'] = 'F';
  if (score >= 92) grade = 'A+';
  else if (score >= 82) grade = 'A';
  else if (score >= 68) grade = 'B';
  else if (score >= 52) grade = 'C';
  else if (score >= 35) grade = 'D';

  return { score, grade, factors };
}

export function sha256Hex(payload: unknown): string {
  return crypto
    .createHash('sha256')
    .update(typeof payload === 'string' ? payload : JSON.stringify(payload))
    .digest('hex');
}

export function diffSnapshots(
  prev: AssetSnapshot,
  next: AssetSnapshot,
  history: AssetSnapshot[] = []
): CanaryAlert[] {
  const alerts: CanaryAlert[] = [];
  const now = new Date().toISOString();

  // 1. Flag toggles
  const flagChanges: string[] = [];
  if (!prev.flags.authClawbackEnabled && next.flags.authClawbackEnabled) {
    flagChanges.push('AUTH_CLAWBACK_ENABLED turned ON');
  }
  if (!prev.flags.authRevocable && next.flags.authRevocable) {
    flagChanges.push('AUTH_REVOCABLE (freeze) turned ON');
  }
  if (prev.flags.authImmutable !== next.flags.authImmutable) {
    flagChanges.push(
      `AUTH_IMMUTABLE changed ${prev.flags.authImmutable} -> ${next.flags.authImmutable}`
    );
  }
  if (flagChanges.length > 0) {
    const details = flagChanges.join('; ');
    alerts.push({
      id: `alt_${crypto.randomUUID().slice(0, 8)}`,
      assetId: next.assetId,
      network: next.network,
      code: next.code,
      issuer: next.issuer,
      triggerType: 'FLAG_TOGGLE',
      triggerMask: TRIGGER_FLAG_TOGGLE,
      severity: 95,
      title: `${next.code}: Issuer Protocol Flag Mutation`,
      details,
      evidenceHash: sha256Hex({ prev: prev.flags, next: next.flags, ledger: next.ledgerSequence }),
      ledgerSequence: next.ledgerSequence,
      createdAt: now,
      simulated: false,
    });
  }

  // 2. Signer / threshold changes
  const prevSignersStr = JSON.stringify(
    [...prev.signers].sort((a, b) => a.key.localeCompare(b.key))
  );
  const nextSignersStr = JSON.stringify(
    [...next.signers].sort((a, b) => a.key.localeCompare(b.key))
  );
  const thresholdsChanged = JSON.stringify(prev.thresholds) !== JSON.stringify(next.thresholds);

  if (prevSignersStr !== nextSignersStr || thresholdsChanged) {
    alerts.push({
      id: `alt_${crypto.randomUUID().slice(0, 8)}`,
      assetId: next.assetId,
      network: next.network,
      code: next.code,
      issuer: next.issuer,
      triggerType: 'SIGNER_CHANGE',
      triggerMask: TRIGGER_SIGNER_CHANGE,
      severity: 90,
      title: `${next.code}: Multisig / Signer Weight Mutation`,
      details: `Signers changed from ${prev.signers.length} to ${next.signers.length} (thresholds ${prev.thresholds.low}/${prev.thresholds.med}/${prev.thresholds.high} -> ${next.thresholds.low}/${next.thresholds.med}/${next.thresholds.high})`,
      evidenceHash: sha256Hex({
        prevSigners: prev.signers,
        nextSigners: next.signers,
        prevThresholds: prev.thresholds,
        nextThresholds: next.thresholds,
        ledger: next.ledgerSequence,
      }),
      ledgerSequence: next.ledgerSequence,
      createdAt: now,
      simulated: false,
    });
  }

  // 3. stellar.toml or home_domain tampering (including takedowns & delisting)
  const domainChanged = prev.homeDomain !== next.homeDomain;
  const tomlHashChanged =
    Boolean(prev.toml.sha256) &&
    Boolean(next.toml.sha256) &&
    prev.toml.sha256 !== next.toml.sha256;
  const tomlTakedown = prev.toml.reachable && !next.toml.reachable;
  const tomlDelisted = prev.toml.assetListed && next.toml.reachable && !next.toml.assetListed;

  if (domainChanged || tomlHashChanged || tomlTakedown || tomlDelisted) {
    const details = domainChanged
      ? `home_domain changed from "${prev.homeDomain}" to "${next.homeDomain}"`
      : tomlTakedown
      ? `stellar.toml became unreachable at ${next.homeDomain || prev.homeDomain}`
      : tomlDelisted
      ? `Asset ${next.code} was removed from stellar.toml [[CURRENCIES]]`
      : `stellar.toml SHA-256 changed (${prev.toml.sha256?.slice(0, 12)} -> ${next.toml.sha256?.slice(0, 12)})`;
    alerts.push({
      id: `alt_${crypto.randomUUID().slice(0, 8)}`,
      assetId: next.assetId,
      network: next.network,
      code: next.code,
      issuer: next.issuer,
      triggerType: 'TOML_TAMPER',
      triggerMask: TRIGGER_TOML_TAMPER,
      severity: 85,
      title: `${next.code}: stellar.toml / Domain Mutation`,
      details,
      evidenceHash: sha256Hex({
        prevDomain: prev.homeDomain,
        nextDomain: next.homeDomain,
        prevHash: prev.toml.sha256,
        nextHash: next.toml.sha256,
        prevReachable: prev.toml.reachable,
        nextReachable: next.toml.reachable,
        prevListed: prev.toml.assetListed,
        nextListed: next.toml.assetListed,
      }),
      ledgerSequence: next.ledgerSequence,
      createdAt: now,
      simulated: false,
    });
  }

  // 4. Sudden supply spike (> 15% increase in one 5s window OR across rolling history window)
  const prevSupply = Number.parseFloat(prev.supply || '0');
  const nextSupply = Number.parseFloat(next.supply || '0');
  const validHistory = history.filter((h) => !h.fetchError && Number.parseFloat(h.supply || '0') > 0);
  const oldestSnap = validHistory.length > 0 ? validHistory[validHistory.length - 1] : null;
  const oldestSupply = oldestSnap ? Number.parseFloat(oldestSnap.supply || '0') : 0;

  const singleTickSpike = prevSupply > 0 && nextSupply > prevSupply * 1.15;
  const rollingSpike = !singleTickSpike && oldestSupply > 0 && nextSupply > oldestSupply * 1.15;

  if (singleTickSpike || rollingSpike) {
    const baseline = singleTickSpike ? prevSupply : oldestSupply;
    const pct = (((nextSupply - baseline) / baseline) * 100).toFixed(1);
    const windowLabel = singleTickSpike ? '1 ledger' : `${validHistory.length}-snapshot window`;
    alerts.push({
      id: `alt_${crypto.randomUUID().slice(0, 8)}`,
      assetId: next.assetId,
      network: next.network,
      code: next.code,
      issuer: next.issuer,
      triggerType: 'SUPPLY_SPIKE',
      triggerMask: TRIGGER_SUPPLY_SPIKE,
      severity: 80,
      title: `${next.code}: Sudden Supply Mint (+${pct}%)`,
      details: `Circulating supply jumped from ${baseline.toLocaleString()} to ${nextSupply.toLocaleString()} ${next.code} (${windowLabel})`,
      evidenceHash: sha256Hex({ baseline, nextSupply, windowLabel }),
      ledgerSequence: next.ledgerSequence,
      createdAt: now,
      simulated: false,
    });
  }

  // 5. Critical trust score drop
  if (prev.risk.score >= 50 && next.risk.score < 40) {
    alerts.push({
      id: `alt_${crypto.randomUUID().slice(0, 8)}`,
      assetId: next.assetId,
      network: next.network,
      code: next.code,
      issuer: next.issuer,
      triggerType: 'CRITICAL_SCORE',
      triggerMask: TRIGGER_CRITICAL_SCORE,
      severity: 92,
      title: `${next.code}: Trust Score Critical (${next.risk.score}/100)`,
      details: `Trust score dropped from ${prev.risk.score} (${prev.risk.grade}) to ${next.risk.score} (${next.risk.grade})`,
      evidenceHash: sha256Hex({ prevScore: prev.risk.score, nextScore: next.risk.score }),
      ledgerSequence: next.ledgerSequence,
      createdAt: now,
      simulated: false,
    });
  }

  return alerts;
}
