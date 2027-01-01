// Mobile public pages: sticky CTA clearance,
// bottom-nav/footer clearance, one mobile nav, branded 404 deep
// links, Scope In/Out cards, dedupe CTA Chat/Verify/Ready/testnet.
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
for (const dir of ["frontend", "docs"]) {
  const read = f => fs.readFileSync(path.join(root, dir, f), "utf8");
  const html = read("index.html"), css = read("styles.css"),
    sb = read("supabase-app.js"), pages = read("pages.js"),
    nf = read("404.html");
    ok(css.includes("5. Responsive") && !css.includes("SHELL v"), dir + ": consolidated CSS, no version layers");
  // sticky CTA: CTA height + safe-area reserved under detail, all tabs
  ok(css.includes(".project-detail{padding-bottom:calc(124px + env(safe-area-inset-bottom))}") &&
     css.includes('html body[data-detail="1"] .wrap{padding-bottom:calc(112px + env(safe-area-inset-bottom))!important}'),
     dir + ": detail padding CTA+safe-area");
  ok(css.includes('scroll-padding-bottom:calc(112px + env(safe-area-inset-bottom))'),
     dir + ": detail scroll clearance");
  // dedupe CTA Chat/Submit: sticky bar leaves, panel CTA remains
  ok(css.includes('.project-detail[data-active-tab="chat"] .project-mobile-cta') &&
     css.includes('.project-detail[data-active-tab="submit"] .project-mobile-cta{display:none}'),
     dir + ": no duplicate sticky CTA on Chat/Submit");
  ok(sb.includes('"Sign in to chat"'), dir + ": Chat panel CTA kept");
  // bottom nav clears footer on public pages + mint strip wraps
  ok(css.includes('html body[data-auth="signed-out"]:not([data-detail="1"]) .wrap, html body[data-auth="pending"]:not([data-detail="1"]) .wrap{padding-bottom:calc(var(--bottomnav-h) + env(safe-area-inset-bottom) + 20px)!important}'),
     dir + ": footer clearance above bottom nav (bottomnav+20 reserve)");
  ok(css.includes("html body .mode-bar{display:inline-flex;width:fit-content;max-width:100%") &&
     css.includes("white-space:normal}"),
     dir + ": mint mode chip wraps, not clipped");
  // one mobile nav: hamburger gone where bottom bar shows
  ok(css.includes(':not([data-detail="1"])[data-page="home"] .nav-toggle') &&
     css.includes(':not([data-detail="1"])[data-page="receipt"] .page-nav'),
     dir + ": no hamburger+bottom-nav duplicate");
  // Scope stacked In/Out cards on mobile
  ok(css.includes(".scope-row.scope-in{border-left:3px solid var(--accent)}") &&
     css.includes(".scope-row.scope-out{border-left:3px solid var(--line-2)"),
     dir + ": scope In/Out cards");
  // branded 404 redirects typed deep links to hash routes
  ok(nf.includes('opportunities: "#/projects"') &&
     nf.includes("location.replace(base + \"index.html\" + MAP[seg])") &&
     nf.includes("404 — page not found.") &&
     nf.includes("Sealed<b>Scope</b>"),
     dir + ": branded 404 redirect /opportunities");
  ok(pages.includes('opportunities: "projects"'),
     dir + ": hash alias opportunities");
  // dedupe Ready login status + Verify intro
  ok(!sb.includes("Ready — sign in"), dir + ": Ready status gone");
  ok(html.includes('id="sbVerifyIntro">Check spam if it is missing'),
     dir + ": Verify intro deduped");
  ok(!sb.includes('say("Verify your email to continue.");'),
     dir + ": Verify status deduped");
  // disclaimer once: mode bar carries it, repeats trimmed
  ok(html.includes("<b>Testnet demo</b> · BSC (97) · Zama FHE · mock cUSDT · no real funds · not audited"),
     dir + ": mode bar disclaimer kept");
  ok(!html.includes("No account needed to look around — mock token") &&
     !html.includes("claim tx format. Testnet mock cUSDT"),
     dir + ": repeated testnet disclaimer trimmed");
  // cache-bust bumped for changed assets
  ok(html.includes("styles.css?v=20270102-clean") &&
     html.includes("supabase-app.js?v=20270102-clean") &&
     html.includes("pages.js?v=20270102-clean"),
     dir + ": cache-bust clean");
}
console.log("mobile-public-nav:", pass, "PASS,", fail, "FAIL");
process.exit(fail ? 1 : 0);
