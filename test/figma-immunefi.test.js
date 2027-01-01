// Figma/Immunefi v2 patterns: header, hero, container, toolbar,
// program hairline rows, KPI, dense submission rows, states.
const fs=require("fs");
const css=fs.readFileSync("frontend/styles.css","utf8");
const html=fs.readFileSync("frontend/index.html","utf8");
const sb=fs.readFileSync("frontend/supabase-app.js","utf8");
const design=fs.readFileSync("DESIGN.md","utf8");
let pass=0,fail=0;
const ok=(name,cond)=>{cond?pass++:(fail++,console.log("FAIL",name));};
const v2=css.slice(css.indexOf("DESIGN SYSTEM v2"));
ok("v2 layer exists",v2.length>1000);
ok("container 1200 pad 32 section 56",
  v2.includes("--container:1200px")&&v2.includes("--pad-page:32px")&&
  v2.includes("--section-y:56px"));
ok("tablet 24 mobile 16 padding",
  v2.includes("--pad-page:24px")&&v2.includes("--pad-page:16px"));
ok("palette navy charcoal slate teal lime amber red",
  ["--c-navy-950","--c-charcoal-850","--c-slate-700","--c-teal-400",
   "--c-lime-400","--c-amber-400","--c-red-400"].every(t=>v2.includes(t)));
ok("tabular numbers",v2.includes("font-variant-numeric:tabular-nums"));
ok("header thin nav center",v2.includes("--header-h:56px")&&
  v2.includes(".page-nav{flex:1;justify-content:center"));
ok("hero black centered home",
  v2.includes('body[data-page="home"] .hero{max-width:840px;margin-inline:auto')&&
  v2.includes("text-align:center"));
ok("toolbar search+Filters pill",
  html.includes('id="sbProjectFiltersBtn"')&&html.includes(">Filters</button>")&&
  v2.includes(".filters-btn{min-height:44px"));
ok("filters toggle wired + aria",
  sb.includes("projectFiltersOpen")&&sb.includes("sbProjectFiltersBtn")&&
  html.includes('aria-expanded="false"'));
ok("facet rows behind Filters",
  sb.includes("filtersShown=projectFiltersOpen||anyFacet"));
ok("program row hairline logo40 cap updated chevron",
  v2.includes("grid-template-columns:40px minmax(0,1fr) auto auto 20px")&&
  v2.includes(".project-row .project-avatar{width:40px;height:40px")&&
  sb.includes("project-row-cap")&&sb.includes("project-row-updated")&&
  sb.includes("project-row-chevron")&&sb.includes('"Max cap"')&&
  sb.includes('"Updated"'));
ok("rows not floating cards",
  v2.includes(".project-table{border:0;border-top:1px solid")&&
  v2.includes("--shadow-card:none"));
ok("KPI 4 equal",v2.includes(".profile-stats{grid-template-columns:repeat(4,1fr)"));
ok("submission rows 48px hairline",
  v2.includes("--row-h:48px")&&v2.includes(".sb-report,.sb-admin-row{min-height:var(--row-h)"));
ok("states hover focus disabled",
  v2.includes("button:disabled")&&v2.includes(":focus-visible{outline:2px solid"));
ok("radius 8/12 pill uniform",
  v2.includes("--radius-sm:8px")&&v2.includes("--radius-md:12px"));
ok("design doc v2 + canva deck only",
  design.includes("v2 patterns")&&design.includes("Canva is for deck/brand, not dashboard"));
ok("frontend == docs css",css===fs.readFileSync("docs/styles.css","utf8"));
ok("frontend == docs index",html===fs.readFileSync("docs/index.html","utf8"));
ok("frontend == docs app",sb===fs.readFileSync("docs/supabase-app.js","utf8"));
console.log(`figma-immunefi: ${pass} PASS, ${fail} FAIL`);
process.exit(fail?1:0);
