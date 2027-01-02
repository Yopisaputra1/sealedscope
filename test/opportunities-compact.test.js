const fs=require("fs"),path=require("path");
const D=require("../frontend/dashboard.js");
let pass=0,fail=0;
const ok=(c,m)=>{c?pass++:(fail++,console.log("FAIL",m));};
const base={status:"active",submissions_open:true,vault_address:"0x1",safe_harbor:"yes",sla_days:7,tier_caps:[0,100,500,2000,10000]};
const mk=(o)=>Object.assign({},base,o);
// 0 projects: no controls; 1 project: search/sort/view only (clean16)
ok(!D.facetVisibility([]).controls,"empty no controls");
const v1=D.facetVisibility([mk({id:"1"})],new Set());
ok(v1.controls&&!v1.anyFacet&&!Object.values(v1.chips).some(Boolean),"one project: controls, no facets/chips (clean16)");
// uniform list: search only, zero "any" facets, zero chips
const uni=[mk({id:"1",slug:"a"}),mk({id:"2",slug:"b"}),mk({id:"3",slug:"c"})];
const vu=D.facetVisibility(uni,new Set());
ok(vu.controls&&!vu.anyFacet,"uniform: no facet row");
ok(!Object.values(vu.facets).some(Boolean),"uniform: all facets hidden");
ok(!Object.values(vu.chips).some(Boolean),"uniform: all chips hidden");
// real variation: only splitting facets/chips appear
const mix=[mk({id:"1",slug:"a"}),
  mk({id:"2",slug:"b",submissions_open:false,vault_address:null,safe_harbor:"",sla_days:14,tier_caps:[0,10,50,100,500]})];
const vm=D.facetVisibility(mix,new Set(["a"]));
ok(vm.anyFacet&&Object.values(vm.facets).every(Boolean),"mixed: facets split");
ok(vm.chips.all&&vm.chips.watching&&vm.facets.submissions&&vm.facets.vault,"mixed: watching chip + open/vault facets once");
// partial variation: only that facet, others stay hidden
const vp=D.facetVisibility([mk({id:"1"}),mk({id:"2",vault_address:null})],new Set());
ok(vp.facets.vault&&!vp.facets.submissions&&!vp.facets.safeHarbor&&!vp.facets.minCap&&!vp.facets.maxSla,"partial: only vault facet");
ok(!vp.chips.all&&!vp.chips.watching,"partial: vault facet only, no duplicate chip");
// cap facet needs a threshold that separates, not just different caps
const vc=D.facetVisibility([mk({id:"1",tier_caps:[0,0,0,0,600]}),mk({id:"2",tier_caps:[0,0,0,0,900]})],new Set());
ok(!vc.facets.minCap,"caps 600 vs 900: no threshold splits, facet hidden");
// wiring + no-flash + compact cards
const html=fs.readFileSync(path.join(__dirname,"../frontend/index.html"),"utf8");
const app=fs.readFileSync(path.join(__dirname,"../frontend/supabase-app.js"),"utf8");
const css=fs.readFileSync(path.join(__dirname,"../frontend/styles.css"),"utf8");
for(const id of ["sbProjectControls","sbProjectFilters","sbProjectFacets"])
  ok(html.includes(`id="${id}" hidden`),"no any-flash "+id);
ok(app.includes("facetVisibility(projects,watchlist())"),"visibility wired");
ok(app.includes("if(c.hidden)c.value=\"\""),"hidden facet resets");
ok(app.includes("facetRow.hidden=!vis.controls||!vis.anyFacet"),"facet row gated");
ok(css.includes("html body .project-card{height:100%;padding:16px 18px;width:100%"),"card padding 16/18 wins cascade");
ok(css.includes(".project-card-desc{-webkit-line-clamp:3}")&&css.includes("html body .project-card-desc,html body .project-card-scope{max-width:none!important"),"desc clamp 3, wraps anywhere");
ok(css.includes("grid-template-columns:repeat(3,1fr)"),"dense grid");
ok(css.includes("letter-spacing:.02em;width:34px"),"small avatar");
console.log(`opportunities-compact ${pass} PASS ${fail} FAIL`);
process.exit(fail?1:0);
