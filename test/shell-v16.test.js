// Shell v16: Opportunities table/grid full shell no truncation,
// Privacy identical shell/header/Sign in mint, payout/simulator/
// leaderboard/verify voids filled, structured footer. Final layer.
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
for (const dir of ["frontend", "docs"]) {
  const read = f => fs.readFileSync(path.join(root, dir, f), "utf8");
  const css = read("styles.css"), html = read("index.html"),
        privacy = read("privacy.html");
  const i16 = css.indexOf("SHELL v16"), i15 = css.indexOf("SHELL v15");
  ok(i16 > i15 && css.indexOf("SHELL v17") > i16, dir + ": v16 layer, v17 after it");
  const v = css.slice(i16);
  ok(v.includes("#sbProjects.project-table-wrap{display:block!important") &&
     v.includes(".project-table{width:100%!important") &&
     v.includes("grid-template-columns:48px minmax(0,1fr)"),
     dir + ": table full shell width, explicit columns");
  ok(v.includes("overflow:visible!important") &&
     v.includes(".project-row-name b{white-space:normal!important") &&
     v.includes(".project-row-chips .badge"),
     dir + ": no badge/name truncation");
  ok(v.includes("repeat(auto-fit,minmax(min(420px,100%),1fr))!important") &&
     v.includes(".project-feed:has(>.project-card:only-child)") &&
     v.includes(".project-card{width:100%!important"),
     dir + ": grid cards fill shell, lone card full width");
  ok(v.includes('body[data-page="privacy"] .card') &&
     v.includes("max-width:none!important;width:100%!important") &&
     v.includes("max-width:82ch"),
     dir + ": privacy cards full shell, text readable");
  ok(v.includes(".topbar-row{display:contents!important}") &&
     v.includes(".header-signin{background:var(--accent)!important"),
     dir + ": header identical, Sign in mint everywhere");
  ok(privacy.includes('data-auth="signed-out"') &&
     privacy.includes('class="header-signin" href="index.html#/login"') &&
     privacy.includes('class="bottom-nav"') &&
     privacy.includes("shell.js?v=20270102-shellv18"),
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
     v.includes("#receipt-page{width:100%!important;max-width:none!important"),
     dir + ": verify full shell, stacked fields, checks chips");
  ok(html.includes('class="site-footer"') &&
     privacy.includes('class="site-footer"') &&
     html.includes("footer-brand") && privacy.includes("footer-brand") &&
     v.includes("footer.site-footer{display:grid!important"),
     dir + ": structured footer logo+columns both pages");
  ok(html.includes("styles.css?v=20270102-shellv18") &&
     privacy.includes("styles.css?v=20270102-shellv18") &&
     html.includes("shell.js?v=20270102-shellv18"),
     dir + ": cache-bust shellv18");
}
console.log(`shell-v16: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
