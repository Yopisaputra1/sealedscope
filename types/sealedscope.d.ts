export type SeverityTier = 0 | 1 | 2 | 3 | 4;
export type ReportStatus = "None" | "Submitted" | "Approved" | "Claimed" | "Rejected";
export interface Deployment { network: string; chainId: number; vault: `0x${string}`; token: `0x${string}`; caps: readonly bigint[]; }
