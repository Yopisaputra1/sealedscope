// QA polish v13: Sign in outline everywhere, sticky rail no
// 140px void, Scope compact no repeated Target label, no
// desktop bottom void, active Verify tab mint, split gap tight.
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
const D = require("../frontend/dashboard.js");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };

// Generic targets carry no repeated "Target" label; real types stay.
const rows = D.scopeTargets(
  "this example program only\nhttps://app.example.com\nVault.withdraw()",
  "real funds, mainnet, other programs");
ok(rows.every(t => t.type !== "Target"), "no repeated Target label");
ok(rows.some(t => t.type === "URL") && rows.some(t => t.type === "Function"),
   "real scope types kept");
ok(rows.filter(t => t.kind === "out").every(t => t.type === ""),
   "out prose cards unlabelled");

for (const dir of ["frontend", "docs"]) {
  const read = f => fs.readFileSync(path.join(root, dir, f), "utf8");
  const css = read("styles.css"), html = read("index.html"),
        sb = read("supabase-app.js");
  const v = css.slice(css.indexOf("QA polish v13"));
  ok(v.length > 600, dir + ": v13 layer present");
  ok(v.includes(".header-signin{background:transparent") &&
     !v.includes('body[data-page="home"] .header-signin'),
     dir + ": Sign in outline all public pages");
  ok(v.includes(".page-nav a.on{background:var(--accent)") &&
     v.includes(".bottom-nav a.on{background:var(--accent)"),
     dir + ": active tab mint top+bottom nav");
  ok(v.includes("top:calc(var(--header-h) + 16px)") &&
     v.includes("scroll-margin-top:calc(var(--header-h) + 16px)") &&
     !v.includes("scroll-margin-top:140px") && !v.includes("top:140px"),
     dir + ": sticky rail hugs header, no 140px void");
  ok(v.includes(".scope-row{padding:8px 10px") &&
     v.includes(".scope-table{gap:6px}"),
     dir + ": scope cards compact");
  ok(!sb.includes('["Target","Type","In / out"]') &&
     sb.includes("if(t.type) r.appendChild"),
     dir + ": scope head row + empty type gone");
  ok(v.includes('body[data-page="projects"] footer') &&
     v.includes("padding-bottom:16px"),
     dir + ": Opportunities/footer desktop void gone");
  ok(v.includes("grid-template-columns:1fr 1.15fr 1fr") &&
     v.includes(".split-sealed{margin-top:10px"),
     dir + ": Hunter/Triager centre gap tight");
  ok(html.includes("styles.css?v=20270102-qapolish") &&
     html.includes("dashboard.js?v=20270102-qapolish") &&
     html.includes("supabase-app.js?v=20270102-qapolish"),
     dir + ": cache-bust qapolish");
}
console.log(`qa-polish-v13: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
