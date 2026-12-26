import crypto from 'node:crypto';
import cors from 'cors';
import express from 'express';
import { computeRiskBreakdown, sha256Hex } from './analyzer.js';
import { appendAuditEntry, AuditEventType, readAuditEntries } from './auditLog.js';
import {
  buildUnsignedEscapeXdr,
  evaluateSeatsForAlert,
  executeLiveTestnetEscape,
  quoteEscapeExit,
} from './ejector.js';
import { fetchAssetSnapshot, fetchLatestLedger } from './horizon.js';
import { getQuorumSummary, recordPeerAttestation } from './quorum.js';
import { createRateLimiter } from './rateLimit.js';
import { loadState, saveState } from './store.js';
import {
  buildSacApproveXdr,
  buildSorobanArmSeatXdr,
  getSorobanStatus,
  submitSignedXdr,
} from './soroban.js';
import { createTestnetSandbox, mutateTestnetSandbox } from './testnetSandbox.js';
import { renderTrustBadgeSvg } from './trustBadge.js';
import {
  CanaryAlert,
  EjectorSeat,
  GovernanceProfile,
  NetworkId,
  TRIGGER_CRITICAL_SCORE,
  TRIGGER_FLAG_TOGGLE,
  TRIGGER_SIGNER_CHANGE,
  TRIGGER_SUPPLY_SPIKE,
  TRIGGER_TOML_TAMPER,
  TriggerType,
  WatchedAsset,
} from './types.js';
import {
  isValidAssetCode,
  isValidPositiveAmount,
  isValidSeverity,
  isValidStellarPublicKey,
  isValidTriggerMask,
  isValidTriggerType,
} from './validation.js';
import { POLL_INTERVAL_MS, WatchdogEngine } from './watchdog.js';

const PORT = Number(process.env.PORT || 4001);

const state = loadState();
const watchdog = new WatchdogEngine(state);

const app = express();
app.use(cors());
app.use(express.json());

function requireApiKey(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  const expectedKey = process.env.API_KEY?.trim();
  if (!expectedKey || req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }
  const headerKey = req.header('x-api-key')?.trim();
  const bearer = req.header('authorization')?.replace(/^Bearer\s+/i, '').trim();
  if (headerKey === expectedKey || bearer === expectedKey) {
    next();
    return;
  }
  res.status(401).json({ error: 'Unauthorized: invalid or missing API key' });
}

const publicApiLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: Number(process.env.PUBLIC_RATE_LIMIT_PER_MIN || 120),
});

app.use('/api', requireApiKey);

function sanitizeSandbox(sandbox: typeof state.sandbox) {
  if (!sandbox) return null;
  return {
    active: sandbox.active,
    issuerPublic: sandbox.issuerPublic,
    holderPublic: sandbox.holderPublic,
    assetCode: sandbox.assetCode,
    assetId: sandbox.assetId,
    createdAt: sandbox.createdAt,
    lastTxHash: sandbox.lastTxHash,
    lastAction: sandbox.lastAction,
  };
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'stellar-canary-watchtower',
    pollIntervalMs: POLL_INTERVAL_MS,
    latestLedgers: state.latestLedgers,
    lastTickAt: state.lastTickAt,
    watchedCount: state.assets.length,
    armedSeatsCount: state.seats.filter((s) => s.status === 'armed').length,
    streamActive: watchdog.getStreamStatus(),
    soroban: {
      mainnet: getSorobanStatus('mainnet'),
      testnet: getSorobanStatus('testnet'),
    },
  });
});

app.get('/api/state', (req, res) => {
  const network = (req.query.network === 'testnet' ? 'testnet' : 'mainnet') as NetworkId;
  const assets = state.assets.filter((a) => a.network === network);
  const snapshots: Record<string, (typeof state.snapshots)[string]> = {};
  for (const asset of assets) {
    if (state.snapshots[asset.id]) {
      snapshots[asset.id] = state.snapshots[asset.id];
    }
  }
  const alerts = state.alerts.filter((al) => al.network === network);
  const seats = state.seats.filter((s) => s.network === network);

  res.json({
    network,
    pollIntervalMs: POLL_INTERVAL_MS,
    latestLedger: state.latestLedgers[network],
    lastTickAt: state.lastTickAt[network],
    assets,
    snapshots,
    alerts,
    seats,
    soroban: getSorobanStatus(network),
    streamActive: watchdog.getStreamStatus()[network],
    sandbox: network === 'testnet' ? sanitizeSandbox(state.sandbox) : null,
  });
});

app.get('/api/trust/:network/:code/:issuer', publicApiLimiter, (req, res) => {
  const network: NetworkId = req.params.network === 'testnet' ? 'testnet' : 'mainnet';
  const code = String(req.params.code || '').trim();
  const issuer = String(req.params.issuer || '').trim();
  if (!isValidAssetCode(code) || !isValidStellarPublicKey(issuer)) {
    res.status(400).json({ error: 'Invalid asset code or Stellar issuer address' });
    return;
  }

  const assetId = `${network}:${code}:${issuer}`;
  const asset = state.assets.find((a) => a.id === assetId);
  const snapshot = state.snapshots[assetId] || null;
  const recentAlerts = state.alerts
    .filter((al) => al.assetId === assetId && !al.simulated)
    .slice(0, 10);

  if (!asset || !snapshot) {
    res.status(404).json({
      watched: false,
      assetId,
      network,
      code,
      issuer,
      error: 'Asset is not currently watched by this Watchtower',
    });
    return;
  }

  res.setHeader('Cache-Control', 'public, max-age=10');
  res.json({
    watched: true,
    assetId,
    network,
    code,
    issuer,
    label: asset.label,
    governanceProfile: asset.governanceProfile ?? 'permissionless',
    ledgerSequence: snapshot.ledgerSequence,
    checkedAt: snapshot.checkedAt,
    risk: snapshot.risk,
    flags: snapshot.flags,
    toml: {
      domain: snapshot.homeDomain,
      reachable: snapshot.toml.reachable,
      sha256: snapshot.toml.sha256,
      assetListed: snapshot.toml.assetListed,
    },
    recentAlerts,
  });
});

app.get('/api/badge/:network/:code/:issuer.svg', publicApiLimiter, (req, res) => {
  const network: NetworkId = req.params.network === 'testnet' ? 'testnet' : 'mainnet';
  const code = String(req.params.code || '').trim();
  const issuer = String(req.params.issuer || '').trim();
  const assetId = `${network}:${code}:${issuer}`;
  const snapshot = state.snapshots[assetId];

  const svg = renderTrustBadgeSvg({
    code: code || 'ASSET',
    grade: snapshot?.risk.grade ?? 'F',
    score: snapshot?.risk.score ?? 0,
    watched: Boolean(snapshot),
  });

  res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=10');
  res.send(svg);
});

app.get('/api/audit', publicApiLimiter, (req, res) => {
  const limit = req.query.limit ? Number(req.query.limit) : 100;
  const assetId = req.query.assetId ? String(req.query.assetId).trim() : undefined;
  const typeParam = req.query.type ? String(req.query.type).trim() : undefined;
  const validTypes = new Set<AuditEventType>([
    'alert',
    'seat_triggered',
    'ttl_extended',
    'quorum_attestation',
  ]);
  const type = typeParam && validTypes.has(typeParam as AuditEventType)
    ? (typeParam as AuditEventType)
    : undefined;

  const entries = readAuditEntries({
    limit: Number.isFinite(limit) ? limit : 100,
    assetId,
    type,
  });
  res.json({ entries, total: entries.length });
});

app.get('/api/quorum/status', (_req, res) => {
  res.json(getQuorumSummary());
});

app.post('/api/quorum/attest', publicApiLimiter, (req, res) => {
  const alert = req.body as CanaryAlert;
  if (!alert || !alert.evidenceHash || !alert.assetId) {
    res.status(400).json({ error: 'Valid signed CanaryAlert payload required' });
    return;
  }
  const result = recordPeerAttestation(alert);
  if (!result.accepted || !result.record) {
    res.status(403).json({ error: result.reason || 'Attestation rejected' });
    return;
  }
  try {
    appendAuditEntry({
      timestamp: new Date().toISOString(),
      type: 'quorum_attestation',
      network: alert.network,
      assetId: alert.assetId,
      ledgerSequence: alert.ledgerSequence,
      evidenceHash: alert.evidenceHash,
      summary: `Peer attestation from ${alert.watchtowerPubKey?.slice(0, 8)} (${result.record.signers.length}/${result.threshold})`,
    });
  } catch {
    // Ignore disk audit write failure
  }
  watchdog.broadcast('quorum_attestation', result.record);
  res.json(result);
});

app.get('/api/quote', publicApiLimiter, async (req, res) => {
  try {
    const network: NetworkId = req.query.network === 'testnet' ? 'testnet' : 'mainnet';
    const assetId = String(req.query.assetId || '').trim();
    const exitAsset: 'USDC' | 'XLM' = req.query.exitAsset === 'XLM' ? 'XLM' : 'USDC';
    const amount = String(req.query.amount || '').trim();
    const slippageBps = req.query.slippageBps ? Number(req.query.slippageBps) : 300;

    if (!isValidPositiveAmount(amount)) {
      res.status(400).json({ error: 'amount must be a positive number with at most 7 decimals' });
      return;
    }

    const asset = state.assets.find((a) => a.id === assetId && a.network === network);
    if (!asset) {
      res.status(404).json({ error: 'Watched asset not found on selected network' });
      return;
    }

    const quote = await quoteEscapeExit({
      network,
      watchedCode: asset.code,
      watchedIssuer: asset.issuer,
      exitAsset,
      amount,
      slippageBps: Number.isFinite(slippageBps) ? slippageBps : 300,
    });
    res.json(quote);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to fetch quote' });
  }
});

app.get('/api/alerts', (req, res) => {
  const networkParam = req.query.network ? String(req.query.network) : undefined;
  const assetIdParam = req.query.assetId ? String(req.query.assetId) : undefined;
  const triggerTypeParam = req.query.triggerType ? String(req.query.triggerType) : undefined;
  const minSeverity = req.query.minSeverity ? Number(req.query.minSeverity) : 0;
  const includeSimulated = req.query.includeSimulated !== 'false';

  const alerts = state.alerts.filter((al) => {
    if (networkParam && al.network !== networkParam) return false;
    if (assetIdParam && al.assetId !== assetIdParam) return false;
    if (triggerTypeParam && al.triggerType !== triggerTypeParam) return false;
    if (Number.isFinite(minSeverity) && al.severity < minSeverity) return false;
    if (!includeSimulated && al.simulated) return false;
    return true;
  });

  res.json({ alerts, total: alerts.length });
});

app.delete('/api/alerts/simulated', (_req, res) => {
  const before = state.alerts.length;
  state.alerts = state.alerts.filter((al) => !al.simulated);
  const removedCount = before - state.alerts.length;
  saveState(state);
  watchdog.broadcast('alerts_cleared', { removedCount });
  res.json({ ok: true, removedCount });
});

app.get('/api/assets/:id/history', (req, res) => {
  const id = decodeURIComponent(req.params.id);
  const asset = state.assets.find((a) => a.id === id);
  if (!asset) {
    res.status(404).json({ error: 'Asset not found' });
    return;
  }
  res.json({
    asset,
    latest: state.snapshots[id] || null,
    history: state.history[id] || [],
    alerts: state.alerts.filter((al) => al.assetId === id),
  });
});

app.post('/api/assets', async (req, res) => {
  try {
    const network: NetworkId = req.body.network === 'testnet' ? 'testnet' : 'mainnet';
    const code = String(req.body.code || '').trim();
    const issuer = String(req.body.issuer || '').trim();
    const label = String(req.body.label || `${code} Issuer`).trim();
    const governanceProfile: GovernanceProfile =
      req.body.governanceProfile === 'regulated' ? 'regulated' : 'permissionless';

    if (!isValidAssetCode(code) || !isValidStellarPublicKey(issuer)) {
      res.status(400).json({ error: 'Valid Stellar asset code (1-12 chars) and G... issuer address required' });
      return;
    }

    const id = `${network}:${code}:${issuer}`;
    const existing = state.assets.find((a) => a.id === id);
    if (existing) {
      res.json({ asset: existing, snapshot: state.snapshots[id] || null });
      return;
    }

    const newAsset: WatchedAsset = {
      id,
      network,
      code,
      issuer,
      label,
      governanceProfile,
      addedAt: new Date().toISOString(),
    };

    const ledger = await fetchLatestLedger(network).catch(() => state.latestLedgers[network]);
    const snapshot = await fetchAssetSnapshot(newAsset, ledger, 0);
    if (snapshot.fetchError?.includes('HTTP 404')) {
      res.status(404).json({ error: `Issuer account ${issuer} not found on ${network}` });
      return;
    }

    state.assets.unshift(newAsset);
    state.snapshots[id] = snapshot;
    state.history[id] = [snapshot];
    saveState(state);

    res.status(201).json({ asset: newAsset, snapshot });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to add asset' });
  }
});

app.delete('/api/assets/:id', (req, res) => {
  const id = decodeURIComponent(req.params.id);
  const exists = state.assets.some((a) => a.id === id);
  if (!exists) {
    res.status(404).json({ error: 'Asset not found' });
    return;
  }
  state.assets = state.assets.filter((a) => a.id !== id);
  delete state.snapshots[id];
  delete state.history[id];
  saveState(state);
  res.json({ ok: true });
});

app.post('/api/seats', async (req, res) => {
  try {
    const network: NetworkId = req.body.network === 'testnet' ? 'testnet' : 'mainnet';
    const owner = String(req.body.owner || '').trim();
    const assetId = String(req.body.assetId || '').trim();
    const exitAsset: 'USDC' | 'XLM' = req.body.exitAsset === 'XLM' ? 'XLM' : 'USDC';
    const amount = String(req.body.amount || '100').trim();
    const minExitAmount = String(req.body.minExitAmount || '90').trim();
    const triggerMask = Number(req.body.triggerMask ?? (TRIGGER_FLAG_TOGGLE | TRIGGER_SIGNER_CHANGE));
    const minSeverity = Number(req.body.minSeverity ?? 70);

    if (!isValidStellarPublicKey(owner)) {
      res.status(400).json({ error: 'Valid Stellar owner public key (G...) required' });
      return;
    }

    const asset = state.assets.find((a) => a.id === assetId && a.network === network);
    if (!asset) {
      res.status(404).json({ error: 'Watched asset not found on selected network' });
      return;
    }
    if (!isValidPositiveAmount(amount) || !isValidPositiveAmount(minExitAmount)) {
      res.status(400).json({
        error: 'amount and minExitAmount must be positive numbers with at most 7 decimal places',
      });
      return;
    }
    if (!isValidTriggerMask(triggerMask)) {
      res.status(400).json({ error: 'triggerMask must be an integer between 1 and 31' });
      return;
    }
    if (!isValidSeverity(minSeverity)) {
      res.status(400).json({ error: 'minSeverity must be an integer between 0 and 100' });
      return;
    }

    const [unsignedXdr, sorobanArmXdr, sacApproveXdr] = await Promise.all([
      buildUnsignedEscapeXdr({
        network,
        owner,
        watchedCode: asset.code,
        watchedIssuer: asset.issuer,
        exitAsset,
        amount,
        minExitAmount,
      }),
      buildSorobanArmSeatXdr({
        network,
        owner,
        watchedCode: asset.code,
        watchedIssuer: asset.issuer,
        exitAsset,
        amount,
        minExitAmount,
        triggerMask,
        minSeverity,
      }).catch(() => undefined),
      buildSacApproveXdr({
        network,
        owner,
        watchedCode: asset.code,
        watchedIssuer: asset.issuer,
        amount,
      }).catch(() => undefined),
    ]);

    const seat: EjectorSeat = {
      id: `seat_${crypto.randomUUID().slice(0, 8)}`,
      network,
      owner,
      assetId: asset.id,
      watchedCode: asset.code,
      watchedIssuer: asset.issuer,
      exitAsset,
      amount,
      minExitAmount,
      triggerMask,
      minSeverity,
      status: 'armed',
      unsignedXdr,
      sorobanArmXdr,
      sacApproveXdr,
      sorobanCallParams: {
        method: 'arm_seat',
        watchedCode: asset.code,
        exitAsset,
        maxAmount: amount,
        minExitAmount,
        triggerMask,
        minSeverity,
      },
      createdAt: new Date().toISOString(),
    };

    state.seats.unshift(seat);
    saveState(state);
    watchdog.broadcast('seat_armed', seat);

    res.status(201).json({ seat });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to arm seat' });
  }
});

app.post('/api/seats/:id/disarm', (req, res) => {
  const seat = state.seats.find((s) => s.id === req.params.id);
  if (!seat) {
    res.status(404).json({ error: 'Seat not found' });
    return;
  }
  seat.status = 'disarmed';
  saveState(state);
  res.json({ seat });
});

app.post('/api/seats/:id/manual-eject', async (req, res) => {
  const seat = state.seats.find((s) => s.id === req.params.id);
  if (!seat) {
    res.status(404).json({ error: 'Seat not found' });
    return;
  }
  if (seat.status !== 'armed') {
    res.status(400).json({ error: `Seat is already ${seat.status}` });
    return;
  }
  const exec = await executeLiveTestnetEscape(state, seat);
  seat.status = 'triggered';
  seat.triggeredAt = new Date().toISOString();
  seat.executionTxHash = exec.txHash;
  seat.executionNote = `Manual Eject: ${exec.note}`;
  saveState(state);
  watchdog.broadcast('seat_triggered', seat);
  res.json({ seat });
});

app.post('/api/simulate-incident', async (req, res) => {
  const assetId = String(req.body.assetId || '').trim();
  const rawTriggerType = String(req.body.triggerType || 'FLAG_TOGGLE').trim();
  if (!isValidTriggerType(rawTriggerType)) {
    res.status(400).json({ error: `Invalid triggerType: ${rawTriggerType}` });
    return;
  }
  const triggerType: TriggerType = rawTriggerType;

  const asset = state.assets.find((a) => a.id === assetId);
  if (!asset) {
    res.status(404).json({ error: 'Asset not found' });
    return;
  }

  const triggerMap: Record<
    TriggerType,
    { mask: number; severity: number; title: string; details: string }
  > = {
    FLAG_TOGGLE: {
      mask: TRIGGER_FLAG_TOGGLE,
      severity: 95,
      title: `${asset.code}: [DRILL] AUTH_CLAWBACK_ENABLED Activated`,
      details: 'Simulated protocol flag toggle: issuer enabled clawback & freeze authority.',
    },
    SIGNER_CHANGE: {
      mask: TRIGGER_SIGNER_CHANGE,
      severity: 90,
      title: `${asset.code}: [DRILL] Unrecognized Multisig Signer Added`,
      details: 'Simulated signer rotation: new unknown ed25519 key added with weight 10.',
    },
    TOML_TAMPER: {
      mask: TRIGGER_TOML_TAMPER,
      severity: 85,
      title: `${asset.code}: [DRILL] stellar.toml SHA-256 Mismatch`,
      details: 'Simulated manifest tamper: /.well-known/stellar.toml hash changed unexpectedly.',
    },
    SUPPLY_SPIKE: {
      mask: TRIGGER_SUPPLY_SPIKE,
      severity: 82,
      title: `${asset.code}: [DRILL] Unbacked Supply Mint (+240%)`,
      details: 'Simulated supply spike: circulating supply jumped abruptly in 1 ledger.',
    },
    CRITICAL_SCORE: {
      mask: TRIGGER_CRITICAL_SCORE,
      severity: 92,
      title: `${asset.code}: [DRILL] Trust Score Critical Drop`,
      details: 'Simulated critical composite score drop below 40/100.',
    },
  };

  const spec = triggerMap[triggerType] || triggerMap.FLAG_TOGGLE;
  const ledger = state.latestLedgers[asset.network] || 0;

  const alert: CanaryAlert = {
    id: `alt_${crypto.randomUUID().slice(0, 8)}`,
    assetId: asset.id,
    network: asset.network,
    code: asset.code,
    issuer: asset.issuer,
    triggerType,
    triggerMask: spec.mask,
    severity: spec.severity,
    title: spec.title,
    details: spec.details,
    evidenceHash: sha256Hex({ assetId: asset.id, triggerType, ts: Date.now() }),
    ledgerSequence: ledger,
    createdAt: new Date().toISOString(),
    simulated: true,
  };

  state.alerts.unshift(alert);
  state.alerts = state.alerts.slice(0, 100);

  // Recompute snapshot risk score without mutating real on-chain flags
  const snap = state.snapshots[asset.id];
  if (snap) {
    const recentCount = state.alerts.filter(
      (al) => al.assetId === asset.id && !al.simulated
    ).length;
    snap.risk = computeRiskBreakdown(snap, recentCount);
  }

  const triggeredSeats = await evaluateSeatsForAlert(state, alert);
  saveState(state);

  watchdog.broadcast('alert', alert);
  if (snap) {
    watchdog.broadcast('snapshot', snap);
  }
  for (const seat of triggeredSeats) {
    watchdog.broadcast('seat_triggered', seat);
  }

  res.json({ alert, triggeredSeats });
});

app.post('/api/testnet/sandbox/create', async (_req, res) => {
  try {
    const created = await createTestnetSandbox(state);
    saveState(state);
    await watchdog.pollNetwork('testnet');
    res.status(201).json({
      sandbox: sanitizeSandbox(state.sandbox),
      ...created,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to create Testnet sandbox',
    });
  }
});

app.post('/api/testnet/sandbox/mutate', async (req, res) => {
  try {
    const action = req.body.action as 'enable_clawback' | 'rotate_signer' | 'mint_spike';
    if (!['enable_clawback', 'rotate_signer', 'mint_spike'].includes(action)) {
      res.status(400).json({ error: 'Invalid mutation action' });
      return;
    }
    const result = await mutateTestnetSandbox(state, action);
    saveState(state);
    // Immediately poll Testnet Horizon so the real on-chain mutation is caught right away
    await watchdog.pollNetwork('testnet');
    res.json({
      ...result,
      sandbox: sanitizeSandbox(state.sandbox),
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to mutate Testnet sandbox',
    });
  }
});

app.post('/api/tx/submit', async (req, res) => {
  try {
    const network: NetworkId = req.body.network === 'testnet' ? 'testnet' : 'mainnet';
    const signedXdr = String(req.body.signedXdr || '').trim();
    const target: 'horizon' | 'soroban' = req.body.target === 'soroban' ? 'soroban' : 'horizon';
    const seatId = req.body.seatId ? String(req.body.seatId).trim() : undefined;

    if (!signedXdr) {
      res.status(400).json({ error: 'signedXdr is required' });
      return;
    }

    const result = await submitSignedXdr(network, signedXdr, target);

    if (seatId) {
      const seat = state.seats.find((s) => s.id === seatId);
      if (seat) {
        if (target === 'soroban') {
          seat.onChainSeatTxHash = result.hash;
        } else {
          seat.status = 'triggered';
          seat.triggeredAt = new Date().toISOString();
          seat.executionTxHash = result.hash;
          seat.executionNote = 'User-signed SDEX escape XDR broadcast';
          watchdog.broadcast('seat_triggered', seat);
        }
        saveState(state);
      }
    }

    res.json(result);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Transaction submission failed',
    });
  }
});

app.get('/api/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
  watchdog.addClient(res);

  req.on('close', () => {
    watchdog.removeClient(res);
  });
});

const server = app.listen(PORT, () => {
  console.log(`[Stellar Canary Watchtower] Listening on http://localhost:${PORT}`);
  watchdog.start();
});

function shutdown(signal: string): void {
  console.log(`[Stellar Canary Watchtower] Received ${signal}, shutting down cleanly...`);
  watchdog.stop();
  watchdog.closeAllClients();
  saveState(state);
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
