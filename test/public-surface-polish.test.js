// Public surface polish: Sign in solid mint (only solid), active
// nav soft tint, sticky rail hugs header, Scope compact with no
// repeated Target label, split gap tight.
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
  const v = css;
  ok(css.includes("5. Responsive") && !css.includes("SHELL v"), dir + ": consolidated CSS, no version layers");
  ok(v.includes("background:var(--accent)!important;color:var(--accent-ink)!important"),
     dir + ": Sign in solid mint all public pages");
  ok(v.includes("html body .page-nav a.on,html body .bottom-nav a.on{background:rgba(99,184,166,.16)!important;color:var(--accent)!important"),
     dir + ": active tab soft tint top+bottom nav, CTA only solid");
  ok(v.includes("position:sticky;top:calc(var(--header-h) + var(--sp-4))") &&
     v.includes("scroll-margin-top:calc(var(--header-h) + 16px)") &&
     !v.includes("scroll-margin-top:140px") && !v.includes("top:140px"),
     dir + ": sticky rail hugs header, no 140px void");
  ok(v.includes("align-items:center;padding:8px 10px") &&
     v.includes(".scope-table{display:grid;border:0;background:transparent;overflow:visible;gap:6px}"),
     dir + ": scope cards compact");
  ok(!sb.includes('["Target","Type","In / out"]') &&
     sb.includes("if(t.type) r.appendChild"),
     dir + ": scope head row + empty type gone");
  ok(v.includes('body[data-page="projects"] footer') &&
     v.includes("padding-bottom:16px"),
     dir + ": Opportunities/footer desktop void gone");
  ok(!v.includes("grid-template-columns:1fr 1.15fr 1fr") &&
     !v.includes(".split-sealed") && html.includes('id="tiJourney"'),
     dir + ": split centre gone, journey only");
  ok(html.includes("styles.css?v=20270102-clean") &&
     html.includes("dashboard.js?v=20270102-clean") &&
     html.includes("supabase-app.js?v=20270102-clean"),
     dir + ": cache-bust clean");
}
console.log(`public-surface-polish: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
