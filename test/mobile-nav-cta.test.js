// One mobile nav, menu-open CTA hide, scope In/Out cards + hug
// pill, payout full sidebar, dark scrollbar, sticky footer,
// logo contrast.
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
    ok(css.includes("5. Responsive") && !css.includes("SHELL v"), dir + ": consolidated CSS, no version layers");
  // one mobile nav: hamburger gone on public pages even auth-pending
  ok(css.includes('html[data-route="home"] body:not([data-auth="signed-in"]):not([data-detail="1"]) .nav-toggle') &&
     css.includes('html[data-route="leaderboard"] body:not([data-auth="signed-in"])'),
     dir + ": no hamburger+bottom-nav duplicate (pending too)");
  ok(css.includes('[data-role="researcher"][data-page="leaderboard"]:not([data-detail="1"]) .bottom-nav') &&
     css.includes("display:grid!important"),
     dir + ": Leaderboard bottom bar shows (Hunter too)");
  ok(css.includes("html body .wrap{padding-inline:14px!important;width:100%;padding-bottom:calc(96px + env(safe-area-inset-bottom))!important}") &&
     css.includes("#receipt-page label") &&
     css.includes("scroll-margin-bottom:calc(160px"),
     dir + ": bottom-bar reserve clears footer/Home CTA/Verify labels");
  // sticky CTA opaque, reserved, hidden while menu open
  ok(css.includes(".project-mobile-cta{background:#141922") &&
     css.includes("body.nav-menu-open .project-mobile-cta") &&
     css.includes("padding-bottom:calc(124px + env(safe-area-inset-bottom))"),
     dir + ": detail CTA opaque + reserve + hides on menu open");
  ok(pages.includes('classList.toggle("nav-menu-open", open)') &&
     pages.includes('classList.remove("nav-menu-open")'),
     dir + ": pages.js tracks menu-open, closes on route");
  // scope In/Out own cards, pill hugs text
  ok(sb.includes('"scope-group scope-group-"+kind') &&
     sb.includes('"Out of scope — do not test"') &&
     sb.includes('"badge scope-pill scope-pill-"+kind'),
     dir + ": scope OUT own card");
  ok(css.includes(".scope-row .scope-pill{width:fit-content;max-width:100%;white-space:nowrap;justify-self:end}") &&
     css.includes("white-space:nowrap;justify-self:end}"),
     dir + ": In/Out pill not stretched empty");
  // payout sidebar full + dark internal scrollbar
  ok(sb.includes('k==="Payout"?" project-fact-wide"') &&
     css.includes(".aside-facts .project-fact-wide{grid-column:1/-1}"),
     dir + ": Payout sidebar card full width");
  ok(css.includes("scrollbar-color:var(--line-2) transparent") &&
     css.includes(".project-aside::-webkit-scrollbar-thumb"),
     dir + ": sidebar scrollbar dark, not white");
  // short pages: sticky footer pinned, lone card fills shell
  ok(css.includes("min-height:100dvh!important") &&
     css.includes("html body .wrap>footer{margin-top:auto!important") &&
     css.includes("html body .project-feed:has(>.project-card:only-child){grid-template-columns:minmax(0,1fr)}"),
     dir + ": footer pinned, lone card full shell");
  // logo contrast at small size, everywhere it renders
  for (const [name, s] of [["index", html], ["logo", logo],
                           ["404", nf], ["privacy", priv]])
    ok(s.includes('stroke="#c9d8ea" stroke-width="3"') &&
       s.includes('fill="#26344a"') && !s.includes('stroke="#8fa3ba"'),
       dir + ": logo contrast " + name);
  ok(css.includes("html body .brand-mark{width:36px!important;height:36px!important") &&
     css.includes("html body .brand-mark{width:30px!important;height:30px!important"),
     dir + ": logo mark 36 desktop / 30 mobile");
  ok(html.includes("styles.css?v=20270102-clean") &&
     html.includes("pages.js?v=20270102-clean") &&
     html.includes("supabase-app.js?v=20270102-clean"),
     dir + ": cache-bust clean");
}
console.log("mobile-nav-cta:", pass, "PASS,", fail, "FAIL");
process.exit(fail ? 1 : 0);
