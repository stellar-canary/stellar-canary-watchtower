export type NetworkId = 'mainnet' | 'testnet';
export type GovernanceProfile = 'regulated' | 'permissionless';

export const TRIGGER_SIGNER_CHANGE = 1;
export const TRIGGER_FLAG_TOGGLE = 2;
export const TRIGGER_TOML_TAMPER = 4;
export const TRIGGER_SUPPLY_SPIKE = 8;
export const TRIGGER_CRITICAL_SCORE = 16;

export type TriggerType =
  | 'SIGNER_CHANGE'
  | 'FLAG_TOGGLE'
  | 'TOML_TAMPER'
  | 'SUPPLY_SPIKE'
  | 'CRITICAL_SCORE';

export interface IssuerFlags {
  authRequired: boolean;
  authRevocable: boolean;
  authImmutable: boolean;
  authClawbackEnabled: boolean;
}

export interface SignerInfo {
  key: string;
  weight: number;
  type: string;
}

export interface ThresholdsInfo {
  low: number;
  med: number;
  high: number;
}

export interface TomlStatus {
  domain: string;
  url: string | null;
  reachable: boolean;
  sha256: string | null;
  assetListed: boolean;
  error?: string;
}

export interface RiskFactor {
  code: string;
  label: string;
  impact: number;
  severity: 'ok' | 'warn' | 'danger';
}

export interface RiskBreakdown {
  score: number;
  grade: 'A+' | 'A' | 'B' | 'C' | 'D' | 'F';
  factors: RiskFactor[];
}

export interface AssetSnapshot {
  id: string;
  assetId: string;
  network: NetworkId;
  code: string;
  issuer: string;
  checkedAt: string;
  ledgerSequence: number;
  flags: IssuerFlags;
  signers: SignerInfo[];
  thresholds: ThresholdsInfo;
  homeDomain: string;
  toml: TomlStatus;
  supply: string;
  numAccounts: number;
  xlmBidDepth: string;
  governanceProfile?: GovernanceProfile;
  risk: RiskBreakdown;
  fetchError?: string;
}

export interface WatchedAsset {
  id: string;
  network: NetworkId;
  code: string;
  issuer: string;
  label: string;
  addedAt: string;
  governanceProfile?: GovernanceProfile;
  isSandbox?: boolean;
}

export interface CanaryAlert {
  id: string;
  assetId: string;
  network: NetworkId;
  code: string;
  issuer: string;
  triggerType: TriggerType;
  triggerMask: number;
  severity: number;
  title: string;
  details: string;
  evidenceHash: string;
  ledgerSequence: number;
  createdAt: string;
  simulated: boolean;
  onChainTxHash?: string;
  watchtowerPubKey?: string;
  signature?: string;
}

export type SeatStatus = 'armed' | 'triggered' | 'disarmed';

export interface EjectorSeat {
  id: string;
  network: NetworkId;
  owner: string;
  assetId: string;
  watchedCode: string;
  watchedIssuer: string;
  exitAsset: 'USDC' | 'XLM';
  amount: string;
  minExitAmount: string;
  triggerMask: number;
  minSeverity: number;
  status: SeatStatus;
  unsignedXdr: string;
  sorobanArmXdr?: string;
  sacApproveXdr?: string;
  onChainSeatTxHash?: string;
  sorobanCallParams: {
    method: 'arm_seat';
    watchedCode: string;
    exitAsset: string;
    maxAmount: string;
    minExitAmount: string;
    triggerMask: number;
    minSeverity: number;
  };
  createdAt: string;
  triggeredAt?: string;
  triggeredByAlertId?: string;
  executionTxHash?: string;
  executionNote?: string;
}

export interface TestnetSandboxState {
  active: boolean;
  issuerPublic: string;
  issuerSecret?: string;
  holderPublic: string;
  holderSecret?: string;
  assetCode: string;
  assetId: string;
  createdAt: string;
  lastTxHash?: string;
  lastAction?: string;
}

export interface StoreState {
  assets: WatchedAsset[];
  snapshots: Record<string, AssetSnapshot>;
  history: Record<string, AssetSnapshot[]>;
  alerts: CanaryAlert[];
  seats: EjectorSeat[];
  latestLedgers: Record<NetworkId, number>;
  lastTickAt: Record<NetworkId, string | null>;
  sandbox: TestnetSandboxState | null;
}

export interface SorobanStatus {
  configured: boolean;
  contractId: string | null;
  rpcUrl: string;
  watchtowerConfigured: boolean;
  fillerConfigured: boolean;
}
