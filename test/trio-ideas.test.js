// Trio ideas batch: pure helpers + mounts + privacy negatives.
const assert = require("assert");
const fs = require("fs");
const T = require("../frontend/trio-ideas.js");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const DAY = 864e5, now = Date.parse("2027-01-01T12:00:00Z");

// Envelope journey states from status only.
let j = T.envelopeJourney(null);
ok(j.length === 5 && j[0].state === "current" && j[4].state === "locked", "journey start");
j = T.envelopeJourney("claimed");
ok(j[3].state === "done" && j[4].state === "current", "journey claimed");
j = T.envelopeJourney("duplicate");
ok(j[2].state === "closed" && j[3].state === "locked", "journey duplicate closed");

// Role lens + privacy meter: triager/owner/public never see ask.
for (const role of ["program", "admin", "auditor", "public"]) {
  const lens = T.roleLens(role);
  const ask = lens.fields.find(f => /ask/i.test(f.name));
  ok(ask && ask.visibility === "sealed", role + " ask sealed in lens");
  ok(lens.privacy.pct > 0 && lens.privacy.sealed <= lens.privacy.total, role + " meter");
}
ok(T.roleLens("researcher").fields.some(f => f.visibility === "own"), "hunter own fields");
ok(T.roleLens("bogus").role === "public", "unknown lens falls back public");

// Bounty health: public facts only, missing listed, no report counts.
const full = { status: "active", submissions_open: true, scope: "Vault.withdraw()",
  out_of_scope: "DoS", safe_harbor: "authorized", tier_caps: T.CAPS,
  sla_days: 7, vault_address: "0x" + "a".repeat(40),
  auditor_address: "0x" + "b".repeat(40),
  created_at: new Date(now - 30 * DAY).toISOString(),
  updated_at: new Date(now - DAY).toISOString(), reports: 999 };
const h = T.bountyHealth(full, now);
ok(h.band === "Healthy" && h.done === h.total, "health full");
ok(!JSON.stringify(h).includes("999"), "health leaks no report count");
const bare = T.bountyHealth({}, now);
ok(bare.band === "Setup needed" && bare.missing.length >= 7, "health bare missing");
ok(T.freshnessPulse({ updated_at: new Date(now - 200 * DAY).toISOString() }, now).state === "stale", "freshness stale");
ok(T.freshnessPulse({}, now).state === "unknown", "freshness unknown");
ok(T.safeBadge(full).safeHarbor && !T.safeBadge({}).safeHarbor, "safe badge");

// Scope map typing + in/out split.
const map = T.scopeMap({ scope: "https://app.example.com/login\nVault.withdraw()\ncontracts/Vault.sol",
  out_of_scope: "Denial of service" });
ok(map.inScope.length === 3 && map.inScope[0].type === "URL" &&
   map.inScope[1].type === "Function" && map.inScope[2].type === "File / path", "scope types");
ok(map.outScope.length === 1 && map.outScope[0].kind === "out", "scope out");

// Duplicate radar: own history, flag only, stable fingerprint.
const own = [{ title: "Vault withdraw reentrancy drains funds", asset: "Vault.withdraw()", status: "submitted" }];
const radar = T.duplicateRadar(
  { title: "Vault withdraw reentrancy drains", asset: "Vault.withdraw()", rootCause: "reentrancy" }, own);
ok(radar.matches.length === 1 && radar.matches[0].score >= 30, "radar match");
ok(/^ss-fp-[0-9a-f]{16}$/.test(radar.fingerprint), "fingerprint shape");
ok(T.fingerprint({ title: "a b c" }) === T.fingerprint({ title: "a b c" }), "fingerprint stable");
ok(T.duplicateRadar({ title: "Oracle stale price", asset: "Router.swap()" }, own)
  .matches.length === 0, "radar no false match");

// Payout simulator: hunter own ask pays min(ask,cap); others sealed.
const simH = T.payoutSimulator("researcher", 400);
ok(!simH.sealed && simH.rows[1].payout === 400 && simH.rows[0].payout === 100, "sim hunter min");
for (const role of ["admin", "program", "auditor", "public"]) {
  const sim = T.payoutSimulator(role, 400);
  ok(sim.sealed && sim.ask === null &&
     sim.rows.every(r => r.payout === null && r.payoutPct === null),
     role + " simulator sealed, no ask-derived size");
}

// Submission coach: leakage detection, ask never an input field.
const coach = T.submissionCoach({ title: "Vault withdraw reentrancy",
  asset: "Vault.withdraw()", rootCause: "balance updates after the external call",
  impact: "attacker drains the whole vault balance",
  steps: "1 deploy dummy 2 call withdraw 3 reenter 4 observe drained balance" });
ok(coach.done === coach.total && !coach.leak, "coach ready");
const leaky = T.submissionCoach({ title: "Bug, asking 400 cUSDCMock", steps: "x" });
ok(leaky.leak && /sealed field/.test(leaky.tip), "coach catches amount leak");

// SLA clock + blind queue cards strip ask/severity/tier.
global.SealedScopeDashboard = require("../frontend/dashboard.js");
const cards = T.blindQueueCards([
  { id: 1, title: "later", status: "triaging", ask: 400, severity: 2, tier: 2,
    created_at: "2026-12-31T00:00:00Z", projects: { sla_days: 7, name: "A" } },
  { id: 2, title: "overdue", status: "submitted", ask: 9000,
    created_at: "2026-12-20T00:00:00Z", projects: { sla_days: 7, name: "A" } },
  { id: 3, title: "done", status: "claimed",
    created_at: "2026-12-20T00:00:00Z", projects: { sla_days: 7, name: "A" } }], now);
ok(cards.length === 2 && cards[0].id === 2, "blind cards open only, overdue first");
ok(cards.every(c => !("ask" in c) && !("severity" in c) && !("tier" in c)), "blind cards stripped");
ok(/Overdue/.test(cards[0].clock.text), "sla clock overdue");
ok(/paused/.test(T.slaClock(now - DAY, now, "needs_info").text), "sla paused needs_info");

// Dispute timeline states + honest freeze note.
const dt = T.disputeTimeline({ status: "approved", dispute_status: "open" });
ok(dt.filed && !dt.resolved && dt.stages[2].state === "current", "dispute frozen current");
ok(/web-state/.test(dt.note), "dispute freeze honest");
ok(T.disputeTimeline({ status: "claimed", dispute_status: "overturned" })
  .stages[4].state === "done", "dispute claimed done");

// Cap/fund gauge: funded unknown never invented.
const g = T.capFundGauge(full);
ok(g.topCap === 10000 && g.funded === null && g.fundedPct === null, "gauge funded unknown");
ok(/not read/.test(g.note), "gauge honest note");
ok(T.capFundGauge({ ...full, funded_amount: 5000 }).fundedPct === 50, "gauge funded pct");

// Commitment: canonical excludes ask/severity; sha256 async works.
const canon = T.canonicalDraft({ title: "T", asset: "A", category: "C",
  rootCause: "R", ask: 400, severity: 2 });
ok(!canon.includes("400") && !/severity/i.test(canon), "commitment excludes sealed fields");
ok(/^ss-commit-/.test(T.commitmentPreview({ title: "T" }, now).hash), "commitment preview");

// Receipt passport: payload carries no amount; seal deterministic.
const pass = T.receiptPassport({ vault: "0x" + "a".repeat(40), reportId: 3,
  tx: "0x" + "c".repeat(64) });
ok(pass.valid && pass.payload.startsWith("sealedscope://receipt?"), "passport payload");
ok(!/amount|ask|tier|severity/i.test(pass.payload), "passport payload clean");
ok(pass.cells.length === 441, "passport seal grid");
ok(JSON.stringify(T.receiptPassport({ vault: "0x" + "a".repeat(40), reportId: 3 })
  .cells) === JSON.stringify(T.receiptPassport({ vault: "0x" + "a".repeat(40), reportId: 3 }).cells),
  "passport seal deterministic");
ok(!T.receiptPassport({ vault: "nope" }).valid, "passport invalid vault");

// Audit pack sanitized: no ask/severity/tier/amount/email/body.
const pack = T.buildAuditPack({ role: "admin", email: "x@example.com" },
  [{ id: 1, title: "Bug", status: "triaging", ask: 400, severity: 2, tier: 2,
     amount: 400, body: "secret steps", created_at: "2027-01-01T00:00:00Z",
     projects: { name: "A" } }],
  [full], now);
const packJson = JSON.stringify(pack);
ok(pack.kind === "sealedscope-audit-pack" && pack.reports.length === 1, "pack shape");
for (const bad of ["\"ask\"", "\"severity\"", "\"tier\"", "\"amount\"",
                   "x@example.com", "secret steps"])
  ok(!packJson.includes(bad), "pack excludes " + bad);
ok(pack.proof.length === 4 && /not audited/.test(pack.network), "pack proof + honest network");

// Trust timeline visual: public nodes, no amounts/counts.
const tv = T.trustVisual(full, now);
ok(tv.nodes.length === 5 && tv.nodes.every(nd => nd.state === "done"), "trust visual done");
ok(!JSON.stringify(tv).includes("999"), "trust visual no report count");
ok(T.trustVisual({}, now).nodes[2].state === "pending", "trust visual pending vault");

// Workspace themes cover every role with distinct accents.
const accents = ["program", "admin", "researcher", "auditor"]
  .map(r => T.ROLE_THEMES[r].accent);
ok(new Set(accents).size === 4, "workspace colours distinct per role");

// Mounts + script wired in index; hooks in supabase-app; CSS present.
const html = fs.readFileSync("frontend/index.html", "utf8");
for (const id of ["tiJourney", "tiLens", "tiSimulator",
                  "tiExampleProject", "tiTrustExample", "tiCoach", "tiRadar",
                  "tiCommitment", "tiDashboard", "tiPassport"])
  ok(html.includes('id="' + id + '"'), "mount " + id);
ok(html.includes("trio-ideas.js"), "script tag");
const app = fs.readFileSync("frontend/supabase-app.js", "utf8");
ok(app.includes("SealedScopeTrio.renderDashboard"), "dashboard hook");
ok(app.includes("SealedScopeTrio.renderProjectBits"), "project detail hook");
const css = fs.readFileSync("frontend/styles.css", "utf8");
for (const cls of [".ti-journey-track", ".ti-trust-track", ".ti-blind-card",
                   ".ti-passport-seal", ".ti-scope-map", "data-workspace-role"])
  ok(css.includes(cls), "css " + cls);

(async () => {
  const c = await T.sha256Commitment({ title: "T", asset: "A" }, now);
  ok(/^sha256:[0-9a-f]{64}$/.test(c.hash), "sha256 commitment");
  console.log("trio-ideas: " + n + " PASS");
})().catch(e => { console.error(e); process.exit(1); });
