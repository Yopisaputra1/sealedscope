"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const T = require("../frontend/triage-intel.js");
let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; console.log("PASS", msg); };

const original = {
  id: "a", project_id: "p1", status: "triaging",
  title: "Vault withdraw drains pool",
  asset: "Vault.withdraw(uint256)", category: "Reentrancy", cwe_id: "CWE-841",
  root_cause: "withdraw sends funds before updating balance invariant, callback reenters withdraw",
  impact: "attacker drains vault balance repeatedly",
  summary: "external call before balance update",
  steps: "1 deposit 2 withdraw with callback 3 repeat",
  created_at: "2027-01-01T00:00:00Z",
};
// Same bug, title + description paraphrased, root cause reworded.
const renamed = {
  id: "b", project_id: "p1", status: "submitted",
  title: "Completely different heading about liquidity",
  asset: "https://www.vault.withdraw/", category: "Reentrancy",
  root_cause: "callback reenters withdraw because balance invariant updates after funds sent",
  impact: "vault balance can be drained by attacker",
  summary: "funds sent before accounting update",
  steps: "deposit then withdrawal callback loop",
  created_at: "2027-01-01T01:00:00Z",
};
const unrelated = {
  id: "c", project_id: "p1", status: "submitted",
  title: "Login page reflected script",
  asset: "https://app.example.com/login", category: "Injection",
  root_cause: "query parameter reflected without encoding",
  impact: "session cookie theft in browser",
  summary: "reflected xss", steps: "open crafted login link",
  created_at: "2027-01-01T00:30:00Z",
};

ok(T.normalizeAsset("https://www.Vault.withdraw(uint256)/") === "vault.withdraw",
  "asset normalisation strips scheme/www/signature");
const sim = T.similarity(renamed, original);
ok(sim.score >= 45, `renamed duplicate still scores possible/likely (${sim.score})`);
ok(sim.reasons.some(r => /asset|category|root-cause/.test(r)), "similarity explains itself");
ok(T.similarity(unrelated, original).score < 45, "unrelated report stays below duplicate threshold");
ok(T.similarity({ ...original, title: "x" }, { ...original, title: "y" }).score >= 70,
  "title change alone cannot hide a duplicate");
const dups = T.possibleDuplicates(renamed, [original, unrelated, renamed]);
ok(dups.length === 1 && dups[0].report.id === "a", "possibleDuplicates: earlier same-project only");
ok(T.possibleDuplicates(original, [renamed]).length === 0, "later report is never the original");
ok(T.possibleDuplicates(renamed, [{ ...original, project_id: "p2" }]).length === 0,
  "other project never matches");
const resolvedDup = T.possibleDuplicates(renamed, [{ ...original, status: "resolved" }]);
ok(resolvedDup[0].resolvedOriginal === true, "resolved original flagged as bypass check, not auto-duplicate");

const now = Date.parse("2027-01-01T12:00:00Z");
const mk = (h, status = "submitted", project_id = "p1") =>
  ({ researcher_id: "me", project_id, status, created_at: new Date(now - h * 36e5).toISOString() });
ok(T.submitQuota([mk(0.1), mk(0.2)], "p1", now, "me").blocked === "", "quota: under limits passes");
ok(T.submitQuota([mk(0.1), mk(0.2), mk(0.3)], "p1", now, "me").blocked === "hour",
  "quota: 3/project/hour blocks the 4th");
ok(T.submitQuota([mk(0.1), mk(0.2), mk(0.3, "submitted", "p2")], "p1", now, "me").blocked === "",
  "quota: hourly limit is per project");
ok(T.submitQuota(Array.from({ length: 10 }, (_, i) => mk(2 + i, "rejected")), "p1", now, "me").blocked === "day",
  "quota: 10/day blocks");
ok(T.submitQuota(Array.from({ length: 20 }, (_, i) => mk(30 + i)), "p1", now, "me").blocked === "open",
  "quota: 20 open blocks");
ok(T.submitQuota([mk(0.1)], "p1", now, "someone-else").hour === 0, "quota: other hunter rows ignored");

ok(T.leakageWarnings({ summary: "I am asking $400 for this" }).length >= 1,
  "leakage: ask amount in readable text warned");
ok(T.leakageWarnings({ steps: "key 0x" + "a".repeat(64) }).length >= 1,
  "leakage: private-key-shaped text warned");
ok(T.leakageWarnings({ summary: "balance invariant breaks on withdraw" }).length === 0,
  "leakage: clean text passes");

const q = T.qualityChecklist({ asset: "Vault.withdraw", category: "Reentrancy",
  rootCause: "balance updates after external call", impact: "attacker drains the vault",
  steps: "1. deposit 2. withdraw with callback 3. repeat until empty",
  summary: "withdraw can be reentered before accounting updates" });
ok(q.ready && q.done === 6, "quality checklist: complete report ready");
ok(!T.qualityChecklist({ title: "bug" }).ready, "quality checklist: thin report not ready");

ok(T.nextAction({ status: "needs_info" }, "researcher") === "Reply needed", "next action hunter needs-info");
ok(T.nextAction({ status: "approved" }, "researcher") === "Claim available", "next action hunter claim");
ok(/cannot approve/.test(T.nextAction({ status: "triaging" }, "program")),
  "next action owner states separation of duties");

const csv = T.reportsCsv([{ id: "1", title: "=cmd", status: "submitted",
  projects: { name: "P" }, created_at: "2027-01-01" }]);
ok(csv.includes("\"'=cmd\"") && !/ask|amount/i.test(csv.split("\n")[0]),
  "CSV export: formula-injection guarded, no amount columns");

// Wiring: module loaded before supabase-app, UI surfaces exist.
const html = fs.readFileSync(path.join(__dirname, "../frontend/index.html"), "utf8");
ok(html.indexOf("triage-intel.js") !== -1 &&
   html.indexOf("triage-intel.js") < html.indexOf("supabase-app.js"),
  "index loads triage-intel before supabase-app");
for (const id of ["sbRootCause", "sbCwe", "sbSubmitPreview", "sbSubmitQuota",
                  "sbPossibleDuplicates", "sbExportReports", "sbReportsMore"])
  ok(html.includes(`id="${id}"`), `UI surface ${id} exists`);
const app = fs.readFileSync(path.join(__dirname, "../frontend/supabase-app.js"), "utf8");
ok(app.includes("possibleDuplicates") && app.includes("submitQuota") &&
   app.includes("leakageWarnings"), "supabase-app wires intel helpers");
const mig = fs.readFileSync(path.join(__dirname,
  "../supabase/migration-duplicate-intel.sql"), "utf8");
ok(/per project per hour|3 reports/.test(mig) && /root_cause/.test(mig) &&
   /security definer/.test(mig), "migration carries server-side limit + root cause");
ok((mig.match(/grant[^;]*\bto anon\b[^;]*;/gi) || [])
     .every(g => /hunter_leaderboard/.test(g)),
   "migration grants anon only the public leaderboard RPC");


// QC hardening in the same migration + schema.
const schema = fs.readFileSync(path.join(__dirname, "../supabase/schema.sql"), "utf8");
for (const [name, sql] of [["migration", mig], ["schema", schema]]) {
  ok(sql.includes("sync_report_decision") &&
     sql.includes("revoke update on public.reports from authenticated") &&
     sql.includes("revoke insert on public.report_decisions from authenticated"),
     `${name}: approve/reject sync RPC, direct update + forged audit revoked`);
  ok(sql.includes("new.duplicate_of := null") && sql.includes("new.assigned_to := null") &&
     sql.includes("guard_dispute_insert") && sql.includes("guard_project_policy_lock"),
     `${name}: lifecycle/dispute/project presets cleared, caps lock after vault`);
  ok(sql.includes("original_valid and dup_rank <= 3") &&
     sql.includes("vault_events_tx_action_uidx") &&
     sql.includes("guard_message_insert"),
     `${name}: duplicate points anti-farming, vault-event dedupe, chat rate limit`);
  ok(sql.includes("'report_submitted','status_changed'") &&
     sql.includes("n_hour >= 6") && sql.includes("n_day >= 20"),
     `${name}: email alerts for submit/status with global recipient caps`);
}
ok(app.includes('"verify-vault-transition"') &&
   !app.includes('sb.rpc("sync_report_decision"'),
   "frontend syncs approve/reject via server tx verifier only");
const edge = fs.readFileSync(path.join(__dirname,
  "../supabase/functions/chat-email-notifications/index.ts"), "utf8");
ok(edge.includes("report_submitted") && edge.includes("status_changed") &&
   !edge.includes("row.body") && edge.includes("NO report title and NO"),
   "edge email covers submit/status without sensitive content");

console.log(`triage-intel.test.js: ${n}/${n} PASS`);
