import { verifyAlertAttestation } from './soroban.js';
import { CanaryAlert } from './types.js';
import { isValidStellarPublicKey } from './validation.js';

export interface QuorumRecord {
  evidenceHash: string;
  assetId: string;
  network: string;
  triggerMask: number;
  severity: number;
  signers: string[];
  quorumReached: boolean;
  updatedAt: string;
}

const quorumStore = new Map<string, QuorumRecord>();

export function getQuorumConfig(): { threshold: number; peers: string[] } {
  const rawPeers = process.env.WATCHTOWER_PEERS || '';
  const peers = rawPeers
    .split(',')
    .map((p) => p.trim())
    .filter((p) => isValidStellarPublicKey(p));
  const parsedThreshold = Number(process.env.QUORUM_THRESHOLD || 1);
  const threshold =
    Number.isInteger(parsedThreshold) && parsedThreshold >= 1 ? parsedThreshold : 1;
  return { threshold, peers };
}

export function recordPeerAttestation(alert: CanaryAlert): {
  accepted: boolean;
  reason?: string;
  record?: QuorumRecord;
  threshold: number;
} {
  const { threshold, peers } = getQuorumConfig();

  if (!verifyAlertAttestation(alert)) {
    return {
      accepted: false,
      reason: 'Invalid or missing Ed25519 watchtower signature',
      threshold,
    };
  }

  const signer = alert.watchtowerPubKey!;
  if (peers.length > 0 && !peers.includes(signer)) {
    return {
      accepted: false,
      reason: `Watchtower key ${signer} is not in WATCHTOWER_PEERS allowlist`,
      threshold,
    };
  }

  const existing = quorumStore.get(alert.evidenceHash);
  const signers = existing ? [...existing.signers] : [];
  if (!signers.includes(signer)) {
    signers.push(signer);
  }

  const record: QuorumRecord = {
    evidenceHash: alert.evidenceHash,
    assetId: alert.assetId,
    network: alert.network,
    triggerMask: alert.triggerMask,
    severity: alert.severity,
    signers,
    quorumReached: signers.length >= threshold,
    updatedAt: new Date().toISOString(),
  };
  quorumStore.set(alert.evidenceHash, record);

  return { accepted: true, record, threshold };
}

export function getQuorumSummary() {
  const { threshold, peers } = getQuorumConfig();
  return {
    threshold,
    configuredPeers: peers,
    trackedEvidenceCount: quorumStore.size,
    records: Array.from(quorumStore.values()).slice(-50).reverse(),
  };
}

export function clearQuorumStore(): void {
  quorumStore.clear();
}
