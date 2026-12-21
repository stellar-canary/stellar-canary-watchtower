import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { notifyAlert, notifySeatTriggered, signWebhookPayload } from './notifier.js';
import { CanaryAlert, EjectorSeat } from './types.js';

const originalFetch = globalThis.fetch;

const ENV_KEYS = [
  'ALERT_WEBHOOK_URL',
  'ALERT_WEBHOOK_SECRET',
  'DISCORD_WEBHOOK_URL',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_CHAT_ID',
] as const;

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of ENV_KEYS) {
    delete process.env[key];
  }
});

const SAMPLE_ALERT: CanaryAlert = {
  id: 'alt_test1',
  assetId: 'testnet:CNRY:GISSUER',
  network: 'testnet',
  code: 'CNRY',
  issuer: 'GISSUER',
  triggerType: 'FLAG_TOGGLE',
  triggerMask: 2,
  severity: 95,
  title: 'CNRY: Clawback Enabled',
  details: 'AUTH_CLAWBACK_ENABLED turned ON',
  evidenceHash: 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
  ledgerSequence: 12345,
  createdAt: '2026-12-21T12:00:00.000Z',
  simulated: false,
};

const SAMPLE_SEAT: EjectorSeat = {
  id: 'seat_test1',
  network: 'testnet',
  owner: 'GOWNER',
  assetId: 'testnet:CNRY:GISSUER',
  watchedCode: 'CNRY',
  watchedIssuer: 'GISSUER',
  exitAsset: 'XLM',
  amount: '100',
  minExitAmount: '90',
  triggerMask: 2,
  minSeverity: 75,
  status: 'triggered',
  unsignedXdr: 'AAAA',
  sorobanCallParams: {
    method: 'arm_seat',
    watchedCode: 'CNRY',
    exitAsset: 'XLM',
    maxAmount: '100',
    minExitAmount: '90',
    triggerMask: 2,
    minSeverity: 75,
  },
  createdAt: '2026-12-21T11:55:00.000Z',
  triggeredAt: '2026-12-21T12:00:00.000Z',
  triggeredByAlertId: 'alt_test1',
  executionTxHash: 'txhash123',
  executionNote: 'Executed real Testnet SDEX escape swap',
};

test('signWebhookPayload produces sha256 HMAC signature', () => {
  const sig = signWebhookPayload('{"hello":"world"}', 'my-secret');
  assert.match(sig, /^sha256=[0-9a-f]{64}$/);
  assert.equal(sig, signWebhookPayload('{"hello":"world"}', 'my-secret'));
});

test('notifyAlert sends HMAC-signed webhook, Discord embed, and Telegram message with retry on 503', async () => {
  process.env.ALERT_WEBHOOK_URL = 'https://hooks.example.com/canary';
  process.env.ALERT_WEBHOOK_SECRET = 'top-secret';
  process.env.DISCORD_WEBHOOK_URL = 'https://discord.example.com/webhook';
  process.env.TELEGRAM_BOT_TOKEN = '12345:ABC';
  process.env.TELEGRAM_CHAT_ID = '-100999';

  const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  let webhookAttempts = 0;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers || {}) as Record<string, string>;
    const body = String(init?.body || '');
    calls.push({ url, headers, body });

    if (url === process.env.ALERT_WEBHOOK_URL) {
      webhookAttempts += 1;
      if (webhookAttempts === 1) {
        return new Response('unavailable', { status: 503 });
      }
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  await notifyAlert(SAMPLE_ALERT);

  // 2 attempts for webhook (initial 503 + 1 retry) + 1 Discord + 1 Telegram = 4
  assert.equal(calls.length, 4);
  const webhookCall = calls.find((c) => c.url === process.env.ALERT_WEBHOOK_URL);
  assert.ok(webhookCall);
  assert.equal(
    webhookCall.headers['X-Canary-Signature-256'],
    signWebhookPayload(webhookCall.body, 'top-secret')
  );

  const discordCall = calls.find((c) => c.url === process.env.DISCORD_WEBHOOK_URL);
  assert.ok(discordCall);
  assert.ok(discordCall.body.includes('[SEV 95] CNRY: Clawback Enabled'));

  const tgCall = calls.find((c) => c.url.includes('api.telegram.org'));
  assert.ok(tgCall);
  const tgJson = JSON.parse(tgCall.body) as { chat_id: string; text: string };
  assert.equal(tgJson.chat_id, '-100999');
  assert.ok(tgJson.text.includes('CNRY (testnet)'));
});

test('notifySeatTriggered delivers signed webhook and Telegram summary', async () => {
  process.env.ALERT_WEBHOOK_URL = 'https://hooks.example.com/seat';
  process.env.ALERT_WEBHOOK_SECRET = 'seat-secret';
  process.env.TELEGRAM_BOT_TOKEN = '12345:ABC';
  process.env.TELEGRAM_CHAT_ID = '42';

  const calls: Array<{ url: string; body: string }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), body: String(init?.body || '') });
    return new Response('ok', { status: 200 });
  }) as typeof fetch;

  await notifySeatTriggered(SAMPLE_SEAT, SAMPLE_ALERT);

  assert.equal(calls.length, 2);
  const webhook = JSON.parse(calls[0].body) as { event: string; seat: EjectorSeat };
  assert.equal(webhook.event, 'seat_triggered');
  assert.equal(webhook.seat.id, 'seat_test1');
  assert.ok(calls[1].body.includes('txhash123'));
});
