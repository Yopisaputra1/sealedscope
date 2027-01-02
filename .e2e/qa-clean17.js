// clean17 local QA: home 390 + settings-api 390 (hunter dummy),
// pill computed styles + MFA QR hidden probe. Local only.
const fs=require('fs'),http=require('http'),path=require('path');
const {chromium}=require('./pw/node_modules/playwright-core');
const root='/home/hatch/workspace/sealedscope/frontend';
const outDir='/home/hatch/workspace/sealedscope/.e2e/shots-clean17';
fs.mkdirSync(outDir,{recursive:true});
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'};
const srv=http.createServer((req,res)=>{let p=decodeURIComponent(req.url.split('?')[0]);if(p==='/')p='/index.html';
 const f=path.join(root,p);if(!f.startsWith(root)||!fs.existsSync(f)||fs.statSync(f).isDirectory()){res.writeHead(404);return res.end('nf');}
 res.writeHead(200,{'Content-Type':mime[path.extname(f)]||'application/octet-stream'});fs.createReadStream(f).pipe(res);});
const creds=JSON.parse(fs.readFileSync('/home/hatch/workspace/sealedscope/.e2e/creds.json','utf8'));
async function wire(ctx){
 await ctx.route('**cdn.jsdelivr.net/**',r=>{const u=r.request().url();
  r.fulfill({path:u.includes('supabase')?'/home/hatch/workspace/sealedscope/.e2e/pw/node_modules/@supabase/supabase-js/dist/umd/supabase.js':'/home/hatch/workspace/sealedscope/.e2e/pw/node_modules/ethers/dist/ethers.umd.min.js',contentType:'text/javascript'});});
 await ctx.route(/supabase\.co|bnbchain\.org/,async r=>{try{const q=r.request();
  const resp=await fetch(q.url(),{method:q.method(),headers:q.headers(),body:['GET','HEAD'].includes(q.method())?undefined:q.postDataBuffer()});
  const buf=Buffer.from(await resp.arrayBuffer());const hd={};
  resp.headers.forEach((v,k)=>{if(!['content-encoding','content-length','transfer-encoding'].includes(k))hd[k]=v;});
  await r.fulfill({status:resp.status,headers:hd,body:buf});}catch(e){await r.abort();}});
}
(async()=>{
 await new Promise(r=>srv.listen(8771,r));
 const exe=fs.readdirSync('/home/hatch/workspace/sealedscope/.e2e/pw/chrome-headless-shell')
  .map(d=>`/home/hatch/workspace/sealedscope/.e2e/pw/chrome-headless-shell/${d}/chrome-headless-shell-linux64/chrome-headless-shell`)
  .find(p=>fs.existsSync(p));
 const proxy=(()=>{const u=new URL(process.env.https_proxy);return{server:u.protocol+'//'+u.host,username:decodeURIComponent(u.username),password:decodeURIComponent(u.password),bypass:'127.0.0.1,localhost'};})();
 const browser=await chromium.launch({executablePath:exe,proxy});
 const ctx=await browser.newContext({viewport:{width:390,height:844}});
 await wire(ctx); const page=await ctx.newPage();
 const errs=[];page.on('pageerror',e=>errs.push(e.message.slice(0,140)));
 await page.goto('http://127.0.0.1:8771/#/home',{waitUntil:'domcontentloaded'}).catch(()=>{});
 await page.waitForTimeout(2200);
 await page.screenshot({path:path.join(outDir,'home-390.png'),fullPage:true});
 console.log('home overflowX=',await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth));
 await page.goto('http://127.0.0.1:8771/#/login',{waitUntil:'domcontentloaded'}).catch(()=>{});
 await page.waitForTimeout(1800);
 await page.fill('#sbEmail',creds.researcher.email);
 await page.fill('#sbPassword',creds.researcher.password);
 await page.click('#sbSignIn'); await page.waitForTimeout(5000);
 console.log('auth=',await page.evaluate(()=>document.body.dataset.auth),'hash=',await page.evaluate(()=>location.hash));
 await page.goto('http://127.0.0.1:8771/#/settings',{waitUntil:'domcontentloaded'}).catch(()=>{});
 await page.waitForTimeout(1500);
 await page.click('[data-settings-section="sbApiBlock"]');
 await page.waitForTimeout(700);
 const probe=await page.evaluate(()=>{
  const pills=[...document.querySelectorAll('.settings-nav a')].map(a=>{
   const s=getComputedStyle(a);return{text:a.textContent.trim(),on:a.classList.contains('on'),
    color:s.color,bg:s.backgroundColor,underline:s.textDecorationLine,h:Math.round(a.getBoundingClientRect().height)};});
  const qr=document.getElementById('sbMfaQr');
  const broken=[...document.images].filter(i=>i.complete&&i.naturalWidth===0&&getComputedStyle(i).display!=='none').map(i=>i.id||i.alt);
  return{pills,qr:{hidden:qr.hidden,src:qr.getAttribute('src'),display:getComputedStyle(qr).display},
   brokenVisible:broken,overflowX:document.documentElement.scrollWidth-innerWidth,
   apiVisible:!!document.querySelector('[data-panel="sbApiBlock"]:not([hidden])')};});
 console.log(JSON.stringify(probe,null,1));
 await page.screenshot({path:path.join(outDir,'settings-api-390.png'),fullPage:true});
 console.log('pageerrors:',JSON.stringify(errs.slice(0,6)));
 await browser.close(); srv.close();
})();
