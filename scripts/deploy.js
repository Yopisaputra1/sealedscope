// Deploy SealedScopeVault. Env: TOKEN_ADDRESS, TRIAGER_ADDRESS,
// AUDITOR_ADDRESS (optional), CAPS (comma list, 6-decimal base units).
// Signer = first Hardhat account (PRIVATE_KEY via hardhat.config.js, testnet only).
const hre = require("hardhat");
async function main() {
  const [program] = await hre.ethers.getSigners();
  const token = process.env.TOKEN_ADDRESS || "0xbD875FBC6048461f703691793049Da082CeF9e78";
  const triager = process.env.TRIAGER_ADDRESS || program.address;
  const auditor = process.env.AUDITOR_ADDRESS || hre.ethers.ZeroAddress;
  const caps = (process.env.CAPS || "0,10000000,50000000,100000000,250000000").split(",").map(BigInt);
  if (caps.length !== 5) throw new Error("CAPS must have 5 values");
  const V = await hre.ethers.getContractFactory("SealedScopeVault");
  const vault = await V.deploy(token, program.address, triager, auditor, caps);
  await vault.waitForDeployment();
  console.log(JSON.stringify({ network: hre.network.name, vault: await vault.getAddress(), token, program: program.address, triager, auditor, caps: caps.map(String) }, null, 2));
}
main().catch((e) => { console.error(e); process.exit(1); });
