# stellar-canary-watchtower

[![CI](https://github.com/stellar-canary/stellar-canary-watchtower/actions/workflows/ci.yml/badge.svg)](https://github.com/stellar-canary/stellar-canary-watchtower/actions/workflows/ci.yml)

Real-time 5-second **Stellar Horizon Watchtower**, deterministic **Trust Score & Diff Engine**, **Soroban RPC Relayer & XDR Builder**, **SDEX Path-Payment Builder**, **SSE Event Stream**, and **Testnet Live-Fire Sandbox**.

---

## Architecture

| File | Responsibility |
|---|---|
| [`src/index.ts`](./src/index.ts) | Express HTTP server (`PORT=4001`) exposing REST, SSE, and optional `API_KEY` auth |
| [`src/watchdog.ts`](./src/watchdog.ts) | 5-second polling loop (`POLL_INTERVAL_MS = 5000`) with 24h alert windowing, deduplication & SSE broadcaster |
| [`src/horizon.ts`](./src/horizon.ts) | Horizon client (`credit_alphanum4`/`12` orderbooks, 429/5xx backoff) + cached `stellar.toml` `[[CURRENCIES]]` parser |
| [`src/analyzer.ts`](./src/analyzer.ts) | Trust Score calculator (`0–100`, `A+`–`F`) and diff detector (flags, signers, TOML takedowns/delisting, rolling supply spikes) |
| [`src/soroban.ts`](./src/soroban.ts) | Soroban RPC client (`sac.approve`, `arm_seat`, `publish_alert`, `trigger_eject`, `submitSignedXdr`) |
| [`src/ejector.ts`](./src/ejector.ts) | Unsigned SDEX `pathPaymentStrictSend` XDR builder (with `/paths/strict-send` discovery) & alert-to-seat evaluator |
| [`src/notifier.ts`](./src/notifier.ts) | Webhook alert dispatcher (`ALERT_WEBHOOK_URL` & `DISCORD_WEBHOOK_URL`) |
| [`src/testnetSandbox.ts`](./src/testnetSandbox.ts) | Friendbot-funded Testnet sandbox (`CNRY` mint, SDEX liquidity, real `setOptions` mutations) |
| [`src/store.ts`](./src/store.ts) | Atomic, secret-free JSON state persistence (`data/state.json`) & pre-seeded Mainnet/Testnet assets |
| [`src/types.ts`](./src/types.ts) | Shared TypeScript interfaces and trigger bitmask constants |

---

## Pre-Seeded Assets

- **Mainnet:** `USDC` (Circle), `EURC` (Circle), `yUSDC` (UltraStellar), `AQUA` (Aquarius), `SHX` (Stronghold)
- **Testnet:** `USDC` (Circle Testnet) + dynamic `CNRY` Sandbox token when launched

---

## API Reference

### Health & State
- `GET /api/health` — Service health, `pollIntervalMs`, `latestLedgers`, `watchedCount`, `armedSeatsCount`.
- `GET /api/state?network=mainnet|testnet` — Current assets, snapshots, alerts, armed/triggered seats, and Testnet sandbox metadata (secrets never exposed).
- `GET /api/assets/:id/history` — Snapshot history (up to 30 ticks) and alerts for an asset.

### Asset Registry
- `POST /api/assets` — `{ network, code, issuer, label? }` — Tracks any Stellar asset and polls Horizon immediately.
- `DELETE /api/assets/:id` — Removes a watched asset.

### Non-Custodial Ejector Seats & Transaction Submission
- `POST /api/seats` — `{ network, owner, assetId, exitAsset, amount, minExitAmount, triggerMask, minSeverity }` — Arms a seat and returns unsigned SDEX `pathPaymentStrictSend` XDR plus `sacApproveXdr` and `sorobanArmXdr` when a Soroban contract ID is configured.
- `POST /api/seats/:id/disarm` — Disarms an active seat.
- `POST /api/seats/:id/manual-eject` — Triggers an immediate exit.
- `POST /api/tx/submit` — `{ network, signedXdr, target?: "horizon" | "soroban", seatId? }` — Broadcasts a user-signed XDR to Horizon or Soroban RPC.

### Canary Drills & Real Testnet Live-Fire
- `POST /api/simulate-incident` — `{ assetId, triggerType }` — Injects a labeled drill alert (`FLAG_TOGGLE`, `SIGNER_CHANGE`, `TOML_TAMPER`, `SUPPLY_SPIKE`, `CRITICAL_SCORE`) and evaluates matching seats.
- `POST /api/testnet/sandbox/create` — Funds fresh Testnet issuer & holder via Friendbot, mints `1000 CNRY`, and posts SDEX `CNRY -> XLM` buyback liquidity.
- `POST /api/testnet/sandbox/mutate` — `{ action: "enable_clawback" | "rotate_signer" | "mint_spike" }` — Submits a real Testnet transaction and polls Horizon immediately.

### Live Stream
- `GET /api/stream` — Server-Sent Events (`connected`, `tick`, `snapshot`, `alert`, `seat_armed`, `seat_triggered`).

---

## Commands

```bash
cp .env.example .env
npm install
npm run dev     # starts Watchtower + API on http://localhost:4001
npm run build   # compiles TypeScript to dist/
npm test        # runs unit tests (analyzer, horizon, store)
npm start       # runs compiled dist/index.js
```

### Environment Variables
See [`.env.example`](./.env.example) for all options:
- `PORT` — HTTP server port (defaults to `4001`).
- `API_KEY` — Optional API key required on `POST`/`DELETE` routes via `x-api-key` or `Authorization: Bearer`.
- `SOROBAN_RPC_TESTNET` / `SOROBAN_RPC_MAINNET` — Soroban RPC endpoints.
- `EJECTOR_CONTRACT_TESTNET` / `EJECTOR_CONTRACT_MAINNET` — Deployed `EjectorSeatContract` (`C...`) IDs (live Testnet contract: `CDCMLNLSOXRVT7M2TXELTPJESYZHLFC2FS3H6Q62USXORWMAHYVJSSJ4`, pre-filled in `.env.example`).
- `WATCHTOWER_SECRET` / `FILLER_SECRET` — Optional Stellar secret keys for automated `publish_alert` and `trigger_eject` relayer submission.
- `ALERT_WEBHOOK_URL` / `DISCORD_WEBHOOK_URL` — Optional webhook endpoints for real-time alert notifications.

---

## Copy-Pasteable `curl` & SSE Examples

### Health Check
```bash
curl -s http://localhost:4001/api/health
```
```json
{
  "ok": true,
  "service": "stellar-canary-watchtower",
  "pollIntervalMs": 5000,
  "latestLedgers": { "mainnet": 65903664, "testnet": 6157186 },
  "watchedCount": 6,
  "armedSeatsCount": 0
}
```

### Track Any Stellar Asset
```bash
curl -s -X POST http://localhost:4001/api/assets \
  -H "Content-Type: application/json" \
  -d '{
    "network": "mainnet",
    "code": "USDC",
    "issuer": "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN"
  }'
```

### Arm a Non-Custodial Ejector Seat (Returns Real Unsigned XDR)
```bash
curl -s -X POST http://localhost:4001/api/seats \
  -H "Content-Type: application/json" \
  -d '{
    "network": "testnet",
    "owner": "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    "assetId": "testnet:USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    "exitAsset": "XLM",
    "amount": "100",
    "minExitAmount": "90",
    "triggerMask": 6,
    "minSeverity": 75
  }'
```

### Fire a Canary Drill Incident
```bash
curl -s -X POST http://localhost:4001/api/simulate-incident \
  -H "Content-Type: application/json" \
  -d '{
    "assetId": "testnet:USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    "triggerType": "FLAG_TOGGLE"
  }'
```

### Subscribe to Live SSE Stream
```bash
curl -N http://localhost:4001/api/stream
```
Sample frames:
```text
event: connected
data: {"ok":true}

event: tick
data: {"network":"testnet","ledgerSequence":6157186,"checkedAt":"2026-12-09T09:46:22.782Z","snapshots":[...]}

event: alert
data: {"id":"alt_4c823d99","code":"USDC","triggerType":"FLAG_TOGGLE","severity":95,"evidenceHash":"..."}
```

---

## Contributing & License

Contributions are welcome! See [CONTRIBUTING.md](./CONTRIBUTING.md) and [SECURITY.md](./SECURITY.md). Run `npm run build && npm test` before submitting a PR.

Licensed under the [MIT License](./LICENSE).
