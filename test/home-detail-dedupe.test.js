// Public home/detail: split Hunter/Triager + envelope journey +
// proof theatre above the fold, Opportunities list-first, detail
// tabs Info/Scope/Rewards/Rules with caps in Rewards only, one
// leaderboard board, duplicates removed.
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
ok(!home.includes("split-hero")&&!home.includes("split-hunter")&&!home.includes("split-triager"),"split duplicate gone, journey only");
ok(home.includes('id="tiJourney"')&&!home.includes('id="tiXray"'),"envelope only, xray cut");
ok(!home.includes("caps-strip")&&!home.includes("tiLens")&&!home.includes("box audience"),"home dup gone");
ok(count(home,'class="cta-primary"')===1&&count(home,'href="#/signup"')===1,"one CTA pair");
// proof theatre once, home only
ok(!html.includes("proof-theatre")&&count(html,'id="proof-section"')===1,"proof detail once in How");
ok(!pages.includes("proof-bar")&&pages.includes('"proof-section": ["how"]'),"proof How only");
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
// css: split/proof surfaces on the 1360 shell, mode chip
for(const c of [".ti-journey-track","--shell-max:1360px",
  "html body .wrap{width:min(var(--shell-max),100%)",
  "html body .mode-bar{display:inline-flex;width:fit-content;max-width:100%"])
  ok(css.includes(c),"css "+c);
console.log(`home-detail-dedupe: ${n} PASS, 0 FAIL`);
