// Dispute E2E dummy (node test/dispute-e2e.test.js)
// Local mock only: scripts/dispute-e2e.js models the SQL dispute
// rules in memory. No live credentials, network or database.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const E = require("../scripts/dispute-e2e.js");
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; console.log("PASS", m); };
const throws = (fn, re, m) => { assert.throws(fn, re); n++; console.log("PASS", m); };

// The script itself must stay credential/network free.
const src = fs.readFileSync(
  path.join(__dirname, "..", "scripts/dispute-e2e.js"), "utf8");
ok(!/createClient|fetch\(|https?:\/\/|process\.env|require\(["'](?!node:)/.test(src),
   "dispute-e2e has no live creds/network hooks");

// Full scenario runs clean.
const lines = [];
const world = E.runScenario(t => lines.push(t));
ok(lines.some(l => /all steps passed/.test(l)), "scenario completes");
ok(world.reports.get("report-1").status === "claimed", "overturn path ends claimed");
ok(world.reports.get("report-2").status === "claimed", "uphold path ends claimed");
ok(world.decisions.length === 3, "decision log: reject, re-decide, approve");

// Rule checks, one by one.
const w = E.createWorld();
const r = E.addReport(w, {
  id: "r", researcherId: "h", projectId: "p", triagers: ["a", "b"],
});
throws(() => E.fileDispute(w, { reportId: "r", researcherId: "h",
  reason: "new evidence here" }), /only after/, "no dispute before a decision");
E.decide(w, r, "a", "approved", "valid and reproducible");
throws(() => E.fileDispute(w, { reportId: "r", researcherId: "other",
  reason: "new evidence here" }), /report's Hunter/, "only the report Hunter disputes");
throws(() => E.fileDispute(w, { reportId: "r", researcherId: "h",
  reason: "short" }), /10-2000/, "reason floor enforced");
const d = E.fileDispute(w, { reportId: "r", researcherId: "h",
  reason: "new evidence: impact is wider than assessed" });
ok(d.status === "open" && r.payoutFrozen === true,
   "filing freezes the payout");
throws(() => E.fileDispute(w, { reportId: "r", researcherId: "h",
  reason: "second appeal with more evidence" }), /one appeal/,
  "one appeal per report");
throws(() => E.claimPayout(w, "r", "h"), /frozen/,
  "claim blocked while dispute open");
throws(() => E.resolveDispute(w, { disputeId: d.id, actor: "a",
  outcome: "upheld", reason: "stands" }), /second reviewer/,
  "original decider cannot resolve");
throws(() => E.resolveDispute(w, { disputeId: d.id, actor: "outsider",
  outcome: "upheld", reason: "stands" }), /assigned/,
  "unassigned Triager cannot resolve");
throws(() => E.resolveDispute(w, { disputeId: d.id, actor: "b",
  outcome: "maybe", reason: "stands" }), /upheld or overturned/,
  "outcome is a closed set");
throws(() => E.resolveDispute(w, { disputeId: d.id, actor: "b",
  outcome: "upheld", reason: "x" }), /written resolution/,
  "resolution reason required");
E.resolveDispute(w, { disputeId: d.id, actor: "b", outcome: "overturned",
  reason: "evidence holds up" });
ok(r.payoutFrozen === true, "overturn keeps freeze until re-decision");
throws(() => E.resolveDispute(w, { disputeId: d.id, actor: "b",
  outcome: "upheld", reason: "again" }), /already resolved/,
  "dispute resolves once");
E.decide(w, r, "b", "rejected", "on re-review the asset is out of scope");
ok(r.payoutFrozen === false, "fresh decision lifts the freeze");
throws(() => E.claimPayout(w, "r", "h"), /nothing to claim/,
  "rejected after overturn cannot claim");

console.log(n + " dispute-e2e checks passed");
