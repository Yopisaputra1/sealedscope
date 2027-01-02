// Mobile cards, hamburger nav, dedupe, compact gaps.
const fs=require("fs"),path=require("path"),root=path.join(__dirname,"..");
const read=f=>fs.readFileSync(path.join(root,f),"utf8");
const html=read("frontend/index.html"),css=read("frontend/styles.css"),
 sb=read("frontend/supabase-app.js"),pages=read("frontend/pages.js"),
 trio=read("frontend/trio-ideas.js");
let n=0;const ok=(c,m)=>{if(!c){console.log("FAIL",m);process.exitCode=1}else n++};
ok(html.includes('id="navToggle"')&&html.includes('id="pageNav"')&&pages.includes("nav-open"),"hamburger nav");
ok(css.includes("grid-template-areas:\"avatar who chevron\"")&&css.includes(".project-table-head{display:none}"),"opp mobile card, head hidden");
ok(sb.includes('el("small",null,"Updated ")')&&css.includes(".project-row-updated{display:block"),"name+date visible mobile");
ok(sb.includes("projects.length<4")&&!sb.includes('" open project"'),"stats/open dedupe");
ok(!sb.includes('"Score", "Points"')&&sb.includes("rank-points"),"score/points dedupe");
ok(css.includes(".chat-thread:empty::after")&&css.includes(".project-tab-panel{padding:14px"),"chat/tab gap compact");
ok(css.includes(".scope-target{overflow-wrap:anywhere;word-break:normal"),"scope no broken words");
ok(sb.includes("smaller of the sealed ask and the tier cap"),"rewards sentence fixed");
ok(css.includes(".pw-row{align-items:stretch;grid-template-columns:minmax(0,1fr) auto;gap:8px;position:relative;display:block}")&&css.includes(".pw-row button{position:absolute;right:6px;top:50%")&&css.includes(".pw-row input{min-width:0;width:100%;padding-right:72px}"),"login Show inside field");
ok(!trio.includes("renderLens")&&!html.includes("proof-links")&&html.split('id="proof-section"').length-1===1,"orphan lens render removed, proof once");
ok(!html.includes("<b>Pick your role.</b>")&&css.includes('body[data-page="signup"] #sbGateNote'),"signup intro once");
ok(html.includes("footer-links")&&css.includes("footer{border-top:1px solid var(--line);line-height:1.7;display:flex"),"footer compact");
ok(css.includes("@media(max-width:640px)")&&css.includes(".chat-form{flex-direction:column}"),"mobile all POV");
for(const f of["index.html","styles.css","pages.js","supabase-app.js","trio-ideas.js"])
 ok(read("frontend/"+f)===read("docs/"+f),"mirror "+f);
console.log(`mobile-cards-dedupe: ${n} PASS`);
