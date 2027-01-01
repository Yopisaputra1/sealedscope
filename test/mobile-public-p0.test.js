// Mobile public P0 (2027-01-02 direct test): sticky CTA clearance,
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
  const v11 = css.slice(css.indexOf("v11 mobile public P0"));
  ok(v11.length > 500, dir + ": v11 layer present");
  // sticky CTA: CTA height + safe-area reserved under detail, all tabs
  ok(v11.includes(".project-detail{padding-bottom:calc(112px + env(safe-area-inset-bottom))}"),
     dir + ": detail padding CTA+safe-area");
  ok(v11.includes('scroll-padding-bottom:calc(112px + env(safe-area-inset-bottom))'),
     dir + ": detail scroll clearance");
  // dedupe CTA Chat/Submit: sticky bar leaves, panel CTA remains
  ok(v11.includes('.project-detail[data-active-tab="chat"] .project-mobile-cta') &&
     v11.includes('.project-detail[data-active-tab="submit"] .project-mobile-cta{display:none}'),
     dir + ": no duplicate sticky CTA on Chat/Submit");
  ok(sb.includes('"Sign in to chat"'), dir + ": Chat panel CTA kept");
  // bottom nav clears footer on public pages + mint strip wraps
  ok(v11.includes('body[data-auth="signed-out"][data-page="leaderboard"] .wrap') &&
     v11.includes("padding-bottom:calc(140px + env(safe-area-inset-bottom))"),
     dir + ": footer clearance above bottom nav");
  ok(v11.includes(".mode-bar{margin-inline:calc(var(--pad-page) * -1)") &&
     v11.includes("white-space:normal;overflow-wrap:break-word"),
     dir + ": mint mode strip wraps, not clipped");
  // one mobile nav: hamburger gone where bottom bar shows
  ok(v11.includes(':not([data-detail="1"])[data-page="home"] .nav-toggle') &&
     v11.includes(':not([data-detail="1"])[data-page="receipt"] .page-nav'),
     dir + ": no hamburger+bottom-nav duplicate");
  // Scope stacked In/Out cards on mobile
  ok(v11.includes(".scope-row.scope-in{border-left:3px solid var(--accent)}") &&
     v11.includes(".scope-row.scope-out{border-left:3px solid var(--line-2)"),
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
  ok(html.includes("styles.css?v=20270102-screenshotv12") &&
     html.includes("supabase-app.js?v=20270102-screenshotv12") &&
     html.includes("pages.js?v=20270102-screenshotv12"),
     dir + ": cache-bust mobilep0");
}
console.log("mobile-public-p0:", pass, "PASS,", fail, "FAIL");
process.exit(fail ? 1 : 0);
