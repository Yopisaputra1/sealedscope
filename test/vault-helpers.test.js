// Unit tests for frontend/vault.js pure helpers + error states.
// Run: node test/vault-helpers.test.js
const assert = require("node:assert/strict");
global.window = globalThis;
const V = require("../frontend/vault.js");

let n = 0;
const ok = (cond, label) => { assert.ok(cond, label); n++; console.log("PASS", label); };
const throws = (fn, label) => { assert.throws(fn); n++; console.log("PASS", label); };

ok(V.isAddress("0x" + "a".repeat(40)), "valid address");
ok(!V.isAddress("0x123"), "short address rejected");
ok(!V.isAddress(""), "empty address rejected");
assert.deepEqual(V.capsToBaseUnits([0, 100, 500, 2000, 10000]),
  [0n, 100000000n, 500000000n, 2000000000n, 10000000000n]); n++; console.log("PASS caps scaled 6 decimals");
throws(() => V.capsToBaseUnits([0, 100]), "caps need 5 values");
throws(() => V.capsToBaseUnits([0, -1, 2, 3, 4]), "negative cap rejected");
throws(() => V.capsToBaseUnits([5, 100, 500, 2000, 10000]), "tier0 cap nonzero rejected");
throws(() => V.capsToBaseUnits([0, 500, 100, 2000, 10000]), "decreasing caps rejected");
ok(V.capsToBaseUnits([0, 10, 10, 10, 10]).length === 5, "flat caps allowed");
// Distinct-role validation mirrors constructor.
const P = "0x" + "1".repeat(40), T = "0x" + "2".repeat(40), A = "0x" + "3".repeat(40);
ok(V.validateVaultRoles(P, T, A).auditor === A, "distinct roles ok");
ok(V.validateVaultRoles(P, T, "").auditor === "0x" + "0".repeat(40), "empty auditor -> zero");
throws(() => V.validateVaultRoles(P, P, A), "program==triager rejected");
throws(() => V.validateVaultRoles(P, T, P), "auditor==program rejected");
throws(() => V.validateVaultRoles(P, T, T), "auditor==triager rejected");
throws(() => V.validateVaultRoles(null, T, "0x123"), "invalid auditor rejected, not silently zero");
throws(() => V.validateVaultRoles(null, "0x" + "0".repeat(40), A), "zero triager rejected");
ok(V.amountToBaseUnits(400) === 400000000n, "ask 400 -> base units");
throws(() => V.amountToBaseUnits(0), "zero amount rejected");
throws(() => V.amountToBaseUnits("abc"), "non-number amount rejected");

const vault = "0x" + "b".repeat(40), tx = "0x" + "c".repeat(64);
const ref = V.makeSealedRef(vault, 3, tx);
assert.deepEqual(V.parseSealedRef(ref), { vault, reportId: 3, tx }); n++; console.log("PASS sealed ref roundtrip");
ok(V.parseSealedRef("garbage") === null, "bad sealed ref -> null");
ok(V.parseSealedRef(null) === null, "null sealed ref -> null");

// Error states are clear and role-specific (every step, every POV).
ok(/Rejected in wallet/.test(V.friendlyError({ code: 4001 })), "wallet rejection message");
ok(/tBNB/.test(V.friendlyError(new Error("insufficient funds for gas"))), "gas message");
ok(/Project Owner wallet/.test(V.friendlyError(new Error("execution reverted: NotProgram"))), "NotProgram message");
ok(/Triager wallet/.test(V.friendlyError(new Error("NotTriager"))), "NotTriager message");
ok(/did not submit/.test(V.friendlyError(new Error("NotResearcher"))), "NotResearcher message");
ok(/already approved/.test(V.friendlyError(new Error("BadStatus"))), "BadStatus message");
ok(/replay guard/.test(V.friendlyError(new Error("ReportHashReplay"))), "replay message");
ok(V.STATUS.join() === "None,Submitted,Approved,Claimed,Rejected", "status names match contract enum");

// Auditor decrypt helpers.
ok(V.isZeroHandle("0x" + "0".repeat(64)), "zero handle detected");
ok(!V.isZeroHandle("0x" + "0".repeat(63) + "1"), "non-zero handle detected");
ok(V.formatBaseUnits(400000000n) === "400", "receipt 400 formatted");
ok(V.formatBaseUnits(0n) === "0", "zero formatted");
ok(V.formatBaseUnits(1500000n) === "1.5", "fraction formatted without float");
ok(V.formatBaseUnits(1n) === "0.000001", "one base unit formatted");
ok(typeof V.decryptReceipt === "function", "decryptReceipt exported");

// Pause/refund helpers mirror the contract gates.
ok(/paused/.test(V.friendlyError(new Error("VaultIsPaused"))), "VaultIsPaused message");
ok(/already paused/.test(V.friendlyError(new Error("AlreadyPaused"))), "AlreadyPaused message");
ok(/not paused/.test(V.friendlyError(new Error("NotPaused"))), "NotPaused message");
ok(/Refund is still locked/.test(V.friendlyError(new Error("RefundLocked"))), "RefundLocked message");
ok(/already refunded/.test(V.friendlyError(new Error("AlreadyRefunded"))), "AlreadyRefunded message");
ok(V.CLAIM_WINDOW_DAYS === 30, "claim window 30 days matches contract");
ok(V.refundState({ pendingReportCount: 0 }).canRefund === true, "refund open: no live reports");
ok(V.refundState({ pendingReportCount: 0, paused: true }).canRefund === false, "refund blocked while paused");
ok(V.refundState({ pendingReportCount: 0, refunded: true }).canRefund === false, "refund blocked after refund");
ok(V.refundState({ pendingReportCount: 2, approvedUnclaimedCount: 0, refundUnlockAt: 2000, now: 1000 }).canRefund === false,
  "refund locked: submitted report within deadline");
ok(/live report/.test(V.refundState({ pendingReportCount: 2, refundUnlockAt: 2000, now: 1000 }).reason),
  "locked reason names live reports");
ok(/still claimable/.test(V.refundState({ pendingReportCount: 1, approvedUnclaimedCount: 1, refundUnlockAt: 2000, now: 1000 }).reason),
  "locked reason names approved-unclaimed claim window");
ok(V.refundState({ pendingReportCount: 1, approvedUnclaimedCount: 1, refundUnlockAt: 2000, now: 2001 }).canRefund === true,
  "refund open after claim window expires");
ok(V.refundState({ pendingReportCount: 1, refundUnlockAt: 2000, now: 2000 }).canRefund === false,
  "refund still locked exactly at unlock time (claim wins the boundary)");
ok(typeof V.pauseVault === "function" && typeof V.unpauseVault === "function" &&
  typeof V.refundVault === "function", "pause/unpause/refund actions exported");

console.log(`\n${n}/${n} PASS`);
