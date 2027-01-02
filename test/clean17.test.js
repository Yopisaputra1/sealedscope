// clean17 workspace system (forward from clean16): tabs per role (unknown/auditor = none),
// ARIA tab semantics, Act-now navigation, fold sync, marker.
const fs = require("fs");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const C = require("../frontend/clean17.js");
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
ok(globalThis.SealedScopeClean17 === C && globalThis.SealedScopeClean16 === C,
   "Clean17 global + one-release Clean16 alias");
for (const dir of ["frontend", "docs"]) {
  const html = fs.readFileSync(dir + "/index.html", "utf8");
  const privacy = fs.readFileSync(dir + "/privacy.html", "utf8");
  const css = fs.readFileSync(dir + "/styles.css", "utf8");
  const js = fs.readFileSync(dir + "/clean17.js", "utf8");
  ok(html.includes("clean17.js?v=20270102-clean17"), dir + " clean17 script marker");
  ok(!html.includes("clean16") && !privacy.includes("clean16"),
     dir + " no clean16 marker left");
  ok((html.match(/\?v=20270102-clean17/g) || []).length === 22 &&
     (privacy.match(/\?v=20270102-clean17/g) || []).length === 3,
     dir + " every asset carries clean17 marker");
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
     !css.includes("@keyframes sk"), dir + " dead css pruned");
  ok(css.includes("clean16") && css.includes("grid-template-columns:minmax(0,1fr) 360px"),
     dir + " clean16 layer + detail grid");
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
   "structured rows, no leaderboard placeholders (clean16)");
ok(sb.includes("project-table-head") && !sb.includes("project-row project-row-head"),
   "opportunities table head distinct class (clean16)");
const css16 = fs.readFileSync("frontend/styles.css", "utf8");
ok(css16.includes("clean16") && css16.includes(".project-mobile-cta{position:sticky") &&
   css16.includes(".proof-strip") && !css16.includes(".lb-rank-placeholders"),
   "clean16 css: sticky CTA, proof strip, dead lb css gone");

// clean16 live-evidence fixes
const dash = fs.readFileSync("frontend/dashboard.js", "utf8");
ok(dash.includes("if (n === 1) return { controls: true"),
   "one project keeps search/sort/view controls (tablet)");
ok(sb.includes("effectiveProjectView") && sb.includes('matchMedia("(max-width:899px)")'),
   "phones force grid, toggle never lies");
ok(sb.includes("filtersBtn.hidden=!vis.controls||(!vis.anyFacet&&!vis.chips.all)"),
   "Filters button hidden when nothing can split");
for (const dir of ["frontend", "docs"]) {
  const css = fs.readFileSync(dir + "/styles.css", "utf8");
  const tail = css.slice(css.indexOf("clean16 (2027-01-02)"));
  ok(tail.includes(".wallet-topbar{display:none!important}") &&
     tail.includes(".nav-toggle{flex:none;width:44px;height:44px"),
     dir + " hamburger on-screen mobile");
  ok(tail.includes(".app-actions{display:flex;flex-wrap:wrap;gap:8px") &&
     tail.includes(".rc-checks{display:flex;flex-wrap:wrap;gap:8px") &&
     tail.includes("label.check-row{display:flex;justify-content:flex-start"),
     dir + " next-actions/verify/checkbox components reach phones");
  ok(tail.includes("#sbProjectSearch{flex:1 1 100%") &&
     tail.includes("height:48px;min-height:48px") &&
     tail.includes("#sbProjectControls .view-toggle{display:none!important}"),
     dir + " search field 48px, phone view-toggle hidden");
  ok(tail.includes(".login-roles{grid-template-columns:1fr;border-radius:16px"),
     dir + " signup role picker stacked on phones");
}
// clean17 package findings
for (const dir of ["frontend", "docs"]) {
  const css = fs.readFileSync(dir + "/styles.css", "utf8");
  const html = fs.readFileSync(dir + "/index.html", "utf8");
  const tail17 = css.slice(css.indexOf("clean17 (2027-01-02)"));
  ok(tail17.length > 0 && css.includes("clean17 iteration: equal tab grids"),
     dir + " clean17 layer is the final cascade layer");
  ok(tail17.includes("html body .settings-nav a{") &&
     tail17.includes("color:var(--muted)") &&
     tail17.includes("text-decoration:none") &&
     tail17.includes("html body .settings-nav a.on{background:var(--accent);color:var(--accent-ink)"),
     dir + " settings pills muted/no-underline, active solid accent (all widths)");
  ok(!/@media[^}]*\.settings-nav a\{[^}]*color:var\(--muted\)/.test(tail17),
     dir + " settings pill rule not trapped in a media query");
  ok(tail17.includes('img#sbMfaQr:not([src])') &&
     tail17.includes('img#sbMfaQr[src=""]{display:none}'),
     dir + " empty MFA QR img hidden until data: src");
  ok(html.includes('<img id="sbMfaQr"') && /<img id="sbMfaQr"[^>]* hidden>/.test(html),
     dir + " MFA QR starts hidden in markup");
  ok(!fs.existsSync(dir + "/clean16.js") && fs.existsSync(dir + "/clean17.js"),
     dir + " clean16.js replaced by clean17.js");
}
ok((sb.match(/qr\.hidden = true/g) || []).length === 3 &&
   sb.includes("qr.src = qrCode; qr.hidden = false;"),
   "MFA QR hidden toggled with src set/clear (enroll, cancel, logout)");
ok(sb.includes("window.SealedScopeClean17 || window.SealedScopeClean16"),
   "act-now navigator reads Clean17 with Clean16 fallback");
// valid_skills grant: migration + both sources, no regression
const mig = fs.readFileSync("supabase/migration-fix-valid-skills-grant.sql", "utf8");
ok(mig.includes("grant execute on function public.valid_skills(text[])\n  to authenticated;") &&
   mig.includes("revoke all on function public.valid_skills(text[])\n  from public, anon;") &&
   !/from public, anon, authenticated/.test(mig),
   "fix migration grants authenticated, keeps anon/public revoked");
for (const f of ["supabase/schema.sql", "supabase/migration-platform-completion.sql"]) {
  const sql = fs.readFileSync(f, "utf8");
  const block = sql.slice(sql.indexOf("create or replace function public.valid_skills"),
                          sql.indexOf("add constraint profiles_skills_check"));
  ok(block.includes("grant execute on function public.valid_skills(text[])") &&
     block.includes("to authenticated;") &&
     !block.includes("from public, anon, authenticated"),
     f + " valid_skills grant fixed at source");
}
ok(sb.includes("Object.assign({}, me, data)") && sb.includes("rolePollBusy") && sb.includes("document.hidden"),
   "role poll merges profile, in-flight + hidden guards");
ok(sb.includes("refreshCountersSoon") && sb.includes('event: "DELETE", schema: "public", table: "notifications"') &&
   sb.includes("CHANNEL_ERROR") && sb.includes("setTimeout(subscribeNotifications, 2000)"),
   "counters refresh on notification, channel resubscribes after error");
const pagesJs = fs.readFileSync("frontend/pages.js","utf8");
ok(pagesJs.includes("session still loading: keep hash"), "deep-link login-only pages survive reload");
const feat = fs.readFileSync("frontend/features.js","utf8");
ok(!feat.includes('disputeFilter = "all"'), "disputes Open filter never auto-switches to All");
ok(fs.readFileSync("frontend/index.html","utf8").includes('#/projects/sealedscope-example">Open the example program'),
   "proof strip links to example detail");
console.log(`clean17: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
