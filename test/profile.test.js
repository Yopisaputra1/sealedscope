// Role-profile helper tests. Run: node test/profile.test.js
const assert = require("assert");
const P = require("../frontend/profile.js");

let pass = 0;
const t = (name, fn) => { fn(); pass++; console.log("PASS", name); };

t("wallet validation + shortening", () => {
  assert.strictEqual(P.isWallet("0x" + "a".repeat(40)), true);
  assert.strictEqual(P.isWallet("0x123"), false);
  assert.strictEqual(P.isWallet(""), false);
  assert.strictEqual(P.shortWallet("0x1234567890abcdef1234567890abcdef12345678"), "0x1234…5678");
  assert.strictEqual(P.shortWallet("nope"), "Not set");
});
t("tier labels", () => {
  assert.strictEqual(P.tierLabel(2), "Medium (tier 2)");
  assert.strictEqual(P.tierLabel(null), "—");
  assert.strictEqual(P.tierLabel(9), "—");
});
t("reputation points = 10/valid + 5/tier, never money", () => {
  assert.strictEqual(P.reputationPoints([]), 0);
  assert.strictEqual(P.reputationPoints([2]), 20);       // proof report: tier 2
  assert.strictEqual(P.reputationPoints([1, 4]), 15 + 30);
  assert.strictEqual(P.reputationPoints([null]), 10);
});
t("accepted ratio", () => {
  assert.strictEqual(P.acceptedRatio(0, 0), null);
  assert.strictEqual(P.acceptedRatio(3, 1), 0.75);
  assert.strictEqual(P.formatRatio(0.75), "75% accepted");
  assert.strictEqual(P.formatRatio(null), "No decided reports yet");
});
t("dispute: once, only after a decision", () => {
  assert.strictEqual(P.disputeEligible("rejected", false), true);
  assert.strictEqual(P.disputeEligible("approved", false), true);
  assert.strictEqual(P.disputeEligible("submitted", false), false);
  assert.strictEqual(P.disputeEligible("claimed", false), false);
  assert.strictEqual(P.disputeEligible("rejected", true), false);
});
t("profile validation", () => {
  assert.strictEqual(P.validateProfile("ghost", "", ""), null);
  assert.ok(P.validateProfile("", "", ""));
  assert.ok(P.validateProfile("x".repeat(61), "", ""));
  assert.ok(P.validateProfile("ghost", "0x123", ""));
  assert.strictEqual(P.validateProfile("ghost", "0x" + "b".repeat(40), "hi"), null);
  assert.ok(P.validateProfile("ghost", "", "x".repeat(281)));
});
console.log(pass + "/" + pass + " PASS");
