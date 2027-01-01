// SealedScope CAS guard + claim idempotency contract tests
// (node test/cas-idempotency.test.js)
// QA findings fixed here: stale triage overwrote decisions, reopen
// claimed/retesting contradicted the lifecycle guard, and a claim
// retry after timeout stranded web status at "approved" forever.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const mig = read("supabase/migration-triage-lifecycle.sql");
const schema = read("supabase/schema.sql");
const app = read("frontend/supabase-app.js");
const vaultJs = read("frontend/vault.js");
const sol = read("contracts/SealedScopeVault.sol");

for (const [name, sql] of [["migration", mig], ["schema", schema]]) {
  // Idempotent claim sync: CAS update + already-claimed no-op return.
  ok(/mark_report_claimed[\s\S]*?status::text in \('approved','retesting','resolved'\)[\s\S]*?if found then return; end if;[\s\S]*?status::text = 'claimed'\) then\s+return; -- already claimed/.test(sql),
     `${name}: mark_report_claimed idempotent`);
  // CAS precondition under row lock.
  ok(/p_expected_status text default null/.test(sql) &&
     /select \* into r from public\.reports where id = p_report_id for update;[\s\S]*?p_expected_status is not null[\s\S]*?stale report/.test(sql),
     `${name}: triage_report CAS expected-status`);
  ok(/drop function if exists public\.triage_report\(uuid, text, text, uuid, text\);/.test(sql),
     `${name}: old triage_report signature dropped (no overload ambiguity)`);
  // Reopen only approved/resolved; claimed/retesting protected.
  ok(/only approved\/resolved can reopen to triaging/.test(sql),
     `${name}: reopen alignment with guard`);
  // Assign open queue only.
  ok(/assignment is for the open queue only/.test(sql),
     `${name}: assign_report open-queue guard`);
  // Lifecycle guard itself unchanged: claimed only -> retesting.
  ok(/when 'claimed' then new\.status::text in \('retesting'\)/.test(sql),
     `${name}: guard claimed->retesting only`);
}

// On-chain exactly-once: status check, flip before transfer (CEI).
ok(/function claim\(uint256 id\)[\s\S]*?if \(r\.status != Status\.Approved\) revert BadStatus\(\);[\s\S]*?r\.status = Status\.Claimed;[\s\S]*?confidentialTransfer/.test(sol),
   "contract claim: Approved-only, CEI flip before transfer");

// UI retry is idempotent, never a second tx, sync still runs.
ok(/Number\(rep\[7\]\) === 3\) return \{ tx: null, alreadyClaimed: true \}/.test(vaultJs),
   "claimOnchain already-claimed returns success");
ok(/if \(r\.tx\) await audit\(/.test(app), "no duplicate audit row on claim retry");
ok(/press Claim again to retry the sync; no second payout/.test(app),
   "claim sync failure message survives (not overwritten)");
ok(!/sync\.error\) ocSay\([^\n]*\);\n\s+ocSay\("Claimed/.test(app),
   "sync error not overwritten by success message");

// Approve/reject web sync is atomic RPC + CAS, divergence surfaced;
// pre-migration fallback remains CAS on open states.
ok(app.includes('sb.rpc("sync_report_decision"') &&
   app.includes("p_expected_status: expected") &&
   (app.match(/\.in\("status", \["submitted", "triaging", "needs_info"\]\)/g) || []).length === 1,
   "approve+reject sync RPC CAS with fallback on open states");
ok(/web status did not move/.test(app) && /vault is the truth/.test(app),
   "sync race/divergence surfaced to Triager");

// Triage UI sends the status it saw; pre-migration fallback is CAS too.
ok(/p_expected_status: activeReportRow\?\.status \|\| null/.test(app),
   "triage UI sends expected status");
ok(/\.eq\("status", activeReportRow\?\.status \|\| ""\)\.select\("id"\)/.test(app),
   "fallback direct update CAS");

// Simulated CAS/idempotency semantics (mirror of the SQL contract):
function markClaimed(row, uid) {
  if (row.researcher_id === uid && ["approved", "retesting", "resolved"].includes(row.status)) {
    row.status = "claimed"; return "moved";
  }
  if (row.researcher_id === uid && row.status === "claimed") return "noop";
  throw new Error("denied");
}
const row = { researcher_id: "h1", status: "approved" };
ok(markClaimed(row, "h1") === "moved" && row.status === "claimed", "first claim sync moves");
ok(markClaimed(row, "h1") === "noop" && row.status === "claimed", "claim retry no-op success");
assert.throws(() => markClaimed(row, "h2")); n++;
assert.throws(() => markClaimed({ researcher_id: "h1", status: "submitted" }, "h1")); n++;

console.log(`cas-idempotency.test.js: ${n}/${n} PASS`);
