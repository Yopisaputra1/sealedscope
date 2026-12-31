# Contributing

Testnet hackathon project — not audited, never hold real funds.

```bash
npm ci
npx hardhat compile
npx hardhat test
cargo test --manifest-path tools/payout-model/Cargo.toml
node scripts/verify.js   # read-only BSC testnet check
```

Rules: no secrets in commits (`.env` is gitignored), keep the demo in
`frontend/` and `docs/` identical, encrypted values must never get a public
decrypt ACL, and caps must stay constructor-only (no setter).
