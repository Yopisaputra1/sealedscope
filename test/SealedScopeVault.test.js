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

  // ------------------------------------------------------------ pause/refund
  // Local Hardhat has no FHE coprocessor, so submit/approve/claim success
  // paths cannot run here (pre-existing limit). Pause/refund gates sit
  // before any FHE call and refund itself makes no FHE call, so those are
  // fully exercised against MockConfidentialToken; report state that only
  // FHE paths can create is crafted in storage (slots verified by reads).
  async function deployMock() {
    const [program, triager, researcher, auditor, stranger] = await hre.ethers.getSigners();
    const M = await hre.ethers.getContractFactory("MockConfidentialToken");
    const mock = await M.deploy(); await mock.waitForDeployment();
    const V = await hre.ethers.getContractFactory("SealedScopeVault");
    const vault = await V.deploy(await mock.getAddress(), program.address, triager.address, auditor.address, CAPS);
    await vault.waitForDeployment();
    return { vault, mock, program, triager, researcher, auditor, stranger };
  }
  async function expectError(promise, name) {
    try { await promise; } catch (e) {
      const blob = String(e.message || "") + String(e.data || "");
      assert.ok(blob.includes(name), `expected ${name}, got: ${blob.slice(0, 300)}`);
      return;
    }
    assert.fail(`expected revert ${name}`);
  }
  // Succeeds past the named gates, then reverts later (FHE coprocessor
  // absent locally) — proves the gate did not block the call.
  async function expectPastGate(promise, names) {
    try { await promise; } catch (e) {
      const blob = String(e.message || "") + String(e.data || "");
      for (const n of names) assert.ok(!blob.includes(n), `blocked by ${n}: ${blob.slice(0, 300)}`);
      return;
    }
    assert.fail("expected later FHE revert on local Hardhat");
  }
  const setSlot = (addr, slot, val) => hre.network.provider.send("hardhat_setStorageAt",
    [addr, hre.ethers.toBeHex(slot, 32), hre.ethers.toBeHex(val, 32)]);
  // New state layout: slot5 paused|refunded|latestReportDeadline|
  // pauseStartedAt|accumulatedPausedDuration, slot6 approvedUnclaimedCount,
  // slot7 pendingReportCount. _reports stays slot3 (struct +7 pausedAtSubmit).
  async function craftCounts(vault, { latest = 0, approved = 0, pending = 0 }) {
    const addr = await vault.getAddress();
    await setSlot(addr, 5, BigInt(latest) << 16n);
    await setSlot(addr, 6, BigInt(approved));
    await setSlot(addr, 7, BigInt(pending));
    assert.equal(await vault.latestReportDeadline(), BigInt(latest));
    assert.equal(await vault.approvedUnclaimedCount(), BigInt(approved));
    assert.equal(await vault.pendingReportCount(), BigInt(pending));
  }
  async function craftReport(vault, id, researcher, status, deadline, pausedAtSubmit = 0) {
    const addr = await vault.getAddress();
    const base = BigInt(hre.ethers.keccak256(hre.ethers.AbiCoder.defaultAbiCoder()
      .encode(["uint256", "uint256"], [id, 3])));
    await setSlot(addr, base, BigInt(researcher));
    await setSlot(addr, base + 6n, BigInt(deadline) | (BigInt(status) << 64n));
    await setSlot(addr, base + 7n, BigInt(pausedAtSubmit));
  }
  async function increaseTime(sec) {
    await hre.network.provider.send("evm_increaseTime", [sec]);
    await hre.network.provider.send("evm_mine", []);
  }
  const nowTs = async () => (await hre.ethers.provider.getBlock("latest")).timestamp;
  function eventNames(vault, receipt) {
    return receipt.logs.map(l => { try { return vault.interface.parseLog(l)?.name; } catch { return null; } });
  }

  it("pause/unpause: program only, events, no double pause", async function () {
    const { vault, program, stranger } = await deployMock();
    assert.equal(await vault.paused(), false);
    assert.equal(await vault.CLAIM_WINDOW(), 30n * 86400n);
    await expectError(vault.connect(stranger).pause(), "NotProgram");
    await expectError(vault.connect(program).unpause(), "NotPaused");
    const rc = await (await vault.connect(program).pause()).wait();
    assert.ok(eventNames(vault, rc).includes("VaultPaused"));
    assert.equal(await vault.paused(), true);
    assert.ok((await vault.pauseStartedAt()) > 0n);
    await expectError(vault.connect(program).pause(), "AlreadyPaused");
    const rc2 = await (await vault.connect(program).unpause()).wait();
    assert.ok(eventNames(vault, rc2).includes("VaultUnpaused"));
    assert.equal(await vault.paused(), false);
    assert.equal(await vault.pauseStartedAt(), 0n);
  });

  it("paused blocks submit+approve, never claim/reject", async function () {
    const { vault, program, triager, researcher } = await deployMock();
    const now = await nowTs();
    await craftReport(vault, 0, researcher.address, 1, now + 86400); // Submitted
    await craftCounts(vault, { latest: now + 86400, pending: 1 });
    await vault.connect(program).pause();
    const hash = hre.ethers.keccak256(hre.ethers.toUtf8Bytes("paused-submit"));
    await expectError(vault.connect(researcher).submitReport(
      hash, hre.ethers.ZeroHash, "0x", hre.ethers.ZeroHash, "0x", now + 86400), "VaultIsPaused");
    await expectError(vault.connect(triager).approve(0, hre.ethers.ZeroHash, "0x"), "VaultIsPaused");
    // Reject still works while paused and releases the pending slot.
    await vault.connect(triager).reject(0);
    assert.equal(await vault.pendingReportCount(), 0n);
    // Claim is never pause-blocked: approved report proceeds past the
    // pause/expiry gates to the (locally absent) FHE coprocessor.
    await craftReport(vault, 1, researcher.address, 2, now + 86400); // Approved
    await expectPastGate(vault.connect(researcher).claim(1), ["VaultIsPaused", "Expired", "BadStatus"]);
  });

  it("pause extends report deadline (pause cannot expire a hunter)", async function () {
    const { vault, program, triager, researcher } = await deployMock();
    const now = await nowTs();
    const deadline = now + 100;
    await craftReport(vault, 0, researcher.address, 1, deadline);
    await craftCounts(vault, { latest: deadline, pending: 1 });
    await vault.connect(program).pause();
    await increaseTime(1000); // raw deadline long past while paused
    assert.ok((await vault.effectiveReportDeadline(0)) > BigInt(await nowTs()));
    await vault.connect(program).unpause();
    assert.ok((await vault.accumulatedPausedDuration()) >= 1000n);
    // Approve after the raw deadline is not Expired thanks to the extension.
    await expectPastGate(vault.connect(triager).approve(0, hre.ethers.ZeroHash, "0x"),
      ["Expired", "VaultIsPaused", "BadStatus"]);
    // Refund unlock also carries the pause extension.
    assert.ok((await vault.refundUnlockAt()) >= BigInt(deadline) + 1000n);
  });

  it("refund with no live reports drains remainder, then vault is terminal", async function () {
    const { vault, mock, program, researcher, stranger } = await deployMock();
    const vaddr = await vault.getAddress();
    await mock.setBalance(vaddr, 500n);
    assert.equal(await vault.refundUnlockAt(), 0n);
    assert.equal(await vault.canRefund(), true);
    await expectError(vault.connect(stranger).refund(), "NotProgram");
    const rc = await (await vault.connect(program).refund()).wait();
    assert.ok(eventNames(vault, rc).includes("VaultRefunded"));
    assert.equal(await mock.balances(vaddr), 0n);
    assert.equal(await mock.balances(program.address), 500n);
    assert.equal(await vault.refundReceipt(), hre.ethers.toBeHex(500, 32));
    assert.equal(await vault.refunded(), true);
    assert.equal(await vault.canRefund(), false);
    await expectError(vault.connect(program).refund(), "AlreadyRefunded");
    await expectError(vault.connect(program).pause(), "AlreadyRefunded");
    await expectError(vault.connect(program).fund(hre.ethers.ZeroHash, "0x"), "AlreadyRefunded");
    const now = await nowTs();
    const hash = hre.ethers.keccak256(hre.ethers.toUtf8Bytes("after-refund"));
    await expectError(vault.connect(researcher).submitReport(
      hash, hre.ethers.ZeroHash, "0x", hre.ethers.ZeroHash, "0x", now + 86400), "AlreadyRefunded");
  });

  it("refund locked while a submitted report is live, opens after its deadline", async function () {
    const { vault, mock, program, researcher } = await deployMock();
    const vaddr = await vault.getAddress();
    await mock.setBalance(vaddr, 700n);
    const now = await nowTs();
    const deadline = now + 86400;
    await craftReport(vault, 0, researcher.address, 1, deadline); // Submitted
    await craftCounts(vault, { latest: deadline, pending: 1, approved: 0 });
    assert.equal(await vault.refundUnlockAt(), BigInt(deadline)); // no claim window: none approved
    assert.equal(await vault.canRefund(), false);
    await expectError(vault.connect(program).refund(), "RefundLocked");
    await increaseTime(86401);
    assert.equal(await vault.canRefund(), true);
    await vault.connect(program).refund();
    assert.equal(await mock.balances(program.address), 700n);
    assert.equal(await mock.balances(vaddr), 0n);
  });

  it("approved-unclaimed locks refund through claim window; claim outlives deadline", async function () {
    const { vault, mock, program, researcher } = await deployMock();
    const vaddr = await vault.getAddress();
    await mock.setBalance(vaddr, 900n);
    const now = await nowTs();
    const deadline = now + 100;
    await craftReport(vault, 0, researcher.address, 2, deadline); // Approved
    await craftCounts(vault, { latest: deadline, pending: 1, approved: 1 });
    const unlock = BigInt(deadline) + 30n * 86400n;
    assert.equal(await vault.refundUnlockAt(), unlock);
    await increaseTime(86400); // past deadline, inside claim window
    // Hunter can still claim (past expiry gate; FHE absent locally).
    await expectPastGate(vault.connect(researcher).claim(0), ["Expired", "BadStatus"]);
    // Program still cannot refund the reserved remainder.
    assert.equal(await vault.canRefund(), false);
    await expectError(vault.connect(program).refund(), "RefundLocked");
    await increaseTime(30 * 86400); // past claim window
    assert.equal(await vault.canRefund(), true);
    await vault.connect(program).refund();
    assert.equal(await mock.balances(program.address), 900n);
    // Entitlement is expired now; claim cannot resurrect it after refund.
    await expectError(vault.connect(researcher).claim(0), "Expired");
  });

  it("refund while paused reverts; unpause first", async function () {
    const { vault, mock, program } = await deployMock();
    await mock.setBalance(await vault.getAddress(), 100n);
    await vault.connect(program).pause();
    assert.equal(await vault.canRefund(), false);
    await expectError(vault.connect(program).refund(), "VaultIsPaused");
    await vault.connect(program).unpause();
    await vault.connect(program).refund();
    assert.equal(await mock.balances(program.address), 100n);
  });
});
