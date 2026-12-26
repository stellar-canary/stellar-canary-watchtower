import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { appendAuditEntry, readAuditEntries } from './auditLog.js';
import { createRateLimiter } from './rateLimit.js';

test('appendAuditEntry and readAuditEntries persist and filter NDJSON entries', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canary-audit-'));
  const file = path.join(tmpDir, 'audit.ndjson');

  appendAuditEntry(
    {
      timestamp: '2026-12-26T00:00:00.000Z',
      type: 'alert',
      network: 'mainnet',
      assetId: 'mainnet:USDC:GABC',
      ledgerSequence: 100,
      evidenceHash: 'aa'.repeat(32),
      summary: 'Flag toggled',
    },
    file
  );
  appendAuditEntry(
    {
      timestamp: '2026-12-26T00:00:05.000Z',
      type: 'seat_triggered',
      network: 'mainnet',
      assetId: 'mainnet:AQUA:GDEF',
      txHash: 'tx123',
      summary: 'Ejected seat',
    },
    file
  );

  const all = readAuditEntries({ limit: 10 }, file);
  assert.equal(all.length, 2);
  assert.equal(all[0].type, 'seat_triggered'); // newest first

  const filtered = readAuditEntries({ assetId: 'mainnet:USDC:GABC' }, file);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].type, 'alert');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('createRateLimiter blocks requests exceeding maxRequests in window', () => {
  const middleware = createRateLimiter({ windowMs: 60_000, maxRequests: 2 });

  const makeRes = () => {
    const headers: Record<string, string> = {};
    let statusCode = 200;
    let body: unknown = null;
    const res = {
      setHeader(k: string, v: string) {
        headers[k] = v;
      },
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(payload: unknown) {
        body = payload;
        return this;
      },
      get statusCode() {
        return statusCode;
      },
      get headers() {
        return headers;
      },
      get body() {
        return body;
      },
    };
    return res;
  };

  const req = { ip: '127.0.0.1', socket: { remoteAddress: '127.0.0.1' } } as express.Request;

  let nextCalls = 0;
  middleware(req, makeRes() as unknown as express.Response, () => {
    nextCalls++;
  });
  middleware(req, makeRes() as unknown as express.Response, () => {
    nextCalls++;
  });
  assert.equal(nextCalls, 2);

  const blockedRes = makeRes();
  middleware(req, blockedRes as unknown as express.Response, () => {
    nextCalls++;
  });
  assert.equal(nextCalls, 2);
  assert.equal(blockedRes.statusCode, 429);
  assert.equal(blockedRes.headers['X-RateLimit-Remaining'], '0');
});
