const assert = require("node:assert/strict");
const hre = require("hardhat");

const TOKEN = "0xbD875FBC6048461f703691793049Da082CeF9e78"; // cUSDCMock BSC testnet
const CAPS = [0n, 10_000_000n, 50_000_000n, 100_000_000n, 250_000_000n]; // 6 decimals

async function deploy() {
  const [program, triager, researcher, auditor, stranger] = await hre.ethers.getSigners();
  const V = await hre.ethers.getContractFactory("SealedScopeVault");
  const vault = await V.deploy(TOKEN, program.address, triager.address, auditor.address, CAPS);
  await vault.waitForDeployment();
  return { vault, program, triager, researcher, auditor, stranger };
}
async function expectRevert(promise, label) {
  try { await promise; } catch { return; }
  assert.fail(`expected revert: ${label}`);
}

describe("SealedScopeVault", function () {
  it("stores token, roles and committed caps", async function () {
    const { vault, program, triager, auditor } = await deploy();
    assert.equal(await vault.token(), TOKEN);
    assert.equal(await vault.program(), program.address);
    assert.equal(await vault.triager(), triager.address);
    assert.equal(await vault.auditor(), auditor.address);
    for (let i = 0; i < 5; i++) assert.equal(await vault.severityCaps(i), CAPS[i]);
    assert.equal(await vault.nextReportId(), 0n);
  });

  it("caps have no setter (constructor commit)", async function () {
    const { vault } = await deploy();
    const fns = vault.interface.fragments.filter(f => f.type === "function").map(f => f.name);
    assert.ok(!fns.some(n => /cap/i.test(n) && n !== "severityCaps"), fns.join(","));
  });

  it("rejects zero token/program/triager", async function () {
    const [program, triager, , auditor] = await hre.ethers.getSigners();
    const V = await hre.ethers.getContractFactory("SealedScopeVault");
    const Z = hre.ethers.ZeroAddress;
    await expectRevert(V.deploy(Z, program.address, triager.address, auditor.address, CAPS), "zero token");
    await expectRevert(V.deploy(TOKEN, Z, triager.address, auditor.address, CAPS), "zero program");
    await expectRevert(V.deploy(TOKEN, program.address, Z, auditor.address, CAPS), "zero triager");
  });

  it("triager/auditor are immutable (no setters)", async function () {
    const { vault } = await deploy();
    const fns = vault.interface.fragments.filter(f => f.type === "function").map(f => f.name);
    assert.ok(!fns.includes("setTriager"), fns.join(","));
    assert.ok(!fns.includes("setAuditor"), fns.join(","));
  });

  it("constructor enforces distinct program/triager/auditor", async function () {
    const [program, triager, , auditor] = await hre.ethers.getSigners();
    const V = await hre.ethers.getContractFactory("SealedScopeVault");
    const Z = hre.ethers.ZeroAddress;
    await expectRevert(V.deploy(TOKEN, program.address, program.address, auditor.address, CAPS), "program==triager");
    await expectRevert(V.deploy(TOKEN, program.address, triager.address, program.address, CAPS), "auditor==program");
    await expectRevert(V.deploy(TOKEN, program.address, triager.address, triager.address, CAPS), "auditor==triager");
    const ok = await V.deploy(TOKEN, program.address, triager.address, Z, CAPS); // zero auditor allowed
    await ok.waitForDeployment();
    assert.equal(await ok.auditor(), Z);
  });

  it("constructor enforces caps[0]=0 and monotonic caps", async function () {
    const [program, triager, , auditor] = await hre.ethers.getSigners();
    const V = await hre.ethers.getContractFactory("SealedScopeVault");
    await expectRevert(V.deploy(TOKEN, program.address, triager.address, auditor.address,
      [1n, 10n, 20n, 30n, 40n]), "caps[0] nonzero");
    await expectRevert(V.deploy(TOKEN, program.address, triager.address, auditor.address,
      [0n, 50n, 40n, 60n, 70n]), "caps decrease");
    const flat = await V.deploy(TOKEN, program.address, triager.address, auditor.address,
      [0n, 10n, 10n, 10n, 10n]); // non-decreasing is allowed
    await flat.waitForDeployment();
  });

  it("submit rejects deadline beyond 90 days (before any FHE work)", async function () {
    const { vault, researcher } = await deploy();
    const now = (await hre.ethers.provider.getBlock("latest")).timestamp;
    const hash = hre.ethers.keccak256(hre.ethers.toUtf8Bytes("far"));
    await expectRevert(
      vault.connect(researcher).submitReport(hash, hre.ethers.ZeroHash, "0x", hre.ethers.ZeroHash, "0x", now + 91 * 86400),
      "deadline > 90d");
    await expectRevert(
      vault.connect(researcher).submitReport(hash, hre.ethers.ZeroHash, "0x", hre.ethers.ZeroHash, "0x", now - 1),
      "deadline past");
  });

  it("report hash replay guard is per researcher", async function () {
    const { vault, researcher, stranger } = await deploy();
    const addr = await vault.getAddress();
    const hash = hre.ethers.keccak256(hre.ethers.toUtf8Bytes("same-report"));
    // reportHashUsed is storage slot 4: mapping(address => mapping(bytes32 => bool))
    const inner = hre.ethers.keccak256(hre.ethers.AbiCoder.defaultAbiCoder()
      .encode(["address", "uint256"], [researcher.address, 4]));
    const slot = hre.ethers.keccak256(hre.ethers.AbiCoder.defaultAbiCoder()
      .encode(["bytes32", "bytes32"], [hash, inner]));
    await hre.network.provider.send("hardhat_setStorageAt", [addr, slot, hre.ethers.toBeHex(1, 32)]);
    assert.equal(await vault.reportHashUsed(researcher.address, hash), true);
    assert.equal(await vault.reportHashUsed(stranger.address, hash), false);
    const now = (await hre.ethers.provider.getBlock("latest")).timestamp;
    await expectRevert(
      vault.connect(researcher).submitReport(hash, hre.ethers.ZeroHash, "0x", hre.ethers.ZeroHash, "0x", now + 86400),
      "same researcher replay");
  });

  it("triager cannot approve or reject own report (self-triage)", async function () {
    const { vault, triager } = await deploy();
    const addr = await vault.getAddress();
    // _reports is storage slot 3; craft report 0: researcher=triager,
    // status=Submitted(1), deadline far future. Struct layout:
    // +0 researcher, +1 hash, +2..+5 FHE handles, +6 deadline|status packed.
    const base = BigInt(hre.ethers.keccak256(hre.ethers.AbiCoder.defaultAbiCoder()
      .encode(["uint256", "uint256"], [0, 3])));
    const set = (off, val) => hre.network.provider.send("hardhat_setStorageAt",
      [addr, hre.ethers.toBeHex(base + BigInt(off), 32), val]);
    await set(0, hre.ethers.zeroPadValue(triager.address, 32));
    const now = (await hre.ethers.provider.getBlock("latest")).timestamp;
    const packed = BigInt(now + 86400) | (1n << 64n); // deadline | status<<64
    await set(6, hre.ethers.toBeHex(packed, 32));
    const r = await vault.getReport(0);
    assert.equal(r.researcher, triager.address);
    assert.equal(Number(r.status), 1);
    await expectRevert(vault.connect(triager).reject(0), "self-reject");
    await expectRevert(vault.connect(triager).approve(0, hre.ethers.ZeroHash, "0x"), "self-approve");
  });

  it("guards lifecycle entry points", async function () {
    const { vault, stranger } = await deploy();
    await expectRevert(vault.connect(stranger).reject(0), "reject not triager");
    await expectRevert(vault.connect(stranger).claim(0), "claim not researcher");
    const [, triager] = await hre.ethers.getSigners();
    await expectRevert(vault.connect(triager).reject(99), "reject bad status");
  });

  it("empty report reads as None status", async function () {
    const { vault } = await deploy();
    const r = await vault.getReport(0);
    assert.equal(r.researcher, hre.ethers.ZeroAddress);
    assert.equal(Number(r.status), 0);
  });
});
