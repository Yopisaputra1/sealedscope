// Dedupe/page identity + settings deep-link, auth flash guard,
// search/palette/notification/role-request behaviour.
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
for (const dir of ["frontend", "docs"]) {
  const read = f => fs.readFileSync(path.join(root, dir, f), "utf8");
  const css = read("styles.css"), html = read("index.html"),
        privacy = read("privacy.html"), shell = read("shell.js"),
        modern = read("modern.js"), sb = read("supabase-app.js");
  const v = css;
  ok(css.includes("5. Responsive") && !css.includes("SHELL v"),
     dir + ": consolidated CSS, no version layers");
  ok(v.includes('body:not([data-page="home"]):not([data-page="how"]) .hero .formula') &&
     v.includes('body[data-page="home"] .shell-trust') &&
     v.includes('body[data-page="how"] .shell-trust') &&
     !privacy.includes('class="shell-trust"'),
     dir + ": formula/proof/trust Home+How only");
  ok((html.match(/Honest limits/g) || []).length === 2 &&
     html.includes('class="note home-limits"'),
     dir + ": honest limits home note + How workflow, no trust duplicate");
  ok(shell.includes("bar.hidden = !filters.length") &&
     !shell.includes('count.textContent + " · "') &&
     html.includes('class="opp-meta"') &&
     html.indexOf('id="sbProjectResultCount"') > html.indexOf('class="opp-meta"'),
     dir + ": Showing once in opp-meta, decision strip filters-only");
  ok(v.includes("html body #sbSavedSearch{order:5;") &&
     v.includes("#sbProjects{order:8}") &&
     v.includes(".shell-decision[hidden]"),
     dir + ": saved searches before results, empty pill hidden");
  ok(v.includes(".opp-meta{") && v.includes("#sbWatchNote:empty"),
     dir + ": Watching in meta container");
  ok(v.includes(".project-row-head>span:nth-child(2)") &&
     v.includes("text-align:right;justify-self:end"),
     dir + ": MAX CAP head aligns with value");
  ok(v.includes("html body .project-feed:has(>.project-card:only-child){grid-template-columns:minmax(0,1fr)}"),
     dir + ": lone grid card fills shell");
  ok(v.includes('html body[data-page="privacy"] .card p') &&
     v.includes("max-width:none!important}") &&
     v.includes("html body #receipt-page>.hint{max-width:none}"),
     dir + ": privacy/verify text full width");
  ok(html.includes("sim-preset") && html.includes("Sign in to try it") &&
     v.includes(".sim-preset{"),
     dir + ": simulator locked filled + CTA");
  ok(html.includes("split-mid") && v.includes("html body .split-sealed{margin-top:8px}"),
     dir + ": hunter/triager middle filled, no void");
  ok(html.includes("settings:1") &&
     v.includes(':not([data-route="settings"]) #profile-page') &&
     v.includes(':not([data-route="disputes"]) #disputes-page'),
     dir + ": settings deep-link not blank, gates complete");
  ok(v.includes('html[data-auth="pending"] .header-signin{visibility:hidden}'),
     dir + ": auth flash guard");
  ok(shell.includes("wireSearchEnter") && shell.includes('e.key !== "Enter"'),
     dir + ": search Enter opens first project");
  ok(modern.includes('signedIn ? [] : ["login", "signup"]'),
     dir + ": palette no Sign in/Create while signed in");
  ok(sb.includes('event: "UPDATE", schema: "public", table: "notifications"'),
     dir + ": notif counter realtime UPDATE");
  ok(sb.includes("one request, never double-fire") &&
     (sb.match(/b\.disabled = true/g) || []).length >= 2,
     dir + ": role request buttons disable, no double request");
  ok(sb.includes("isOwnerDash") && sb.includes("No wall of zeros") &&
     html.includes("Lifecycle &amp; SLA health"),
     dir + ": owner dashboard dedupe + zero stats hidden");
  ok(sb.includes("multi-role membership ships (backend)"),
     dir + ": multi-role backend warning honest in UI");
  ok(v.includes("@media(max-width:899px)") &&
     v.includes(".project-row-head{display:none}"),
     dir + ": table cards below 900, no truncation");
  ok(html.includes("styles.css?v=20270102-clean") &&
     privacy.includes("styles.css?v=20270102-clean") &&
     html.includes("shell.js?v=20270102-clean"),
     dir + ": cache-bust clean");
}
const design = fs.readFileSync(path.join(root, "DESIGN.md"), "utf8");
ok(design.includes("Multi-role membership (user + project + role"),
   "DESIGN multi-role membership backend note");
console.log(`page-identity-settings: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
