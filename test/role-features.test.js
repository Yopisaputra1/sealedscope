// Role features: pure helpers + visible mounts per role.
const assert = require("assert");
const fs = require("fs");
const R = require("../frontend/role-features.js");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const DAY = 864e5, now = Date.parse("2027-01-01T12:00:00Z");

// SLA clock
ok(R.slaClock(now + 2 * DAY + 3 * 36e5, now).text === "2d 3h left", "clock left");
ok(R.slaClock(now - DAY - 2 * 36e5, now).tone === "bad", "clock overdue tone");
ok(/Overdue 1d 2h/.test(R.slaClock(now - DAY - 2 * 36e5, now).text), "clock overdue text");
ok(/paused/.test(R.slaClock(now - DAY, now, "needs_info").text), "needs_info pauses clock");
ok(R.slaClock(null, now).tone === "dead", "no deadline");

// Duplicate early-warning: flag only, own history, no ask input.
const own = [{ title: "Vault withdraw reentrancy drains funds", asset: "Vault.withdraw()", status: "submitted" }];
const w = R.duplicateWarning({ title: "Vault withdraw reentrancy drains", asset: "Vault.withdraw()" }, own);
ok(w && w.score >= 50, "similar draft flagged");
ok(R.duplicateWarning({ title: "Oracle price stale on swap", asset: "Router.swap()" }, own) === null, "different bug not flagged");
ok(R.duplicateWarning({ title: "x", asset: "" }, own) === null, "short draft no flag");

// Passport points: flat, duplicate capped, no money.
const p = R.passport([{status:"approved"},{status:"claimed"},{status:"duplicate"},
  {status:"duplicate"},{status:"duplicate"},{status:"duplicate"},{status:"rejected"}]);
ok(p.valid === 2 && p.claimed === 1 && p.points === 26, "passport 20+6 capped");

// Owner tiles aggregates only.
global.SealedScopeDashboard = require("../frontend/dashboard.js");
const t = R.ownerTiles(
  [{status:"submitted",created_at:"2026-12-20T00:00:00Z",projects:{sla_days:7,name:"A"}},
   {status:"needs_info",created_at:"2026-12-31T00:00:00Z",projects:{sla_days:7,name:"A"}}],
  [{status:"active",submissions_open:true,visibility:"public",vault_address:"0xabc"},
   {status:"paused",submissions_open:false,visibility:"private"}], now);
ok(t.live === 1 && t.paused === 1 && t.privatePrograms === 1 && t.vaults === 1, "owner tiles programs");
ok(t.open === 2 && t.overdue === 1 && t.needsInfo === 1, "owner tiles reports");

// Triager rows sorted by deadline, decided excluded.
const rows = R.triageRows([
  {id:1,title:"later",status:"triaging",created_at:"2026-12-31T00:00:00Z",projects:{sla_days:7,name:"A"}},
  {id:2,title:"overdue",status:"submitted",created_at:"2026-12-20T00:00:00Z",projects:{sla_days:7,name:"A"}},
  {id:3,title:"done",status:"approved",created_at:"2026-12-20T00:00:00Z",projects:{sla_days:7,name:"A"}}], now);
ok(rows.length === 2 && rows[0].id === 2 && rows[0].clock.tone === "bad", "inbox overdue first");

// Auditor binding checks.
const vault = { caps:[0,100,500,2000,10000], program:"0x1111111111111111111111111111111111111111",
  triager:"0x2222222222222222222222222222222222222222", auditor:"0x3333333333333333333333333333333333333333" };
const checks = R.bindingChecks(vault, {status:"claimed",receiptHandle:"0xabc123"},
  vault.auditor, "0x" + "a".repeat(64));
ok(checks.length === 6 && checks.every(c => c.pass), "binding all pass");
const bad = R.bindingChecks({...vault, auditor: vault.program}, null, "0x9999999999999999999999999999999999999999", "nope");
ok(bad.some(c => !c.pass), "binding catches same-wallet + wrong auditor + bad tx");

// Visible mounts per role + no amount rendering in module.
const html = fs.readFileSync("frontend/index.html", "utf8");
["sbCommandCenter","sbTriageInbox","sbHunterTools","sbPassportOptIn",
 "sbDuplicateWarning","audVerifyBinding","sbPublicSeed","role-features.js"]
  .forEach(id => ok(html.includes(id), "mount " + id));
const src = fs.readFileSync("frontend/role-features.js", "utf8");
ok(!/askAmount|claimAmount|\.ask\b/.test(src), "no ask/amount fields rendered");
ok(fs.readFileSync("frontend/supabase-app.js","utf8").includes("SealedScopeRoleFeatures.render"), "hooked into dashboard render");
console.log("role-features.test.js:", n, "PASS");
