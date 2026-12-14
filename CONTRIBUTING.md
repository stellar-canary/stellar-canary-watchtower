# Contributing to `stellar-canary-watchtower`

Thank you for contributing to **Stellar Canary**!

## Ecosystem Repositories
- [`stellar-canary-contracts`](https://github.com/stellar-canary/stellar-canary-contracts) — Soroban `EjectorSeat` smart contract
- [`stellar-canary-watchtower`](https://github.com/stellar-canary/stellar-canary-watchtower) — 5-second Horizon Watchtower & Soroban relayer (this repo)
- [`stellar-canary-terminal`](https://github.com/stellar-canary/stellar-canary-terminal) — React Security Operations Terminal UI

## Local Setup
```bash
cp .env.example .env
npm install
npm run dev
```

## Verification Before Opening a PR
```bash
npm run build
npm test
```

## Conventions
- Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`).
- Keep relative ESM imports ending in `.js` (`"module": "NodeNext"` in `tsconfig.json`).
- Never persist raw Stellar secret keys to disk (`data/state.json` is stripped by `sanitizeStateForDisk`).
