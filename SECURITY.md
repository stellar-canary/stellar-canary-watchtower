# Security Policy

## Scope
`stellar-canary-watchtower` monitors Stellar Horizon and `stellar.toml` manifests, builds unsigned Stellar/Soroban XDRs, and optionally submits on-chain `publish_alert` / `trigger_eject` transactions when configured with `WATCHTOWER_SECRET` or `FILLER_SECRET`.

## Reporting a Vulnerability
Please **do not** open a public GitHub issue for security vulnerabilities.
Email maintainers or use GitHub Private Vulnerability Reporting with:
1. Affected file/endpoint and reproduction steps
2. Impact assessment (e.g., false-positive trigger, secret exposure, auth bypass)
3. Suggested remediation if known

We aim to acknowledge reports within 48 hours.
