// Immunefi logged-in reference, sealed-safe: My Submissions
// Submitted/Drafts, status/severity-label/mediation/payout filters,
// submit wizard project+target, Settings profile/wallets/payments,
// welcome guide all POVs. No paid credits, no fake KYC.
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
const read = f => fs.readFileSync(path.join(root, f), "utf8");
const D = require("../frontend/dashboard.js");
const P = require("../frontend/pages.js");
const M = require("../frontend/modern.js");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };

const reports = [
  { id: "r1", title: "Vault drain", status: "approved", project_id: "p1",
    asset: "Vault.withdraw()", projects: { name: "Alpha", sla_days: 7 } },
  { id: "r2", title: "Oracle stale", status: "claimed", project_id: "p1",
    asset: "Oracle.price()", projects: { name: "Alpha", sla_days: 7 } },
  { id: "r3", title: "Access bug", status: "triaging", project_id: "p2",
    asset: "Admin.set()", projects: { name: "Beta", sla_days: 3 } },
  { id: "r4", title: "Rounding", status: "rejected", project_id: "p2",
    asset: "Pool.swap()", projects: { name: "Beta", sla_days: 3 } }
];
const disputes = { r1: { status: "open" }, r4: { status: "upheld" } };
const labels = { r1: "4", r2: "3" };
ok(D.payoutState(reports[0]) === "ready" && D.payoutState(reports[1]) === "collected" &&
   D.payoutState(reports[2]) === "none", "payout state from claim lifecycle only");
ok(D.mediationState(reports[0], disputes) === "open" &&
   D.mediationState(reports[3], disputes) === "resolved" &&
   D.mediationState(reports[2], disputes) === "none", "mediation = dispute lane state");
ok(D.filterSubmissions(reports, { status: "approved" }, disputes, labels).length === 1, "status filter");
ok(D.filterSubmissions(reports, { severity: "4" }, disputes, labels)[0].id === "r1", "severity device-label filter");
ok(D.filterSubmissions(reports, { severity: "unlabelled" }, disputes, labels).length === 2, "unlabelled filter");
ok(D.filterSubmissions(reports, { severity: "4" }, disputes, {}).length === 0,
   "no label = no severity match (sealed severity never inferred)");
ok(D.filterSubmissions(reports, { mediation: "open" }, disputes, labels).length === 1, "mediation filter");
ok(D.filterSubmissions(reports, { payout: "collected" }, disputes, labels).length === 1, "payout filter");
ok(D.filterSubmissions(reports, { query: "oracle" }, disputes, labels).length === 1, "search filter");
const counts = D.submissionCounts(reports, disputes);
ok(counts.payoutReady === 1 && counts.payoutCollected === 1 &&
   counts.mediationOpen === 1 && counts.mediationResolved === 1, "submission counts");

// Drafts: readable only, ask/severity/files stripped, cap + dedupe.
const dirty = D.normalizeDraft({ id: "d1", projectId: "123e4567-e89b-12d3-a456-426614174000",
  title: "Bug", asset: "Vault.withdraw()", ask: 9999, severity: 4,
  files: ["proof.png"], updatedAt: 5 });
ok(dirty && !("ask" in dirty) && !("severity" in dirty) && !("files" in dirty),
   "draft strips ask/severity/files");
ok(D.normalizeDraft({ id: "x", title: "  " }) === null, "empty draft rejected");
let drafts = [];
for (let i = 0; i < 12; i++)
  drafts = D.upsertDraft(drafts, { id: "d" + i, title: "T" + i, updatedAt: i });
ok(drafts.length === D.DRAFT_LIMIT && drafts[0].id === "d11", "draft cap 10 newest first");
drafts = D.upsertDraft(drafts, { id: "d11", title: "Edited", updatedAt: 99 });
ok(drafts.filter(d => d.id === "d11").length === 1 && drafts[0].title === "Edited", "draft upsert dedupe");
ok(D.removeDraft(drafts, "d11").every(d => d.id !== "d11"), "draft delete");
ok(D.parseDrafts("not json").length === 0 && D.parseDrafts('[{"id":"a","title":"x"},{"id":"a","title":"y"}]').length === 1,
   "draft parse safe + dedupe");
ok(D.draftTitle({}) === "Untitled draft", "draft title fallback");

// Welcome guide every POV, real-state done flags.
for (const role of ["researcher", "program", "admin", "auditor"]) {
  const steps = D.welcomeSteps(role, {});
  ok(steps.length >= 3 && steps.every(s => s.label && s.hash.startsWith("#/")),
     "welcome steps " + role);
}
ok(D.welcomeSteps("researcher", { hasWallet: true })[0].done === true, "welcome wallet done from state");
ok(D.welcomeSteps("program", {})[0].done === false, "welcome not fake-done");
ok(JSON.stringify(D.welcomeSteps("researcher", {})).toLowerCase().indexOf("kyc") === -1,
   "welcome no KYC");

// Settings route + wizard.
ok(P.PAGES.settings && P.BLOCK_PAGES["profile-page"].includes("settings"), "settings route on profile page");
ok(P.routeFromHash("#/settings") === "settings", "settings hash route");
ok(M.ROUTES.some(r => r.id === "settings" && r.hash === "#/settings"), "palette settings");
ok(M.wizardProgress([true, true, false, false]).pct === 50, "wizard 4-step progress");

const html = read("frontend/index.html"), app = read("frontend/supabase-app.js");
const css = read("frontend/styles.css"), modern = read("frontend/modern.js");
for (const id of ["sbSubmissionTabs", "sbTabSubmitted", "sbTabDrafts", "sbDraftList",
  "sbSeverityFilter", "sbMediationFilter", "sbPayoutFilter", "sbScopeTarget",
  "sbSaveDraft", "sbWelcomeGuide", "sbSettingsPaymentsBody", "sbProfileMenuSettings",
  "sbWelcomeReopen"])
  ok(html.includes('id="' + id + '"'), "html mount " + id);
ok(html.includes("My Submissions") || app.includes('"My Submissions"'), "My Submissions title");
ok(html.includes("1 · Project &amp; target") && html.includes("4 · Sealed numbers"), "wizard steps labelled");
ok(modern.includes('"Project & target"') && modern.includes("sbScopeTarget") === false &&
   modern.includes("sbReportProject"), "wizard project+target step");
ok(app.includes("filterSubmissions") && app.includes("report_disputes") &&
   app.includes("mediation open") && app.includes("payout ready to claim"), "filters wired to real data");
ok(app.includes("saveSeverityLabel(data.id, severity)") &&
   (html + app).includes("never sent to the server"), "severity label device-local only");
ok(app.includes("sealedscope-drafts-v2-") && app.includes("clear") &&
   app.includes("never survive sign-out"), "drafts per-account cleared on sign-out");
ok(html.includes("No paid credits, no KYC form") && html.includes("Payments"),
   "settings payments honest, no credits/KYC");
ok(!/buy credits|purchase credits|verify your identity|upload.*passport|government id/i.test(html + app),
   "no paid credits / fake KYC anywhere");
ok(css.includes(".submission-tabs") && css.includes(".welcome-guide") &&
   css.includes(".settings-nav") && css.includes("@media (max-width:760px)"),
   "css tabs/welcome/settings + mobile stack");
ok(html.includes("Welcome, Auditor") && html.includes("receipt only"), "auditor welcome guide");
// Mirror frontend = docs for every touched file.
for (const f of ["index.html", "styles.css", "dashboard.js", "pages.js", "modern.js", "supabase-app.js"])
  ok(read("frontend/" + f) === read("docs/" + f), "mirror docs/" + f);

console.log(pass + " PASS, " + fail + " FAIL");
process.exit(fail ? 1 : 0);
