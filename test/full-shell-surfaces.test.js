// Opportunities table/grid full shell no truncation, Privacy
// identical shell/header/Sign in mint, payout/simulator/
// leaderboard/verify filled, structured footer.
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
for (const dir of ["frontend", "docs"]) {
  const read = f => fs.readFileSync(path.join(root, dir, f), "utf8");
  const css = read("styles.css"), html = read("index.html"),
        privacy = read("privacy.html");
  const v = css;
  ok(css.includes("5. Responsive") && !css.includes("SHELL v"),
     dir + ": consolidated CSS, no version layers");
  ok(v.includes("#sbProjects.project-table-wrap{display:block!important") &&
     v.includes(".project-table{width:100%") &&
     v.includes("grid-template-columns:48px minmax(0,1fr)"),
     dir + ": table full shell width, explicit columns");
  ok(v.includes("overflow:visible!important") &&
     v.includes(".project-row-name b{white-space:normal") &&
     v.includes(".project-row-chips .badge"),
     dir + ": no badge/name truncation");
  ok(v.includes("repeat(auto-fit,minmax(min(420px,100%),1fr))") &&
     v.includes(".project-feed:has(>.project-card:only-child)") &&
     v.includes("html body .project-card{height:100%;padding:16px 18px;width:100%"),
     dir + ": grid cards fill shell, lone card full width");
  ok(v.includes('html body[data-page="privacy"] .hero, html body[data-page="privacy"] .card, html body[data-page="privacy"] .privacy-toc{max-width:none!important;width:100%}') &&
     v.includes('html body[data-page="privacy"] .card p') &&
     v.includes("max-width:none!important}"),
     dir + ": privacy cards + text full shell width");
  ok(v.includes(".topbar-row{display:contents!important}") &&
     v.includes("background:var(--accent)!important"),
     dir + ": header identical, Sign in mint everywhere");
  ok(privacy.includes('data-auth="signed-out"') &&
     privacy.includes('class="header-signin" href="index.html#/login"') &&
     privacy.includes('class="bottom-nav"') &&
     privacy.includes("shell.js?v=20270102-clean"),
     dir + ": privacy signed-out shell + bottom nav + shell.js");
  ok(html.includes("formula-caps") && html.includes("Ask 900") &&
     v.includes(".formula-caps{display:grid"),
     dir + ": payout card filled with caps + worked examples");
  ok(html.includes("sim-roles") && v.includes(".sim-roles{display:grid") &&
     v.includes("#simulator .steps"),
     dir + ": simulator locked role grid + compact steps");
  ok(v.includes("#leaderboard-page>.box") &&
     v.includes(".rank-head,html body .rank-row{width:100%"),
     dir + ": leaderboard board full shell");
  ok(html.includes('class="field"><label for="rcVault"') &&
     html.includes("rc-checks") &&
     v.includes("#receipt-page{width:100%;max-width:none;"),
     dir + ": verify full shell, stacked fields, checks chips");
  ok(html.includes('class="site-footer"') &&
     privacy.includes('class="site-footer"') &&
     html.includes("footer-brand") && privacy.includes("footer-brand") &&
     v.includes("footer.site-footer{display:grid!important"),
     dir + ": structured footer logo+columns both pages");
  ok(html.includes("styles.css?v=20270102-clean") &&
     privacy.includes("styles.css?v=20270102-clean") &&
     html.includes("shell.js?v=20270102-clean"),
     dir + ": cache-bust clean");
}
console.log(`full-shell-surfaces: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
