const fs=require("fs"),path=require("path");
const D=require("../frontend/dashboard.js");
let pass=0,fail=0;
const ok=(c,m)=>{c?pass++:(fail++,console.log("FAIL",m));};
const projects=[
 {id:"1",slug:"a",name:"Alpha",scope:"Vault.withdraw()\nhttps://app.example.com",out_of_scope:"https://blog.example.com",description:"vault",status:"active",submissions_open:true,vault_address:"0x"+"1".repeat(40),auditor_address:"0x"+"2".repeat(40),safe_harbor:"yes",sla_days:3,tier_caps:[0,100,500,2000,10000],created_at:"2027-01-01"},
 {id:"2",slug:"b",name:"Beta",scope:"Token.sol",out_of_scope:"",description:"token",status:"active",submissions_open:false,vault_address:null,auditor_address:null,safe_harbor:"",sla_days:14,tier_caps:[0,10,50,100,500],created_at:"2026-12-01"}];
// rich filters
ok(D.filterProjects(projects,{submissions:"open"}).length===1,"open filter");
ok(D.filterProjects(projects,{vault:"pending"})[0].name==="Beta","vault pending");
ok(D.filterProjects(projects,{safeHarbor:"yes"}).length===1,"safe harbor");
ok(D.filterProjects(projects,{minCap:1000}).length===1,"min cap");
ok(D.filterProjects(projects,{maxSla:7}).length===1,"max sla");
ok(D.filterProjects(projects,{sort:"sla"})[0].name==="Alpha","sla sort");
ok(D.filterProjects(projects,{sort:"newest"})[0].name==="Alpha","newest sort");
ok(D.filterProjects(projects,{query:"withdraw"}).length===1,"scope search");
// health public facts only
const h=D.projectHealth(projects[0]);
ok(h.done===5&&h.label==="Ready","health ready");
ok(D.projectHealth(projects[1]).label==="Setup needed","health setup");
ok(!JSON.stringify(h).match(/amount|ask|claim|report_count/i),"health no amounts/counts");
// scope target table
const t=D.scopeTargets(projects[0].scope,projects[0].out_of_scope);
ok(t.length===3&&t[0].type==="Function"&&t[1].type==="URL"&&t[2].kind==="out","scope targets");
ok(D.scopeTargets("0x"+"a".repeat(40),"")[0].type==="Contract","contract target");
// checklist
ok(D.SUBMIT_CHECKLIST.length===5,"checklist items");
ok(D.checklistProgress([1,1,1,1,1]).complete,"checklist complete");
ok(!D.checklistProgress([1,1,0,0,0]).complete,"checklist incomplete");
// leaderboard sort keeps rank, points only
const rows=[{pseudonym:"x",reputation_points:20,reports_valid:2,accepted_ratio:.5},
 {pseudonym:"y",reputation_points:10,reports_valid:5,accepted_ratio:.9}];
ok(D.sortLeaderboard(rows,"valid")[0].row.pseudonym==="y","lb valid sort");
ok(D.sortLeaderboard(rows,"valid")[0].rank===2,"lb rank preserved");
ok(D.sortLeaderboard(rows,"accepted")[0].row.pseudonym==="y","lb accepted sort");
// --- negative privacy: rejected Immunefi openness must not exist ---
const html=fs.readFileSync(path.join(__dirname,"../frontend/index.html"),"utf8");
const app=fs.readFileSync(path.join(__dirname,"../frontend/supabase-app.js"),"utf8");
const dash=fs.readFileSync(path.join(__dirname,"../frontend/dashboard.js"),"utf8");
for(const id of ["sbFilterSubmissions","sbFilterVault","sbFilterSafeHarbor","sbFilterMinCap","sbFilterMaxSla","sbViewGrid","sbViewTable","sbLeaderboardSort"])
  ok(html.includes('id="'+id+'"'),"control "+id);
for(const tab of ["Information","Scope","Resources","Rewards","Rules","Chat","Submit"])
  ok(app.includes('"'+tab+'"'),"tab "+tab);
ok(app.includes("Complete checklist to submit"),"checklist gates CTA");
ok(app.includes("Triage & disclosure process"),"process timeline");
ok(app.includes("first valid root cause wins"),"duplicate first-valid");
// no public amount/earned/disclosed-report surfaces
ok(!/total (paid|earned)|paid out|top earner/i.test(html.replace(/no payout totals[^<]*/i,"")),"no earned totals copy");
ok(!app.includes("disclosed_reports")&&!html.includes("Disclosed reports"),"no disclosed reports surface");
ok(!/negotiat/i.test(html),"no ask negotiation");
// table/leaderboard renderers must not read ask/tier/claim amount fields
const tableChunk=app.slice(app.indexOf('projectView==="table"'),app.indexOf('} else shown.forEach'));
ok(!/ask|claim|tier(?!_caps)/i.test(tableChunk.replace(/tier_caps/g,"")),"table no ask/claim/tier");
const lbChunk=app.slice(app.indexOf("function renderLeaderboard"),app.indexOf("async function loadProjects"));
ok(!/ask_amount|claim_amount|severity/i.test(lbChunk),"leaderboard no sealed fields");
ok(!dash.includes("ask_amount")&&!dash.includes("claim_amount"),"helpers no sealed amounts");
console.log(`immunefi-patterns: ${pass} PASS, ${fail} FAIL`);
process.exit(fail?1:0);
