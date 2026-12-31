// Read-only on-chain check. Env: VAULT_ADDRESS, RPC_URL (default BSC testnet).
const { ethers } = require("ethers");
const ABI = ["function token() view returns (address)","function program() view returns (address)","function triager() view returns (address)","function severityCaps(uint256) view returns (uint64)","function nextReportId() view returns (uint256)","function getReport(uint256) view returns (address,bytes32,bytes32,bytes32,bytes32,bytes32,uint64,uint8)"];
async function main() {
  const vaultAddr = process.env.VAULT_ADDRESS || "0xe95eb427c9c3106177d86ab22858d791617e2c06";
  const provider = new ethers.JsonRpcProvider(process.env.RPC_URL || "https://bsc-testnet-dataseed.bnbchain.org", 97);
  const v = new ethers.Contract(vaultAddr, ABI, provider);
  const caps = await Promise.all([0,1,2,3,4].map(i => v.severityCaps(i)));
  const next = await v.nextReportId();
  const out = { vault: vaultAddr, token: await v.token(), program: await v.program(), triager: await v.triager(), caps: caps.map(String), nextReportId: next.toString() };
  if (next > 0n) { const r = await v.getReport(0); out.report0 = { researcher: r[0], status: Number(r[7]) }; }
  console.log(JSON.stringify(out, null, 2));
}
main().catch((e) => { console.error(e); process.exit(1); });
