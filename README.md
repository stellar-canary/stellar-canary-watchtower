# stellar-canary-watchtower

Real-time 5-second **Stellar Horizon Watchtower**, deterministic **Trust Score & Diff Engine**, non-custodial **SDEX XDR Builder**, **SSE Event Stream**, and **Testnet Live-Fire Sandbox**.

---

## Architecture

| File | Responsibility |
|---|---|
| [`src/index.ts`](./src/index.ts) | Express HTTP server (`PORT=4001`) exposing REST & SSE endpoints |
| [`src/watchdog.ts`](./src/watchdog.ts) | 5-second polling loop (`POLL_INTERVAL_MS = 5000`) with overlap guard & SSE broadcaster |
| [`src/horizon.ts`](./src/horizon.ts) | Horizon Mainnet & Testnet client (9s timeout) + `stellar.toml` SHA-256 fetcher |
| [`src/analyzer.ts`](./src/analyzer.ts) | Trust Score calculator (`0–100`, `A+`–`F`) and snapshot diff detector |
| [`src/ejector.ts`](./src/ejector.ts) | Unsigned Stellar `pathPaymentStrictSend` XDR builder & alert-to-seat evaluator |
| [`src/testnetSandbox.ts`](./src/testnetSandbox.ts) | Friendbot-funded Testnet sandbox (`CNRY` mint, SDEX liquidity, real `setOptions` mutations) |
| [`src/store.ts`](./src/store.ts) | Atomic JSON state persistence (`data/state.json`) & pre-seeded Mainnet/Testnet assets |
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

### Non-Custodial Ejector Seats
- `POST /api/seats` — `{ network, owner, assetId, exitAsset, amount, minExitAmount, triggerMask, minSeverity }` — Arms a seat and returns a real unsigned Stellar XDR.
- `POST /api/seats/:id/disarm` — Disarms an active seat.
- `POST /api/seats/:id/manual-eject` — Triggers an immediate exit.

### Canary Drills & Real Testnet Live-Fire
- `POST /api/simulate-incident` — `{ assetId, triggerType }` — Injects a labeled drill alert (`FLAG_TOGGLE`, `SIGNER_CHANGE`, `TOML_TAMPER`, `SUPPLY_SPIKE`, `CRITICAL_SCORE`) and evaluates matching seats.
- `POST /api/testnet/sandbox/create` — Funds fresh Testnet issuer & holder via Friendbot, mints `1000 CNRY`, and posts SDEX `CNRY -> XLM` buyback liquidity.
- `POST /api/testnet/sandbox/mutate` — `{ action: "enable_clawback" | "rotate_signer" | "mint_spike" }` — Submits a real Testnet transaction and polls Horizon immediately.

### Live Stream
- `GET /api/stream` — Server-Sent Events (`connected`, `tick`, `snapshot`, `alert`, `seat_armed`, `seat_triggered`).

---

## Commands

```bash
npm install
npm run dev     # starts Watchtower + API on http://localhost:4001
npm run build   # compiles TypeScript to dist/
npm start       # runs compiled dist/index.js
```

### Environment Variables
- `PORT` — HTTP server port (defaults to `4001`).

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

Pull requests are welcome. Run `npm run build` (`tsc`) to verify type safety before submitting.

Licensed under the [MIT License](./LICENSE).
