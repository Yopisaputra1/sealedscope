//! Plaintext model of SealedScope's homomorphic payout clamp.
//!
//! On-chain, `SealedScopeVault` computes `min(ask, cap[tier])` over
//! FHE-encrypted values. This crate mirrors that rule in plain Rust so the
//! demo preset and tier table can be checked without a wallet or chain.

/// Public severity caps committed in the vault constructor (whole tokens).
pub const CAPS: [u64; 5] = [0, 10, 50, 100, 250];

/// Tier names matching the frontend selector.
pub const TIERS: [&str; 5] = ["Reject", "Low", "Medium", "High", "Critical"];

/// Payout for a researcher `ask` approved at `tier`: `min(ask, cap[tier])`.
/// Returns `None` for an unknown tier.
pub fn payout(ask: u64, tier: usize) -> Option<u64> {
    CAPS.get(tier).map(|cap| ask.min(*cap))
}
