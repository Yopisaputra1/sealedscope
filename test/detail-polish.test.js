// Smallest-detail pass: scroll/404/title, auditor entry, signup
// terms, wallet copy, caps/dates, scope prose, chat gating.
const fs=require("fs"),assert=require("assert");
const read=p=>fs.readFileSync(p,"utf8");
const html=read("frontend/index.html"),sb=read("frontend/supabase-app.js"),
 pages=read("frontend/pages.js"),css=read("frontend/styles.css"),
 priv=read("frontend/privacy.html"),ux=read("frontend/ux-batch.js");
const D=require("../frontend/dashboard.js");
let n=0; const ok=(c,m)=>{assert(c,m);n++;};
// scroll + 404 + tab title (prior batch, locked in)
ok(pages.includes("scrollRestoration")&&pages.includes("scrollTo(0, 0)"),"scroll reset");
ok(pages.includes("404 — page not found.")&&sb.includes("404 — project not found."),"404 route+slug");
ok(sb.includes('pr.name+" — SealedScope"'),"detail tab title = project");
// reload flash
ok(html.includes('dataset.auth="pending"')&&css.includes('html[data-auth="pending"] .page-nav')
 &&pages.includes('dataset.auth = "known"'),"no nav/signin flash on reload");
// Auditor entry point without nav clutter
ok(html.includes('href="#/auditor">Auditor (wallet only)'),"auditor footer link");
// signup terms + resend status beside button
ok(html.includes('privacy.html#terms')&&priv.includes('id="terms"'),"terms link+anchor");
ok(html.includes('id="sbVerifyStatus"')&&sb.includes("sayVerify"),"resend status local");
// wallet copy says testnet
ok(html.includes("Connect wallet (testnet)"),"wallet testnet copy");
// Privacy nav matches main; gmail not printed
ok(!priv.includes('class="on" aria-current="page">Privacy'),"privacy nav consistent");
ok(!priv.includes(">saputrayopi007@gmail.com<"),"gmail address not printed");
// caps labelled incl cap0; dates one format
ok(!html.includes("caps-strip"),"caps only in Rewards tab");
ok(sb.includes('"Reject","Low","Medium","High","Critical"'),"capsText tier labels");
ok(D.fmtDate("2027-01-01")==="1 Jan 2027"&&D.fmtDate("junk")===null,"date format");
// Partial explained; no LIVE/testnet mix
ok(D.projectHealth({status:"active",vault_address:"0x1"}).label==="Partially ready","partial label");
ok(!html.includes("example program is live")&&!ux.includes("See live projects"),"no live/testnet mix");
// pill wrap
ok(css.includes(".pill,.badge,.tier-chip,.project-status{white-space:nowrap}"),"pill nowrap");
// scope prose not shattered by semicolons; target lists still split
ok(D.scopeTargets("Vault contract; oracle feed must not be manipulated by anyone at all.","").length===1,"scope prose intact");
ok(D.scopeTargets("https://a.example; https://b.example","").length===2,"scope target list splits");
// filters hidden with <=1 project; leaderboard controls hidden empty
ok(sb.includes("facetVisibility(projects,watchlist())")&&sb.includes("ctl.hidden=!vis.controls"),"filter chrome hidden 1 project");
ok(sb.includes("controls.hidden = !leaderboardRows.length"),"leaderboard controls hidden empty");
// CTA login + submit 0/5 lock (prior batch)
ok(sb.includes("seed.hidden=!!me"),"seed CTA hidden signed-in");
ok(sb.includes("Submit panel stays locked until checklist complete"),"submit 0/5 locked");
// chat Send disabled until text
ok(sb.includes("b.disabled=!i.value.trim()"),"chat send disabled empty");
// onboarding preview removed from role pages
ok(!ux.toLowerCase().includes("onboarding"),"no onboarding preview in ux-batch");
console.log("detail-polish:",n,"PASS");
