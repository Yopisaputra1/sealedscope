// Shell v17: dedupe/identity + Villain login FAIL fixes.
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
for (const dir of ["frontend", "docs"]) {
  const read = f => fs.readFileSync(path.join(root, dir, f), "utf8");
  const css = read("styles.css"), html = read("index.html"),
        privacy = read("privacy.html"), shell = read("shell.js"),
        modern = read("modern.js"), sb = read("supabase-app.js");
  const i17 = css.indexOf("SHELL v17"), i16 = css.indexOf("SHELL v16");
  ok(i17 > i16, dir + ": v17 final layer");
  const v = css.slice(i17);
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
  ok(v.includes("#sbSavedSearch{order:5!important") &&
     v.includes("#sbProjects{order:8!important") &&
     v.includes(".shell-decision[hidden]"),
     dir + ": saved searches before results, empty pill hidden");
  ok(v.includes(".opp-meta{") && v.includes("#sbWatchNote:empty"),
     dir + ": Watching in meta container");
  ok(v.includes(".project-row-head>span:nth-child(2)") &&
     v.includes("text-align:right;justify-self:end"),
     dir + ": MAX CAP head aligns with value");
  ok(v.includes(".project-feed:has(>.project-card:only-child)") &&
     v.includes("minmax(0,880px)!important"),
     dir + ": lone grid card compact 880");
  ok(v.includes("max-width:118ch!important") &&
     v.includes("#receipt-page>.hint{max-width:none!important"),
     dir + ": privacy/verify text wide");
  ok(html.includes("sim-preset") && html.includes("Sign in to try it") &&
     v.includes(".sim-preset{"),
     dir + ": simulator locked filled + CTA");
  ok(html.includes("split-mid") && v.includes(".split-sealed{margin-top:12px!important"),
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
     v.includes(".project-row-head{display:none!important}"),
     dir + ": table cards below 900, no truncation");
  ok(html.includes("styles.css?v=20270102-shellv18") &&
     privacy.includes("styles.css?v=20270102-shellv18") &&
     html.includes("shell.js?v=20270102-shellv18"),
     dir + ": cache-bust shellv18");
}
const design = fs.readFileSync(path.join(root, "DESIGN.md"), "utf8");
ok(design.includes("Shell v17") && design.includes("membership model"),
   "DESIGN v17 + multi-role backend note");
console.log(`shell-v17: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
