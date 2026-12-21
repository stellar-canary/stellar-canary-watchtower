import { Response } from 'express';
import { diffSnapshots } from './analyzer.js';
import { evaluateSeatsForAlert } from './ejector.js';
import { fetchAssetSnapshot, fetchLatestLedger } from './horizon.js';
import { notifyAlert, notifySeatTriggered } from './notifier.js';
import { saveState } from './store.js';
import { AssetSnapshot, CanaryAlert, EjectorSeat, NetworkId, StoreState } from './types.js';

export const POLL_INTERVAL_MS = 5000;

export class WatchdogEngine {
  private state: StoreState;
  private sseClients: Set<Response> = new Set();
  private runningNetworks: Set<NetworkId> = new Set();
  private timer: NodeJS.Timeout | null = null;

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

  public start(): void {
    if (this.timer) return;
    // Initial immediate poll for both networks
    void this.pollAll();
    this.timer = setInterval(() => {
      void this.pollAll();
    }, POLL_INTERVAL_MS);
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async pollAll(): Promise<void> {
    await Promise.all([this.pollNetwork('mainnet'), this.pollNetwork('testnet')]);
  }

  public async pollNetwork(network: NetworkId): Promise<void> {
    if (this.runningNetworks.has(network)) return;
    this.runningNetworks.add(network);

    try {
      const networkAssets = this.state.assets.filter((a) => a.network === network);
      if (networkAssets.length === 0) return;

      let ledger = this.state.latestLedgers[network] || 0;
      try {
        ledger = await fetchLatestLedger(network);
        if (ledger > 0) {
          this.state.latestLedgers[network] = ledger;
        }
      } catch {
        // Keep previous ledger if Horizon ledger endpoint times out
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
      }
      for (const seat of triggeredSeats) {
        this.broadcast('seat_triggered', seat);
        const matchedAlert = newAlerts.find((a) => a.id === seat.triggeredByAlertId);
        void notifySeatTriggered(seat, matchedAlert);
      }
    } finally {
      this.runningNetworks.delete(network);
    }
  }
}
