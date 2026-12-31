import fs from "fs";
import { ethers } from "ethers";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet as viemBsc } from "viem/chains";
import { ZamaSDK } from "@zama-fhe/sdk";
import { node } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import { bscTestnet as fheBsc } from "@zama-fhe/sdk/chains";

const RPC = "https://bsc-testnet-dataseed.bnbchain.org";
const CUSDC = "0xbD875FBC6048461f703691793049Da082CeF9e78";
const USDC = "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC";
const wallet = JSON.parse(fs.readFileSync(new URL("../.dummy-wallet.json", import.meta.url)));
const pk = wallet.privateKey.startsWith("0x") ? wallet.privateKey : "0x" + wallet.privateKey;
const provider = new ethers.JsonRpcProvider(RPC, 97);
const signer = new ethers.Wallet(pk, provider);
const me = signer.address;
console.log("wallet", me, "tBNB", ethers.formatEther(await provider.getBalance(me)));

const artifact = JSON.parse(fs.readFileSync(new URL("../artifacts/contracts/SealedScopeVault.sol/SealedScopeVault.json", import.meta.url)));
const caps = [0n, 10_000000n, 50_000000n, 100_000000n, 250_000000n];
const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, signer);
const vault = await factory.deploy(CUSDC, me, me, me, caps);
const deployTx = vault.deploymentTransaction();
await vault.waitForDeployment();
const vaultAddr = await vault.getAddress();
console.log("VAULT", vaultAddr, "deployTx", deployTx.hash);

const usdc = new ethers.Contract(USDC, ["function mint(address,uint256)","function approve(address,uint256) returns(bool)","function balanceOf(address) view returns(uint256)"], signer);
const cusdc = new ethers.Contract(CUSDC, ["function wrap(address,uint256) returns(bytes32)","function setOperator(address,uint48)","function isOperator(address,address) view returns(bool)"], signer);

async function send(label, txPromise) {
  const tx = await txPromise;
  const rc = await tx.wait();
  console.log(label, tx.hash, "gasUsed", rc.gasUsed.toString(), "status", rc.status);
  return rc;
}
await send("mint", usdc.mint(me, 100_000000n));
await send("approve", usdc.approve(CUSDC, 100_000000n));
await send("wrap", cusdc.wrap(me, 100_000000n));
const until = Math.floor(Date.now()/1000) + 86400;
await send("setOperator", cusdc.setOperator(vaultAddr, until));

// SDK encrypt
const account = privateKeyToAccount(pk);
const publicClient = createPublicClient({ chain: viemBsc, transport: http(RPC) });
const walletClient = createWalletClient({ account, chain: viemBsc, transport: http(RPC) });
const chain = { ...fheBsc, network: RPC };
const config = createConfig({ chains: [chain], publicClient, walletClient, relayers: { [chain.id]: node() } });
const sdk = new ZamaSDK(config);

let enc = await sdk.encrypt({ values: [{ value: 100_000000n, type: "euint64" }], contractAddress: vaultAddr, userAddress: me });
await send("fund", vault.fund(enc.encryptedValues[0], enc.inputProof));

const reportHash = ethers.keccak256(ethers.toUtf8Bytes("sealedscope-dummy-report-1"));
const deadline = Math.floor(Date.now()/1000) + 86400;
enc = await sdk.encrypt({ values: [{ value: 2n, type: "euint8" }, { value: 80_000000n, type: "euint64" }], contractAddress: vaultAddr, userAddress: me });
// submitReport needs separate proofs per input? single proof covers both handles in order
await send("submit", vault.submitReport(reportHash, enc.encryptedValues[0], enc.inputProof, enc.encryptedValues[1], enc.inputProof, deadline));

enc = await sdk.encrypt({ values: [{ value: 2n, type: "euint8" }], contractAddress: vaultAddr, userAddress: me });
await send("approveReport", vault.approve(0, enc.encryptedValues[0], enc.inputProof));
await send("claim", vault.claim(0));

const r = await vault.getReport(0);
console.log("report status", r[7].toString(), "researcher", r[0]);
console.log("tBNB akhir", ethers.formatEther(await provider.getBalance(me)));
