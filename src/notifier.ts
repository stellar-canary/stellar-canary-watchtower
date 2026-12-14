import { CanaryAlert } from './types.js';

const WEBHOOK_TIMEOUT_MS = 5000;

async function postJson(url: string, body: unknown): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      console.error(`[Notifier] Webhook ${url} returned HTTP ${res.status}`);
    }
  } catch (err) {
    console.error(`[Notifier] Webhook delivery failed (${url}):`, err);
  } finally {
    clearTimeout(timer);
  }
}

export async function notifyAlert(alert: CanaryAlert): Promise<void> {
  const webhookUrl = process.env.ALERT_WEBHOOK_URL?.trim();
  const discordUrl = process.env.DISCORD_WEBHOOK_URL?.trim();

  const deliveries: Promise<void>[] = [];

  if (webhookUrl) {
    deliveries.push(
      postJson(webhookUrl, {
        event: 'canary_alert',
        alert,
      })
    );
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
              { name: 'Evidence SHA-256', value: `\`${alert.evidenceHash.slice(0, 16)}...\``, inline: false },
            ],
            timestamp: alert.createdAt,
          },
        ],
      })
    );
  }

  if (deliveries.length > 0) {
    await Promise.allSettled(deliveries);
  }
}
