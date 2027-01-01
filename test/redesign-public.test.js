// Redesign publik ala Immunefi (Salsa lead + Villain co-lead):
// header gelap padat, split Hunter/Triager + envelope klik +
// X-ray slider + proof theatre di atas fold, Opportunities
// list-first kartu kecil filter berguna, detail tab
// Info/Scope/Rewards/Rules caps Rewards saja, leaderboard satu
// board, duplikat onboarding/caps/proof/CTA/guide dibuang.
const fs=require("fs"),path=require("path"),assert=require("assert");
const root=path.join(__dirname,"..");
const html=fs.readFileSync(path.join(root,"frontend/index.html"),"utf8");
const css=fs.readFileSync(path.join(root,"frontend/styles.css"),"utf8");
const app=fs.readFileSync(path.join(root,"frontend/supabase-app.js"),"utf8");
const pages=fs.readFileSync(path.join(root,"frontend/pages.js"),"utf8");
const T=require("../frontend/trio-ideas.js");
let n=0;const ok=(c,m)=>{assert.ok(c,m);n++;};
const count=(h,s)=>h.split(s).length-1;
const home=html.slice(html.indexOf('id="home-summary"'),html.indexOf('id="leaderboard-page"'));
// split hero + envelope + xray, no caps/audience/lens duplicates
ok(home.includes('class="split-hero"')&&home.includes("split-hunter")&&home.includes("split-triager"),"split hero");
ok(home.includes('id="tiJourney"')&&!home.includes('id="tiXray"'),"envelope only, xray cut");
ok(!home.includes("caps-strip")&&!home.includes("tiLens")&&!home.includes("box audience"),"home dup gone");
ok(count(home,'class="cta-primary"')===1&&count(home,'href="#/signup"')===1,"one CTA pair");
// proof theatre once, home only
ok(html.includes('class="proof-theatre"')&&count(html,"proof-theatre")===1,"proof theatre once");
ok(pages.includes('"proof-bar": ["home"]'),"proof home only");
ok(!pages.includes('"onboarding-section": ["how"'),"onboarding not on how");
// xray never opens ask+tier together
for(const p of [0,25,50,75,100]){const x=T.privacyXray(p);
  ok(!(/400/.test(x.ask)&&/blind/.test(x.tier)),"xray sealed pair "+p);}
ok(T.privacyXray(0).side==="hunter"&&T.privacyXray(100).side==="triager"&&T.privacyXray(50).side==="sealed","xray sides");
// detail tabs + caps Rewards only
for(const tab of ['["information","Info"]','["scope","Scope"]','["rewards","Rewards"]','["rules","Rules"]'])
  ok(app.includes(tab),"tab "+tab);
ok(!app.includes('"resources","Resources"'),"resources tab merged");
ok(!app.includes("Highest reward cap")&&!app.includes("Caps live in the Rewards tab"),"aside no caps");
ok(!app.includes('el("span","tier-chips")'),"card tier chips gone");
// opportunities list-first + guide fold gone
ok(app.includes('let projectView = "table"'),"table default");
ok(!html.includes("guide-fold")&&!html.includes("How to read a card"),"guide dup gone");
// leaderboard satu board
ok(count(html,'id="sbLeaderboard"')===1&&!html.includes('id="sbHallOfFame"'),"one board");
// css redesign system
for(const c of [".split-hero",".proof-theatre",".xray-grid","max-width:1180px",".mode-bar{margin:0 -24px"])
  ok(css.includes(c),"css "+c);
console.log(`redesign-public: ${n} PASS, 0 FAIL`);
