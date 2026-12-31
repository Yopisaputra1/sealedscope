# payout-model (Rust)

Plaintext mirror of SealedScope's on-chain payout clamp:
`payout = min(ask, cap[tier])`, caps `[0, 10, 50, 100, 250]`.
The vault computes this over FHE-encrypted values; this CLI checks the
same rule (and the demo preset) without a wallet or chain.

```bash
cargo run -- 80 2   # ask=80 tier=2 (Medium) cap=50 payout=50
cargo test
```
