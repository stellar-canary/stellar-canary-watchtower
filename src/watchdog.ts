import { Horizon } from '@stellar/stellar-sdk';
import { Response } from 'express';
import { diffSnapshots } from './analyzer.js';
import { appendAuditEntry } from './auditLog.js';
import { evaluateSeatsForAlert } from './ejector.js';
import { fetchAssetSnapshot, fetchLatestLedger, HORIZON_URLS } from './horizon.js';
import { notifyAlert, notifySeatTriggered } from './notifier.js';
import { runSeatTtlKeeper } from './soroban.js';
import { saveState } from './store.js';
import { AssetSnapshot, CanaryAlert, EjectorSeat, NetworkId, StoreState } from './types.js';

export const POLL_INTERVAL_MS = 5000;
export const TTL_KEEPER_INTERVAL_MS = 12 * 60 * 60 * 1000;

export class WatchdogEngine {
  private state: StoreState;
  private sseClients: Set<Response> = new Set();
  private runningNetworks: Set<NetworkId> = new Set();
  private timer: NodeJS.Timeout | null = null;
  private ttlKeeperTimer: NodeJS.Timeout | null = null;
  private streamClosers: Partial<Record<NetworkId, () => void>> = {};
  private reconnectTimers: Partial<Record<NetworkId, NodeJS.Timeout>> = {};
  private streamActive: Record<NetworkId, boolean> = {
    mainnet: false,
    testnet: false,
  };
  private stopped = false;

  constructor(state: StoreState) {
    this.state = state;
  }

  public addClient(res: Response): void {
    this.sseClients.add(res);
  }

  public removeClient(res: Response): void {
    this.sseClients.delete(res);
  }

  public closeAllClients(): void {
    for (const client of this.sseClients) {
      try {
        client.end();
      } catch {
        // Ignore already-closed responses
      }
    }
    this.sseClients.clear();
  }

  public broadcast(event: string, data: unknown): void {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.sseClients) {
      try {
        client.write(payload);
      } catch {
        this.sseClients.delete(client);
      }
    }
  }

  public getStreamStatus(): Record<NetworkId, boolean> {
    return { ...this.streamActive };
  }

  public start(): void {
    if (this.timer) return;
    this.stopped = false;
    // Initial immediate poll for both networks
    void this.pollAll();
    this.startLedgerStream('mainnet');
    this.startLedgerStream('testnet');
    // Fallback safety poll every 5s in case a stream drops or no ledgers arrive
    this.timer = setInterval(() => {
      void this.pollAll();
    }, POLL_INTERVAL_MS);
    this.ttlKeeperTimer = setInterval(() => {
      void this.runTtlKeeper();
    }, TTL_KEEPER_INTERVAL_MS);
  }

  public async runTtlKeeper(): Promise<void> {
    const extended = await runSeatTtlKeeper(this.state.seats);
    for (const item of extended) {
      try {
        appendAuditEntry({
          timestamp: new Date().toISOString(),
          type: 'ttl_extended',
          network: item.network,
          assetId: item.assetId,
          txHash: item.txHash,
          summary: `Extended Soroban SeatPolicy TTL for ${item.seatId}`,
          meta: { seatId: item.seatId },
        });
      } catch {
        // Ignore audit disk errors
      }
    }
  }

  public stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.ttlKeeperTimer) {
      clearInterval(this.ttlKeeperTimer);
      this.ttlKeeperTimer = null;
    }
    for (const net of ['mainnet', 'testnet'] as NetworkId[]) {
      this.streamClosers[net]?.();
      delete this.streamClosers[net];
      if (this.reconnectTimers[net]) {
        clearTimeout(this.reconnectTimers[net]);
        delete this.reconnectTimers[net];
      }
      this.streamActive[net] = false;
    }
  }

  private startLedgerStream(network: NetworkId): void {
    if (this.stopped || this.streamClosers[network]) return;
    try {
      const server = new Horizon.Server(HORIZON_URLS[network]);
      const closeStream = server
        .ledgers()
        .cursor('now')
        .stream({
          onmessage: (ledger) => {
            this.streamActive[network] = true;
            const seq = typeof ledger?.sequence === 'number' ? ledger.sequence : undefined;
            void this.pollNetwork(network, seq);
          },
          onerror: () => {
            this.streamActive[network] = false;
            this.streamClosers[network]?.();
            delete this.streamClosers[network];
            if (!this.stopped && !this.reconnectTimers[network]) {
              this.reconnectTimers[network] = setTimeout(() => {
                delete this.reconnectTimers[network];
                this.startLedgerStream(network);
              }, 10_000);
            }
          },
        });
      this.streamClosers[network] = closeStream;
    } catch {
      this.streamActive[network] = false;
    }
  }

  public async pollAll(): Promise<void> {
    await Promise.all([this.pollNetwork('mainnet'), this.pollNetwork('testnet')]);
  }

  public async pollNetwork(network: NetworkId, knownLedger?: number): Promise<void> {
    if (this.runningNetworks.has(network)) return;
    this.runningNetworks.add(network);

    try {
      const networkAssets = this.state.assets.filter((a) => a.network === network);
      if (networkAssets.length === 0) return;

      let ledger = knownLedger && knownLedger > 0
        ? knownLedger
        : this.state.latestLedgers[network] || 0;
      if (!knownLedger) {
        try {
          const fetched = await fetchLatestLedger(network);
          if (fetched > 0) {
            ledger = fetched;
          }
        } catch {
          // Keep previous ledger if Horizon ledger endpoint times out
        }
      }
      if (ledger > 0) {
        this.state.latestLedgers[network] = ledger;
      }

      const snapshots: AssetSnapshot[] = [];
      const newAlerts: CanaryAlert[] = [];
      const triggeredSeats: EjectorSeat[] = [];

      const cutoffMs = Date.now() - 24 * 60 * 60 * 1000;
      const results = await Promise.all(
        networkAssets.map(async (asset) => {
          const recentAlertsCount = this.state.alerts.filter(
            (al) =>
              al.assetId === asset.id &&
              !al.simulated &&
              Date.parse(al.createdAt) >= cutoffMs
          ).length;
          const nextSnap = await fetchAssetSnapshot(asset, ledger, recentAlertsCount);
          return { asset, nextSnap };
        })
      );

      for (const { asset, nextSnap } of results) {
        const prevSnap = this.state.snapshots[asset.id];
        const history = this.state.history[asset.id] || [];
        if (prevSnap && !nextSnap.fetchError && !prevSnap.fetchError) {
          const diffs = diffSnapshots(prevSnap, nextSnap, history);
          for (const alert of diffs) {
            const duplicate = this.state.alerts.some(
              (existing) =>
                existing.assetId === alert.assetId &&
                existing.triggerType === alert.triggerType &&
                existing.evidenceHash === alert.evidenceHash
            );
            if (duplicate) continue;
            this.state.alerts.unshift(alert);
            newAlerts.push(alert);
            const triggered = await evaluateSeatsForAlert(this.state, alert);
            triggeredSeats.push(...triggered);
          }
        }

        this.state.snapshots[asset.id] = nextSnap;
        const hist = this.state.history[asset.id] || [];
        hist.unshift(nextSnap);
        this.state.history[asset.id] = hist.slice(0, 30);
        snapshots.push(nextSnap);
      }

      // Trim alerts list to latest 100
      this.state.alerts = this.state.alerts.slice(0, 100);
      this.state.lastTickAt[network] = new Date().toISOString();
      saveState(this.state);

      this.broadcast('tick', {
        network,
        ledgerSequence: this.state.latestLedgers[network],
        checkedAt: this.state.lastTickAt[network],
        snapshots,
      });

      for (const alert of newAlerts) {
        this.broadcast('alert', alert);
        void notifyAlert(alert);
        try {
          appendAuditEntry({
            timestamp: alert.createdAt,
            type: 'alert',
            network: alert.network,
            assetId: alert.assetId,
            ledgerSequence: alert.ledgerSequence,
            evidenceHash: alert.evidenceHash,
            txHash: alert.onChainTxHash,
            summary: alert.title,
            meta: {
              triggerType: alert.triggerType,
              severity: alert.severity,
              watchtowerPubKey: alert.watchtowerPubKey,
            },
          });
        } catch {
          // Never crash poll loop on audit disk error
        }
      }
      for (const seat of triggeredSeats) {
        this.broadcast('seat_triggered', seat);
        const matchedAlert = newAlerts.find((a) => a.id === seat.triggeredByAlertId);
        void notifySeatTriggered(seat, matchedAlert);
        try {
          appendAuditEntry({
            timestamp: seat.triggeredAt || new Date().toISOString(),
            type: 'seat_triggered',
            network: seat.network,
            assetId: seat.assetId,
            txHash: seat.executionTxHash,
            summary: `${seat.watchedCode} -> ${seat.exitAsset} (${seat.amount})`,
            meta: {
              seatId: seat.id,
              owner: seat.owner,
              triggeredByAlertId: seat.triggeredByAlertId,
            },
          });
        } catch {
          // Never crash poll loop on audit disk error
        }
      }
    } finally {
      this.runningNetworks.delete(network);
    }
  }
}
