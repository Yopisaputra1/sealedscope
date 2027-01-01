// Screenshot QA leftovers v12: one mobile nav, menu-open CTA hide,
// scope In/Out cards + hug pill, payout full sidebar, dark
// scrollbar, desktop void, logo contrast.
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
for (const dir of ["frontend", "docs"]) {
  const read = f => fs.readFileSync(path.join(root, dir, f), "utf8");
  const html = read("index.html"), css = read("styles.css"),
    sb = read("supabase-app.js"), pages = read("pages.js"),
    logo = read("logo.svg"), nf = read("404.html"),
    priv = read("privacy.html");
  const v12 = css.slice(css.indexOf("v12 screenshot QA"));
  ok(v12.length > 500, dir + ": v12 layer present");
  // one mobile nav: hamburger gone on public pages even auth-pending
  ok(v12.includes('html[data-route="home"] body:not([data-auth="signed-in"]):not([data-detail="1"]) .nav-toggle') &&
     v12.includes('html[data-route="leaderboard"] body:not([data-auth="signed-in"])'),
     dir + ": no hamburger+bottom-nav duplicate (pending too)");
  ok(v12.includes('[data-role="researcher"][data-page="leaderboard"]:not([data-detail="1"]) .bottom-nav') &&
     v12.includes("display:grid!important"),
     dir + ": Leaderboard bottom bar shows (Hunter too)");
  ok(v12.includes("padding-bottom:calc(148px + env(safe-area-inset-bottom))") &&
     v12.includes("#receipt-page label") &&
     v12.includes("scroll-margin-bottom:calc(160px"),
     dir + ": bottom-bar reserve clears footer/Home CTA/Verify labels");
  // sticky CTA opaque, reserved, hidden while menu open
  ok(v12.includes(".project-mobile-cta{background:#141922") &&
     v12.includes("body.nav-menu-open .project-mobile-cta") &&
     v12.includes("padding-bottom:calc(124px + env(safe-area-inset-bottom))"),
     dir + ": detail CTA opaque + reserve + hides on menu open");
  ok(pages.includes('classList.toggle("nav-menu-open", open)') &&
     pages.includes('classList.remove("nav-menu-open")'),
     dir + ": pages.js tracks menu-open, closes on route");
  // scope In/Out own cards, pill hugs text
  ok(sb.includes('"scope-group scope-group-"+kind') &&
     sb.includes('"Out of scope — do not test"') &&
     sb.includes('"badge scope-pill scope-pill-"+kind'),
     dir + ": scope OUT own card");
  ok(v12.includes(".scope-row .scope-pill{justify-self:start;width:fit-content"),
     dir + ": In/Out pill not stretched empty");
  // payout sidebar full + dark internal scrollbar
  ok(sb.includes('k==="Payout"?" project-fact-wide"') &&
     v12.includes(".aside-facts .project-fact-wide{grid-column:1/-1}"),
     dir + ": Payout sidebar card full width");
  ok(v12.includes("scrollbar-color:var(--line-2) transparent") &&
     v12.includes(".project-aside::-webkit-scrollbar-thumb"),
     dir + ": sidebar scrollbar dark, not white");
  // desktop void reduced on short pages
  ok(v12.includes('body[data-page="leaderboard"] .wrap') &&
     v12.includes('body[data-page="signup"] .wrap{min-height:auto}') &&
     v12.includes("grid-template-columns:minmax(0,820px)"),
     dir + ": desktop empty space reduced");
  // logo contrast at small size, everywhere it renders
  for (const [name, s] of [["index", html], ["logo", logo],
                           ["404", nf], ["privacy", priv]])
    ok(s.includes('stroke="#c9d8ea" stroke-width="3"') &&
       s.includes('fill="#26344a"') && !s.includes('stroke="#8fa3ba"'),
       dir + ": logo contrast " + name);
  ok(v12.includes(".brand-mark{width:30px;height:30px}"),
     dir + ": logo mark larger");
  ok(html.includes("styles.css?v=20270102-screenshotv12") &&
     html.includes("pages.js?v=20270102-screenshotv12") &&
     html.includes("supabase-app.js?v=20270102-screenshotv12"),
     dir + ": cache-bust screenshotv12");
}
console.log("screenshot-v12:", pass, "PASS,", fail, "FAIL");
process.exit(fail ? 1 : 0);
