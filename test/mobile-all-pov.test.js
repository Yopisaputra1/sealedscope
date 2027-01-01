// Mobile all-POV clean (2027-01-01 screenshot QA, 390px frame):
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
ok(css.includes(':not([data-page="receipt"]) .bottom-nav{display:none}'),
  "bottom nav hidden on role/auth/profile/notif/dispute/auditor");
ok(css.includes("padding-bottom:calc(122px + env(safe-area-inset-bottom))"),
  "public pages clear bottom nav");
ok(css.includes("scroll-padding-bottom:calc(118px"), "scroll clearance");
ok(css.includes("#receipt-page .btn-row{margin-bottom:8px}"),
  "verify buttons reachable");

// Signed-in header fits 390px; all-POV touch/tiles/passport.
ok(css.includes(".cmdk-trigger{display:none}") &&
   css.includes(".wallet-btn{max-width:92px}"),
  "signed-in mobile header fits");
ok(css.includes(".filter-chips .chip,.btn-row>*{min-height:44px}"),
  "44px touch targets disputes/notifications/profile");
ok(css.includes(".rf-tiles{grid-template-columns:1fr 1fr}"),
  "owner/triager/hunter tiles 2-col mobile");
ok(css.includes(".ti-passport{flex-direction:column"),
  "auditor passport stacks mobile");
ok(html.includes('id="notifications-page"') &&
   html.includes('id="profile-page"') &&
   html.includes('id="disputes-page"') &&
   html.includes('id="auditor-panel"'), "all POV pages present");

for (const f of ["index.html", "styles.css", "supabase-app.js"])
  ok(read("frontend/" + f) === read("docs/" + f), "mirror " + f);
console.log(`mobile-all-pov: ${n} PASS`);
