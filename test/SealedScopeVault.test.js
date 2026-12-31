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

  it("only program rotates triager/auditor", async function () {
    const { vault, stranger, researcher } = await deploy();
    await expectRevert(vault.connect(stranger).setTriager(researcher.address), "stranger setTriager");
    await expectRevert(vault.connect(stranger).setAuditor(researcher.address), "stranger setAuditor");
    await vault.setTriager(researcher.address);
    assert.equal(await vault.triager(), researcher.address);
    await expectRevert(vault.setTriager(hre.ethers.ZeroAddress), "zero triager");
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
