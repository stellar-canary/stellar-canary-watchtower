import crypto from 'node:crypto';
import { CanaryAlert, EjectorSeat } from './types.js';

const WEBHOOK_TIMEOUT_MS = 5000;
const RETRY_DELAY_MS = 250;

export function signWebhookPayload(rawBody: string, secret: string): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
}

async function postJson(
  url: string,
  body: unknown,
  extraHeaders: Record<string, string> = {},
  retries = 1
): Promise<void> {
  const rawBody = JSON.stringify(body);
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...extraHeaders,
        },
        body: rawBody,
        signal: controller.signal,
      });
      if (res.ok) {
        return;
      }
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt === retries) {
        console.error(`[Notifier] Webhook ${url} returned HTTP ${res.status}`);
        return;
      }
    } catch (err) {
      if (attempt === retries) {
        console.error(`[Notifier] Webhook delivery failed (${url}):`, err);
        return;
      }
    } finally {
      clearTimeout(timer);
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
  }
}

function buildWebhookHeaders(body: unknown): Record<string, string> {
  const secret = process.env.ALERT_WEBHOOK_SECRET?.trim();
  if (!secret) return {};
  return {
    'X-Canary-Signature-256': signWebhookPayload(JSON.stringify(body), secret),
  };
}

export async function notifyAlert(alert: CanaryAlert): Promise<void> {
  const webhookUrl = process.env.ALERT_WEBHOOK_URL?.trim();
  const discordUrl = process.env.DISCORD_WEBHOOK_URL?.trim();
  const tgToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const tgChatId = process.env.TELEGRAM_CHAT_ID?.trim();

  const deliveries: Promise<void>[] = [];

  if (webhookUrl) {
    const payload = { event: 'canary_alert', alert };
    deliveries.push(postJson(webhookUrl, payload, buildWebhookHeaders(payload)));
  }

  if (discordUrl) {
    deliveries.push(
      postJson(discordUrl, {
        embeds: [
          {
            title: `[SEV ${alert.severity}] ${alert.title}`,
            description: alert.details,
            color: alert.severity >= 90 ? 0xf43f5e : 0xf59e0b,
            fields: [
              { name: 'Asset', value: `${alert.code} (${alert.network})`, inline: true },
              { name: 'Trigger', value: alert.triggerType, inline: true },
              {
                name: 'Evidence SHA-256',
                value: `\`${alert.evidenceHash.slice(0, 16)}...\``,
                inline: false,
              },
            ],
            timestamp: alert.createdAt,
          },
        ],
      })
    );
  }

  if (tgToken && tgChatId) {
    const text = [
      `[SEV ${alert.severity}] ${alert.title}`,
      alert.details,
      `Asset: ${alert.code} (${alert.network})`,
      `Evidence: ${alert.evidenceHash.slice(0, 16)}...`,
    ].join('\n');
    deliveries.push(
      postJson(`https://api.telegram.org/bot${tgToken}/sendMessage`, {
        chat_id: tgChatId,
        text,
      })
    );
  }

  if (deliveries.length > 0) {
    await Promise.allSettled(deliveries);
  }
}

export async function notifySeatTriggered(
  seat: EjectorSeat,
  alert?: CanaryAlert
): Promise<void> {
  const webhookUrl = process.env.ALERT_WEBHOOK_URL?.trim();
  const discordUrl = process.env.DISCORD_WEBHOOK_URL?.trim();
  const tgToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const tgChatId = process.env.TELEGRAM_CHAT_ID?.trim();

  const deliveries: Promise<void>[] = [];
  const summary = `${seat.amount} ${seat.watchedCode} -> >=${seat.minExitAmount} ${seat.exitAsset}`;

  if (webhookUrl) {
    const payload = { event: 'seat_triggered', seat, alert };
    deliveries.push(postJson(webhookUrl, payload, buildWebhookHeaders(payload)));
  }

  if (discordUrl) {
    deliveries.push(
      postJson(discordUrl, {
        embeds: [
          {
            title: `Ejector Seat Triggered: ${seat.watchedCode} -> ${seat.exitAsset}`,
            description: seat.executionNote || summary,
            color: 0xf43f5e,
            fields: [
              { name: 'Policy', value: summary, inline: true },
              { name: 'Network', value: seat.network, inline: true },
              ...(seat.executionTxHash
                ? [{ name: 'Tx Hash', value: `\`${seat.executionTxHash}\``, inline: false }]
                : []),
            ],
            timestamp: seat.triggeredAt || new Date().toISOString(),
          },
        ],
      })
    );
  }

  if (tgToken && tgChatId) {
    const lines = [
      `Ejector Seat Triggered (${seat.network})`,
      `Policy: ${summary}`,
      seat.executionNote || '',
      seat.executionTxHash ? `Tx: ${seat.executionTxHash}` : '',
    ].filter(Boolean);
    deliveries.push(
      postJson(`https://api.telegram.org/bot${tgToken}/sendMessage`, {
        chat_id: tgChatId,
        text: lines.join('\n'),
      })
    );
  }

  if (deliveries.length > 0) {
    await Promise.allSettled(deliveries);
  }
}
