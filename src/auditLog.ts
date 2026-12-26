import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_AUDIT_FILE = path.resolve(__dirname, '../data/audit.ndjson');

export type AuditEventType = 'alert' | 'seat_triggered' | 'ttl_extended' | 'quorum_attestation';

export interface AuditEntry {
  timestamp: string;
  type: AuditEventType;
  network: string;
  assetId?: string;
  ledgerSequence?: number;
  evidenceHash?: string;
  txHash?: string;
  summary: string;
  meta?: Record<string, unknown>;
}

export function appendAuditEntry(
  entry: AuditEntry,
  targetFile = DEFAULT_AUDIT_FILE
): void {
  const dir = path.dirname(targetFile);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.appendFileSync(targetFile, `${JSON.stringify(entry)}\n`, 'utf-8');
}

export function readAuditEntries(
  options: { limit?: number; assetId?: string; type?: AuditEventType } = {},
  targetFile = DEFAULT_AUDIT_FILE
): AuditEntry[] {
  if (!fs.existsSync(targetFile)) {
    return [];
  }
  const limit = Math.max(1, Math.min(500, options.limit ?? 100));
  const raw = fs.readFileSync(targetFile, 'utf-8');
  const lines = raw.trim().split('\n').filter(Boolean);

  const results: AuditEntry[] = [];
  for (let i = lines.length - 1; i >= 0 && results.length < limit; i--) {
    try {
      const parsed = JSON.parse(lines[i]) as AuditEntry;
      if (options.assetId && parsed.assetId !== options.assetId) continue;
      if (options.type && parsed.type !== options.type) continue;
      results.push(parsed);
    } catch {
      // Skip malformed line
    }
  }
  return results;
}
