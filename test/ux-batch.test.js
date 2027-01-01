// UX batch: tabs, onboarding, sealed visual, matrix, meter, trust.
const fs = require("fs");
const path = require("path");
const UX = require("../frontend/ux-batch.js");
const TI = require("../frontend/triage-intel.js");
let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) { pass++; console.log("PASS " + label); }
  else { fail++; console.log("FAIL " + label); }
}
const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const html = read("frontend/index.html");
const app = read("frontend/supabase-app.js");
const sim = read("frontend/app.js");
const pages = read("frontend/pages.js");

// onboarding per role
for (const role of ["program", "admin", "researcher", "auditor"]) {
  const o = UX.ONBOARDING[role];
  ok(o && o.steps.length >= 2 && o.steps.every(s => s.title && s.body && s.href),
    "onboarding steps: " + role);
}
ok(html.includes('id="onboarding-wizard"'), "wizard mount in html");
ok(pages.includes('"onboarding-section"'), "wizard page-gated in pages.js");

// sealed visual: hunter own ask, others sealed with no ask-derived data
const hunter = UX.sealedAskVisual("researcher", 400, [0, 100, 500, 2000, 10000]);
ok(!hunter.sealed && hunter.rows[2].payout === 400 && hunter.rows[1].payout === 100,
  "hunter visual payout=min(ask,cap)");
for (const role of ["program", "triager", "auditor", "public"]) {
  const v = UX.sealedAskVisual(role, 400, [0, 100, 500, 2000, 10000]);
  ok(v.sealed && v.ask === null && v.rows.every(r => r.payout === null && r.payoutPct === null),
    "sealed visual no ask leak: " + role);
}
ok(sim.includes('role === "researcher" ? (askSnapshot'), "simulator passes ask only for hunter");

// quality meter: readable proof only
const empty = UX.qualityMeter(TI.qualityChecklist({}));
ok(empty.pct === 0 && empty.next, "meter empty has next step");
const full = UX.qualityMeter(TI.qualityChecklist({
  asset: "Vault.withdraw()", category: "Reentrancy",
  rootCause: "balance updates after the external call, reenterable",
  impact: "any depositor can drain other users funds repeatedly",
  steps: "1 deposit 2 withdraw with reentrant receiver 3 repeat until empty",
  summary: "withdraw sends funds before updating the internal balance ledger",
}));
ok(full.pct === 100 && full.band === "Ready" && !full.next, "meter full ready");
ok(html.includes('id="sbQualityMeter"') && app.includes("renderQualityMeter"),
  "meter wired into submit form");

// who-sees-what matrix: no amounts
ok(UX.WHO_SEES_WHAT.length === 5 && UX.MATRIX_HEAD.length === 6, "matrix shape");
ok(!JSON.stringify(UX.WHO_SEES_WHAT).match(/\b400\b/), "matrix carries no amounts");
ok(!app.includes("renderMatrix(matrixMount)"), "matrix not duplicated in detail Rules (QA)");

// trust timeline: public facts only
const tl = UX.trustTimeline({
  created_at: "2027-01-01T00:00:00Z", updated_at: "2027-01-02T00:00:00Z",
  tier_caps: [0, 100, 500, 2000, 10000],
  vault_address: "0xe95eb427c9c3106177d86ab22858d791617e2c06",
  auditor_address: null, status: "active", submissions_open: true,
  visibility: "public", sla_days: 7,
});
ok(tl.length === 6 && tl[2].state === "done" && tl[3].state === "unknown",
  "trust timeline states");
ok(!JSON.stringify(tl).match(/report count|ask/i), "trust timeline no counts/ask");
const tl2 = UX.trustTimeline({ status: "paused", submissions_open: false, visibility: "private" });
ok(tl2.some(e => e.label === "Submissions not open"), "trust timeline paused/private");

// project detail tabs
for (const t of ["Scope", "Rewards", "Rules", "Chat", "Submit"])
  ok(app.includes('"' + t + '"'), "tab label " + t);
ok(app.includes('setAttribute("role","tablist")') && app.includes("ArrowRight"),
  "tabs aria + keyboard");
ok(app.includes("panels.submit.appendChild(form)"), "submit form inside Submit tab");
ok(app.includes("panels.chat.appendChild(chat)"), "chat inside Chat tab");
ok(app.includes('activateTab("submit")'), "CTA activates Submit tab");

// audit fixes: stale reputation copy gone
ok(!html.includes("highest tier reached"), "no highest-tier reputation claim");
ok(!html.includes("valid reports and tiers"), "no tier reputation claim");
ok(html.includes("flat points"), "flat points copy present");

// frontend == docs for touched files
for (const f of ["index.html", "styles.css", "app.js", "pages.js",
                 "supabase-app.js", "ux-batch.js"]) {
  ok(read("frontend/" + f) === read("docs/" + f), "frontend == docs " + f);
}
console.log("ux-batch: " + pass + " PASS, " + fail + " FAIL");
process.exit(fail ? 1 : 0);
