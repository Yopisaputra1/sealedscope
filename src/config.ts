import type { Deployment, SeverityTier } from "../types/sealedscope.js";
export const BSC_TESTNET: Deployment = {
  network: "bscTestnet", chainId: 97,
  vault: "0xC25B396Ea70A20a53a8dECc84c3BaFAf18614CeC",
  token: "0xbD875FBC6048461f703691793049Da082CeF9e78",
  caps: [0n, 10_000_000n, 50_000_000n, 100_000_000n, 250_000_000n],
};
/** Mirror of the on-chain homomorphic clamp: payout = min(ask, cap[tier]). */
export function payout(ask: bigint, tier: SeverityTier): bigint {
  const cap = BSC_TESTNET.caps[tier];
  return ask < cap ? ask : cap;
}
