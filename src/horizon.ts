import crypto from 'node:crypto';
import { computeRiskBreakdown } from './analyzer.js';
import { AssetSnapshot, NetworkId, TomlStatus, WatchedAsset } from './types.js';

export const HORIZON_URLS: Record<NetworkId, string> = {
  mainnet: 'https://horizon.stellar.org',
  testnet: 'https://horizon-testnet.stellar.org',
};

const FETCH_TIMEOUT_MS = 9000;

async function fetchJsonWithTimeout<T>(url: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTomlStatus(domain: string, code: string, issuer: string): Promise<TomlStatus> {
  if (!domain) {
    return { domain: '', url: null, reachable: false, sha256: null, assetListed: false };
  }
  const url = `https://${domain}/.well-known/stellar.toml`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      return {
        domain,
        url,
        reachable: false,
        sha256: null,
        assetListed: false,
        error: `HTTP ${res.status}`,
      };
    }
    const text = await res.text();
    const sha256 = crypto.createHash('sha256').update(text).digest('hex');
    const assetListed = text.includes(code) && text.includes(issuer);
    return { domain, url, reachable: true, sha256, assetListed };
  } catch (err) {
    return {
      domain,
      url,
      reachable: false,
      sha256: null,
      assetListed: false,
      error: err instanceof Error ? err.message : 'Fetch failed',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchLatestLedger(network: NetworkId): Promise<number> {
  const base = HORIZON_URLS[network];
  const data = await fetchJsonWithTimeout<{
    _embedded: { records: Array<{ sequence: number }> };
  }>(`${base}/ledgers?order=desc&limit=1`);
  return data._embedded.records[0]?.sequence ?? 0;
}

interface HorizonAccountResponse {
  id: string;
  home_domain?: string;
  flags: {
    auth_required: boolean;
    auth_revocable: boolean;
    auth_immutable: boolean;
    auth_clawback_enabled: boolean;
  };
  thresholds: {
    low_threshold: number;
    med_threshold: number;
    high_threshold: number;
  };
  signers: Array<{
    key: string;
    weight: number;
    type: string;
  }>;
}

interface HorizonAssetsResponse {
  _embedded: {
    records: Array<{
      asset_code: string;
      asset_issuer: string;
      balances?: { authorized?: string; authorized_to_maintain_liabilities?: string };
      amount?: string;
      accounts?: { authorized?: number };
      num_accounts?: number;
    }>;
  };
}

interface HorizonOrderbookResponse {
  bids: Array<{ price: string; amount: string }>;
}

export async function fetchAssetSnapshot(
  asset: WatchedAsset,
  ledgerSequence: number,
  recentAlertsCount = 0
): Promise<AssetSnapshot> {
  const base = HORIZON_URLS[asset.network];
  const now = new Date().toISOString();

  try {
    const [account, assetResp, orderbook] = await Promise.all([
      fetchJsonWithTimeout<HorizonAccountResponse>(`${base}/accounts/${asset.issuer}`),
      fetchJsonWithTimeout<HorizonAssetsResponse>(
        `${base}/assets?asset_code=${encodeURIComponent(asset.code)}&asset_issuer=${encodeURIComponent(asset.issuer)}`
      ).catch(() => ({ _embedded: { records: [] } })),
      fetchJsonWithTimeout<HorizonOrderbookResponse>(
        `${base}/order_book?selling_asset_type=credit_alphanum4&selling_asset_code=${encodeURIComponent(asset.code)}&selling_asset_issuer=${encodeURIComponent(asset.issuer)}&buying_asset_type=native&limit=5`
      ).catch(() => ({ bids: [] })),
    ]);

    const assetRec = assetResp._embedded.records[0];
    const supply =
      assetRec?.balances?.authorized ?? assetRec?.amount ?? '0';
    const numAccounts =
      assetRec?.accounts?.authorized ?? assetRec?.num_accounts ?? 0;

    const xlmBidDepth = orderbook.bids
      .reduce((sum, b) => sum + Number.parseFloat(b.amount || '0'), 0)
      .toFixed(2);

    const homeDomain = account.home_domain ?? '';
    const toml = await fetchTomlStatus(homeDomain, asset.code, asset.issuer);

    const partial: Omit<AssetSnapshot, 'risk'> = {
      id: `snap_${crypto.randomUUID().slice(0, 8)}`,
      assetId: asset.id,
      network: asset.network,
      code: asset.code,
      issuer: asset.issuer,
      checkedAt: now,
      ledgerSequence,
      flags: {
        authRequired: Boolean(account.flags.auth_required),
        authRevocable: Boolean(account.flags.auth_revocable),
        authImmutable: Boolean(account.flags.auth_immutable),
        authClawbackEnabled: Boolean(account.flags.auth_clawback_enabled),
      },
      signers: account.signers.map((s) => ({
        key: s.key,
        weight: s.weight,
        type: s.type,
      })),
      thresholds: {
        low: account.thresholds.low_threshold,
        med: account.thresholds.med_threshold,
        high: account.thresholds.high_threshold,
      },
      homeDomain,
      toml,
      supply,
      numAccounts,
      xlmBidDepth,
    };

    return {
      ...partial,
      risk: computeRiskBreakdown(partial, recentAlertsCount),
    };
  } catch (err) {
    const partial: Omit<AssetSnapshot, 'risk'> = {
      id: `snap_${crypto.randomUUID().slice(0, 8)}`,
      assetId: asset.id,
      network: asset.network,
      code: asset.code,
      issuer: asset.issuer,
      checkedAt: now,
      ledgerSequence,
      flags: {
        authRequired: false,
        authRevocable: false,
        authImmutable: false,
        authClawbackEnabled: false,
      },
      signers: [],
      thresholds: { low: 0, med: 0, high: 0 },
      homeDomain: '',
      toml: { domain: '', url: null, reachable: false, sha256: null, assetListed: false },
      supply: '0',
      numAccounts: 0,
      xlmBidDepth: '0',
      fetchError: err instanceof Error ? err.message : 'Horizon fetch error',
    };

    return {
      ...partial,
      risk: computeRiskBreakdown(partial, recentAlertsCount),
    };
  }
}
