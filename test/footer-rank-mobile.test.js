// Footer order, full-shell grid, compact Home/How, wide Privacy,
// readable disabled Verify copy, rank placeholders, mobile nav.
const fs=require("fs"),path=require("path");
const root=path.join(__dirname,"..");let pass=0,fail=0;
const ok=(c,m)=>{if(c)pass++;else{fail++;console.log("FAIL",m);}};
for(const dir of["frontend","docs"]){
 const read=f=>fs.readFileSync(path.join(root,dir,f),"utf8");
 const css=read("styles.css"),html=read("index.html"),privacy=read("privacy.html"),
       shell=read("shell.js"),sb=read("supabase-app.js");
 const v=css;
 ok(css.includes("5. Responsive")&&!css.includes("SHELL v"),dir+": consolidated CSS, no version layers");
 ok(v.includes(".footer-brand{order:1}")&&v.includes(".footer-brand .brand{order:1}")&&
    v.includes(".footer-brand>span{order:2}"),dir+": footer logo order");
 ok(v.includes(".project-feed:has(>.project-card:only-child)")&&
    v.includes("grid-template-columns:minmax(0,1fr)")&&
    v.includes(".project-card-scope")&&v.includes("overflow-wrap:anywhere"),
    dir+": opp grid full + scope wrap");
 ok(v.includes("#home-summary{gap:10px")&&
    !v.includes(".split-panel") && v.includes(".ti-journey-track"),
    dir+": home cards compact");
 ok(v.includes("#how-page{margin-top:12px")&&
    v.includes("#how-page details.fold{margin:0")&&
    v.includes("#sbFaqStatus:empty{display:none}"),
    dir+": how gap/FAQ compact");
 ok(v.includes('body[data-page="privacy"] .card ul.note')&&
    v.includes("max-width:none!important"),dir+": privacy column wide");
 ok(v.includes("#rcCopyLink:disabled{opacity:1;")&&
    shell.includes("Copy share link — verify first"),
    dir+": verify disabled readable");
 ok(!sb.includes("lb-rank-placeholders")&&!sb.includes("Open rank #1")&&
    !v.includes(".lb-rank-placeholders"),dir+": leaderboard placeholder ranks gone (clean15)");
 ok(html.includes("styles.css?v=20270102-clean")&&
    privacy.includes("styles.css?v=20270102-clean")&&
    html.includes("shell.js?v=20270102-clean"),dir+": cache-bust clean");
 ok(v.includes("@media(max-width:899px)")&&
    v.includes("env(safe-area-inset-bottom)")&&
    v.includes('signed-out"]:not([data-detail="1"]):not([data-page="login"])')&&
    v.includes("@media(min-width:641px) and (max-width:899px)")&&
    v.includes("html body .bottom-nav{display:none}")&&
    v.includes(".project-mobile-cta{position:sticky")&&
    v.includes("min-height:44px"),dir+": mobile 320-430 all POV");
}
const design=fs.readFileSync(path.join(root,"DESIGN.md"),"utf8");
ok(design.includes("rank placeholders"),"DESIGN rank placeholders note");
console.log(`footer-rank-mobile: ${pass} PASS, ${fail} FAIL`);
process.exit(fail?1:0);
