// clean15 workspace system: tabs per role (unknown/auditor = none),
// ARIA tab semantics, Act-now navigation, fold sync, marker.
const fs = require("fs");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const C = require("../frontend/clean15.js");
ok(C.tabsFor("researcher").map(t => t[0]).join() === "now,reports,overview", "hunter tabs");
ok(C.tabsFor("admin").map(t => t[0]).join() === "now,reports,overview", "triager tabs");
ok(C.tabsFor("program").map(t => t[0]).join() === "now,projects,reports,overview", "owner tabs");
ok(C.tabsFor("auditor").length === 0, "auditor gets no workspace tabs");
ok(C.tabsFor("").length === 0 && C.tabsFor("nope").length === 0,
   "unknown role never falls through to Hunter");
ok(C.actionTab("Create / fund project") === "projects", "owner primary -> projects");
ok(C.actionTab("Invite Hunters") === "projects", "invite -> projects");
ok(C.actionTab("Open triage inbox") === "reports", "inbox -> reports");
ok(C.actionTab("Submit new report") === null, "submit stays a link");
ok(globalThis.SealedScopeClean15 === C && globalThis.SealedScopeClean14 === C,
   "Clean15 global + one-release Clean14 alias");
for (const dir of ["frontend", "docs"]) {
  const html = fs.readFileSync(dir + "/index.html", "utf8");
  const privacy = fs.readFileSync(dir + "/privacy.html", "utf8");
  const css = fs.readFileSync(dir + "/styles.css", "utf8");
  const js = fs.readFileSync(dir + "/clean15.js", "utf8");
  ok(html.includes("clean15.js?v=20270102-clean15"), dir + " clean15 script marker");
  ok(!html.includes("clean14") && !privacy.includes("clean14"),
     dir + " no clean14 marker left");
  ok((html.match(/\?v=20270102-clean15/g) || []).length === 22 &&
     (privacy.match(/\?v=20270102-clean15/g) || []).length === 3,
     dir + " every asset carries clean15 marker");
  ok(html.includes("viewport-fit=cover") && privacy.includes("viewport-fit=cover"),
     dir + " viewport-fit cover for safe-area");
  ok(js.includes("title.remove()") && js.includes("hint.remove()"), dir + " duplicates removed from DOM");
  ok(js.includes("wsManagedFold") && js.includes("wsCreateFold") &&
     js.includes("wsAssignFold") && js.includes("wsInviteFold"), dir + " long surfaces folded");
  ok(js.includes("wsReportFiltersFold"), dir + " secondary report filters folded");
  ok(js.includes('"wsFilterFold", "sbSeverityNote"'),
     dir + " filter fold hides with its note (Triager/Owner)");
  ok(js.includes('b.id = "wsTab-" + key') &&
     js.includes('aria-controls') && js.includes('aria-labelledby') &&
     js.includes("tabIndex = on ? 0 : -1") &&
     js.includes('"ArrowRight"') && js.includes('"Home"'),
     dir + " tab ids/aria/roving tabindex/keyboard");
  ok(js.includes("api.go = go"), dir + " go() navigator exported");
  ok(css.includes(".ws-tabs") && css.includes(".ws-pane[hidden]"), dir + " tab system css");
  ok(css.includes("font-size:16px"), dir + " body 16px");
  ok(css.includes("[hidden]{display:none!important}") && css.includes(".settings-nav"), dir + " settings one panel");
  ok(!/data-auth="signed-in"\] #real-app\{display:block!important\}/.test(css),
     dir + " workspace not forced onto settings");
  ok(css.includes("clean15 iteration: mobile public nav lives in the header flow") &&
     css.includes(".wrap>.bottom-nav{order:1;position:sticky;top:64px") &&
     css.includes("padding-bottom:calc(40px + env(safe-area-inset-bottom))!important"),
     dir + " mobile nav sticky header row, no fixed overlay over CTA");
  ok(!css.includes(".trust-timeline") && !css.includes(".ti-block") &&
     !css.includes("@keyframes sk"), dir + " clean15 dead css pruned");
  ok(css.includes("clean15") && css.includes("grid-template-columns:minmax(0,1fr) 360px"),
     dir + " clean15 detail grid");
  ok(!css.includes(".proof-step") && !css.includes("#sbDashRole") &&
     !css.includes("#hidden-section") && !css.includes("skeleton-slide"),
     dir + " dead CSS pruned");
}
const sb = fs.readFileSync("frontend/supabase-app.js", "utf8");
ok(sb.includes("foldBucket(\"Waiting on others\"") && sb.includes("foldBucket(\"Done\""),
   "waiting/done are folds");
ok(sb.includes("items.slice(0,3)"), "act now capped at 3");
ok(sb.includes("setup.concat(youItems)") && !sb.includes("youItems.unshift"),
   "owner setup rows keep project order");
ok(sb.includes('action:{tab:"projects",focus:"sbMyProjects"}') &&
   sb.includes('action:me.role==="program"'),
   "act-now rows without report id carry a destination");
ok((sb.match(/async function copyText/g) || []).length === 1 &&
   (sb.match(/async function copyWithFeedback/g) || []).length === 1,
   "one copyText + one copyWithFeedback, no shadowing");
ok(sb.includes('copyWithFeedback($("sbMfaSecret")') &&
   sb.includes('copyWithFeedback($("sbApiKeyPlain")') &&
   sb.includes('copyWithFeedback($("sbWebhookSecret")'),
   "TOTP/API/webhook copy feedback wired");
ok(sb.includes('"sbReportDetail", "sbChatBlock", "sbOnchain"'),
   "logout clears detail/chat/on-chain");
ok(sb.includes("row-flags") && sb.includes("workflow-facts") &&
   !sb.includes("lb-rank-placeholders") && !sb.includes("Open rank #1"),
   "structured rows, no leaderboard placeholders (clean15)");
ok(sb.includes("project-table-head") && !sb.includes("project-row project-row-head"),
   "opportunities table head distinct class (clean15)");
const css15 = fs.readFileSync("frontend/styles.css", "utf8");
ok(css15.includes("clean15") && css15.includes(".project-mobile-cta{position:sticky") &&
   css15.includes(".proof-strip") && !css15.includes(".lb-rank-placeholders"),
   "clean15 css: sticky CTA, proof strip, dead lb css gone");
console.log(`clean15: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
