// Mobile all-POV (390px frame):
// Opportunities card name/status/tags visible, detail tabs all
// visible incl. Submit, bottom nav public-only + clearance,
// envelope journey no empty slot, Verify buttons reachable,
// signed-in header fits, role/profile/notif/dispute touch rows.
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
const read = f => fs.readFileSync(path.join(root, f), "utf8");
const css = read("frontend/styles.css"), sb = read("frontend/supabase-app.js"),
  html = read("frontend/index.html");
let n = 0;
const ok = (c, m) => { if (!c) { console.log("FAIL", m); process.exitCode = 1; } else n++; };

// Opportunities: old nth-child hide restored, status tag rendered.
ok(css.includes(".project-table .project-row>.project-row-who{display:flex}"),
  "opp mobile name/status/tags column re-displayed");
ok(css.includes(".project-table .project-row>.project-row-chevron{display:block}"),
  "opp mobile chevron re-displayed");
ok(sb.includes('"badge project-row-status"') &&
   sb.includes('subsOpen(pr)?"Open"'), "status tag always on row");
ok(sb.includes('"mock cUSDT max"'), "cap labelled without table head");
ok(css.includes(".project-row>*{white-space:normal;overflow:visible"),
  "opp mobile cells not clipped");

// Detail tabs: 3x2 grid, Submit visible, no horizontal scroll.
ok(css.includes(".project-tabs{display:grid;grid-template-columns:repeat(3,1fr)"),
  "detail tabs 3x2 grid mobile");
ok(sb.includes('["submit","Submit"]'), "submit tab exists");

// Envelope journey: flex wrap, last row stretches, no empty slot.
ok(css.includes(".ti-journey-track{display:flex;flex-wrap:wrap") &&
   css.includes(".ti-journey-node{flex:1 1 29%}"),
  "envelope tabs fill width");

// Bottom nav: public pages only, clearance + scroll margin.
ok(css.includes(':not([data-page="receipt"]):not([data-page="privacy"]) .bottom-nav{display:none}'),
  "bottom nav hidden on role/auth/profile/notif/dispute/auditor, shown on privacy");
ok(css.includes("html body .wrap{padding-inline:14px!important;width:100%;padding-bottom:calc(96px + env(safe-area-inset-bottom))!important}") &&
   css.includes('html body[data-auth="signed-out"]:not([data-detail="1"]) .wrap'),
  "mobile wrap reserve clears bottom nav");
ok(css.includes("html{scroll-padding-top:72px;scroll-padding-bottom:calc(96px + env(safe-area-inset-bottom))}") &&
   css.includes('html:has(body[data-detail="1"]){scroll-padding-bottom:calc(112px + env(safe-area-inset-bottom))}'),
  "scroll clearance 96, detail 112");
ok(css.includes("#receipt-page .btn-row{margin-bottom:8px}"),
  "verify buttons reachable");

// Signed-in header fits 390px; all-POV touch/tiles/passport.
ok(css.includes("html body .gh-link,html body .cmdk-trigger,html body .wallet-topbar{display:none!important}") &&
   css.includes(".wallet-btn{max-width:92px;flex:0 1 auto;min-width:0}"),
  "signed-in mobile header fits");
ok(css.includes(".filter-chips .chip,.btn-row>*{min-height:44px}"),
  "44px touch targets disputes/notifications/profile");
ok(!css.includes(".rf-tiles") && !html.includes("sbCommandCenter"),
  "command-center tiles duplicate removed");
ok(css.includes(".ti-passport{flex-direction:column"),
  "auditor passport stacks mobile");
ok(html.includes('id="notifications-page"') &&
   html.includes('id="profile-page"') &&
   html.includes('id="disputes-page"') &&
   html.includes('id="auditor-panel"'), "all POV pages present");

ok(css.includes("html body .nav-toggle{padding:0}") && css.includes("html body .nav-toggle .ic{width:20px;height:20px;flex:none}"), "hamburger icon not collapsed by button padding");
ok(sb.includes('youItems.unshift') && sb.includes('bucket("You act now", youItems'), "owner setup counted in You act now");
ok(sb.includes('say("Signed in.");') && sb.includes('"sbSignInStatus", "sbSignUpStatus"'), "stale Signing in cleared when workspace shows");
for (const f of ["index.html", "styles.css", "supabase-app.js"])
  ok(read("frontend/" + f) === read("docs/" + f), "mirror " + f);
console.log(`mobile-all-pov: ${n} PASS`);
