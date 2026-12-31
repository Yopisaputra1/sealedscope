import type { Deployment, SeverityTier } from "../types/sealedscope.js";
export const BSC_TESTNET: Deployment = {
  network: "bscTestnet", chainId: 97,
  vault: "0xe95eb427c9c3106177d86ab22858d791617e2c06",
  token: "0xbD875FBC6048461f703691793049Da082CeF9e78",
  caps: [0n, 100_000_000n, 500_000_000n, 2_000_000_000n, 10_000_000_000n],
};
/** Mirror of the on-chain homomorphic clamp: payout = min(ask, cap[tier]). */
export function payout(ask: bigint, tier: SeverityTier): bigint {
  const cap = BSC_TESTNET.caps[tier];
  return ask < cap ? ask : cap;
}
