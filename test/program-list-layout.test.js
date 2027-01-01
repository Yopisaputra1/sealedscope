// Program-list layout: header, hero, shell container, toolbar,
// program hairline rows, KPI, dense submission rows, states.
// Asserts effective (cascade-winning) values in the consolidated CSS.
const fs=require("fs");
const css=fs.readFileSync("frontend/styles.css","utf8");
const html=fs.readFileSync("frontend/index.html","utf8");
const sb=fs.readFileSync("frontend/supabase-app.js","utf8");
const design=fs.readFileSync("DESIGN.md","utf8");
let pass=0,fail=0;
const ok=(name,cond)=>{cond?pass++:(fail++,console.log("FAIL",name));};
ok("one system, five sections in order, no version layers",
  ["1. Tokens","2. Base","3. Components","4. Pages","5. Responsive"]
    .every((h,i,a)=>css.indexOf(h)>-1&&(i===0||css.indexOf(h)>css.indexOf(a[i-1])))
  &&!css.includes("SHELL v")&&!css.includes("DESIGN SYSTEM v"));
ok("shell 1360 pad 32 gutter clamp",
  css.includes("--shell-max:1360px")&&css.includes("--pad-page:32px")&&
  css.includes("--gutter:clamp(16px,3vw,40px)"));
ok("tablet 24 mobile 16 padding",
  css.includes("--pad-page:24px")&&css.includes("--pad-page:16px"));
ok("palette slate surface, mint accent, amber warn, red danger",
  ["--bg:#141922","--card:#1c2330","--accent:#63b8a6","--ink:#eef2f7",
   "--muted:#c2ccd9","--c-amber-400:#f5c451","--c-red-400:#f87171"]
   .every(t=>css.includes(t)));
ok("tabular numbers",css.includes("font-variant-numeric:tabular-nums"));
ok("header 60px nav center",css.includes("--header-h:60px")&&
  css.includes(".page-nav{flex:1;justify-content:center"));
ok("hero left grid, formula right column on Home/How",
  css.includes('.hero{display:grid;grid-template-columns:minmax(0,1fr)')&&
  css.includes('body[data-page="home"] .hero{max-width:none;margin-inline:0;text-align:left}')&&
  css.includes('.hero:has(.formula)'));
ok("toolbar search+Filters pill",
  html.includes('id="sbProjectFiltersBtn"')&&html.includes(">Filters</button>")&&
  css.includes(".filters-btn{min-height:44px"));
ok("filters toggle wired + aria",
  sb.includes("projectFiltersOpen")&&sb.includes("sbProjectFiltersBtn")&&
  html.includes('aria-expanded="false"'));
ok("facet rows behind Filters",
  sb.includes("filtersShown=projectFiltersOpen||anyFacet"));
ok("program row hairline avatar40 cap updated chevron",
  css.includes("html body .project-row{display:grid!important;width:100%;grid-template-columns:48px minmax(0,1fr) minmax(150px,auto) minmax(130px,auto) 24px;")&&
  css.includes("html body .project-row{grid-template-columns:40px minmax(0,1fr) 20px;")&&
  css.includes(".project-row .project-avatar{width:40px;height:40px")&&
  sb.includes("project-row-cap")&&sb.includes("project-row-updated")&&
  sb.includes("project-row-chevron")&&sb.includes('"Max cap"')&&
  sb.includes('"Updated"'));
ok("rows hairline inside one table surface, no card shadow",
  css.includes("html body .project-table{width:100%;max-width:none!important;display:flex!important")&&
  css.includes("border-bottom:1px solid var(--line);background:transparent")&&
  css.includes(".box,.card,.project-card,.stat,.split-panel,.bento-card{background:var(--color-surface);border:var(--hairline);border-radius:var(--radius-md);box-shadow:none}"));
ok("KPI 4 equal",css.includes(".profile-stats{grid-template-columns:repeat(4,1fr)"));
ok("submission rows 48px hairline",
  css.includes("--row-h:48px")&&css.includes(".sb-report,.sb-admin-row{min-height:var(--row-h)"));
ok("states hover focus disabled",
  css.includes("button:disabled")&&css.includes(":focus-visible{border-radius:6px;outline:2px solid"));
ok("radius 10/14 pill uniform",
  css.includes("--radius-sm:10px")&&css.includes("--radius-md:14px")&&
  css.includes("--radius-pill:999px"));
ok("design doc: one system, no version layers",
  design.includes("One stylesheet, one system")&&
  design.includes("No version")&&design.includes("rank placeholders"));
ok("frontend == docs css",css===fs.readFileSync("docs/styles.css","utf8"));
ok("frontend == docs index",html===fs.readFileSync("docs/index.html","utf8"));
ok("frontend == docs app",sb===fs.readFileSync("docs/supabase-app.js","utf8"));
console.log(`program-list-layout: ${pass} PASS, ${fail} FAIL`);
process.exit(fail?1:0);
