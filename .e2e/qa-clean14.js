// Local screenshot QA: public routes + logged-in roles at 320/390/768/1920.
// Serves frontend/ locally; Supabase/BSC calls go through the proxy like
// ui-login-test.js. Dummy creds stay in .e2e/creds.json, never printed.
const fs = require('fs'), http = require('http'), path = require('path');
const { chromium } = require('./pw/node_modules/playwright-core');
const root = '/home/hatch/workspace/sealedscope/frontend';
const outDir = '/home/hatch/workspace/sealedscope/.e2e/shots-clean14';
fs.mkdirSync(outDir, { recursive: true });
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const srv = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('nf'); }
  res.writeHead(200, { 'Content-Type': mime[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
const creds = JSON.parse(fs.readFileSync('/home/hatch/workspace/sealedscope/.e2e/creds.json', 'utf8'));
const WIDTHS = [[320, 568], [390, 844], [768, 1024], [1920, 1080]];
const PUBLIC = [
  ['home', '/#/home'], ['projects', '/#/projects'],
  ['detail', '/#/projects/sealedscope-example'], ['how', '/#/how'],
  ['leaderboard', '/#/leaderboard'], ['receipt', '/#/receipt'],
  ['login', '/#/login'], ['signup', '/#/signup'],
  ['auditor', '/#/auditor'], ['privacy', '/privacy.html'],
];
const ROLES = [['hunter', 'researcher', '/#/researcher'], ['triager', 'admin', '/#/admin'], ['owner', 'program', '/#/program']];
const results = [];

async function wire(ctx) {
  await ctx.route('**yopisaputra1.github.io/**', async r => {
    try { const resp = await fetch(r.request().url()); const buf = Buffer.from(await resp.arrayBuffer());
      const ct = resp.headers.get('content-type') || 'text/html';
      await r.fulfill({ status: resp.status, headers: { 'Content-Type': ct }, body: buf });
    } catch (e) { await r.abort(); }
  });
  await ctx.route('**cdn.jsdelivr.net/**', r => {
    const u = r.request().url();
    const f = u.includes('supabase')
      ? '/home/hatch/workspace/sealedscope/.e2e/pw/node_modules/@supabase/supabase-js/dist/umd/supabase.js'
      : '/home/hatch/workspace/sealedscope/.e2e/pw/node_modules/ethers/dist/ethers.umd.min.js';
    r.fulfill({ path: f, contentType: 'text/javascript' });
  });
  await ctx.route(/supabase\.co|bnbchain\.org/, async r => {
    try {
      const q = r.request();
      const resp = await fetch(q.url(), { method: q.method(), headers: q.headers(), body: ['GET', 'HEAD'].includes(q.method()) ? undefined : q.postDataBuffer() });
      const buf = Buffer.from(await resp.arrayBuffer()); const hd = {};
      resp.headers.forEach((v, k) => { if (!['content-encoding', 'content-length', 'transfer-encoding'].includes(k)) hd[k] = v; });
      await r.fulfill({ status: resp.status, headers: hd, body: buf });
    } catch (e) { await r.abort(); }
  });
}

async function metrics(page) {
  return page.evaluate(() => {
    const vis = e => !!(e && e.offsetParent !== null && getComputedStyle(e).visibility !== 'hidden');
    const q = s => [...document.querySelectorAll(s)];
    const overflowEls = q('body *').filter(e => {
      const r = e.getBoundingClientRect();
      if (!(r.width > 0 && (r.right > innerWidth + 1 || r.left < -1))) return false;
      if (getComputedStyle(e).position === 'fixed') return false;
      for (let a = e.parentElement; a; a = a.parentElement) {
        const ox = getComputedStyle(a).overflowX;
        if (ox === 'auto' || ox === 'scroll') return false;
      }
      return true;
    }).slice(0, 5).map(e => `${e.tagName.toLowerCase()}.${(e.className || '').toString().split(' ')[0]} right=${Math.round(e.getBoundingClientRect().right)}`);
    return {
      hash: location.hash, auth: document.body.dataset.auth || null, role: document.body.dataset.role || null,
      page: document.body.dataset.page || null,
      overflowX: document.documentElement.scrollWidth - innerWidth,
      headerH: Math.round((document.querySelector('.topbar') || {}).getBoundingClientRect?.().height || 0),
      pageNavLinks: q('.page-nav a').filter(vis).length,
      bottomNav: (()=>{const n=document.querySelector('.bottom-nav');return !!n&&getComputedStyle(n).display!=='none';})(),
      hamburger: vis(document.querySelector('.nav-toggle')),
      signIn: vis(document.querySelector('.header-signin')),
      avatar: vis(document.querySelector('#sbAvatarBtn')),
      bell: vis(document.querySelector('#sbNotifBell')),
      h1: (q('h1').filter(vis)[0] || {}).innerText?.trim().slice(0, 70) || null,
      textLen: document.body.innerText.trim().length,
      overflowEls,
      wsTab: document.body.dataset.wsTab || null,
      wsTabs: q('.ws-tab').filter(vis).map(e => e.textContent.trim()),
      panes: q('.ws-pane').filter(vis).map(e => e.id),
      pageH: document.documentElement.scrollHeight,
      headerCreate: vis(document.querySelector('.header-create')),
      settingsOn: [...document.querySelectorAll('[data-settings-section].on')].map(e => e.textContent.trim()),
      profilePct: (document.getElementById('sbProfileCompleteness') || {}).innerText?.trim().slice(0, 40) || null,
      fundInputs: q('.fund-amt').filter(vis).map(e => Math.round(e.getBoundingClientRect().width) + 'px:' + e.placeholder),
      wsTabAria: q('.ws-tab').filter(vis).map(e => e.id + '/' + e.getAttribute('aria-controls') + '/tab' + e.tabIndex),
      bottomNavPos: (() => { const n = document.querySelector('.bottom-nav');
        if (!n || getComputedStyle(n).display === 'none') return null;
        const r = n.getBoundingClientRect();
        const wrap = document.querySelector('.wrap');
        return { pos: getComputedStyle(n).position, h: Math.round(r.height),
          wrapPadB: wrap ? parseInt(getComputedStyle(wrap).paddingBottom) : null }; })(),
      logoClip: (() => { const l=document.querySelector('.topbar .logo'); return l ? l.scrollWidth>l.clientWidth+1 : null; })(),
      headerRight: Math.round((document.querySelector('.topbar')||{}).getBoundingClientRect?.().right||0),
      wrapRight: Math.round((document.querySelector('.wrap')||{}).getBoundingClientRect?.().right||0),
      wsTabClip: q('.ws-tab').filter(vis).some(e=>e.scrollWidth>e.clientWidth+1),
      projTabClip: q('.project-tab').filter(vis).some(e=>e.scrollWidth>e.clientWidth+1),
      checkGap: (() => { const r=document.querySelector('label.check-row'); if(!r||!vis(r)) return null;
        const i=r.querySelector('input'), t=r.querySelector('span'); if(!i||!t) return null;
        return Math.round(t.getBoundingClientRect().left-i.getBoundingClientRect().right); })(),
      dupTitle: !!document.getElementById('sbAppTitle'),
      dupHint: !!document.getElementById('sbHunterSubmitHint'),
    };
  });
}

async function shot(page, label, w, h, url) {
  await page.setViewportSize({ width: w, height: h });
  await page.goto('http://127.0.0.1:8769' + url, { waitUntil: 'domcontentloaded' }).catch(() => {});
  await page.waitForTimeout(2200);
  const m = await metrics(page);
  const file = `${label}-${w}.png`;
  await page.screenshot({ path: path.join(outDir, file), fullPage: true });
  results.push({ label, width: w, file, ...m });
  console.log(label, w, 'overflowX=' + m.overflowX, 'nav=' + m.pageNavLinks, 'bottom=' + m.bottomNav,
    'burger=' + m.hamburger, 'signin=' + m.signIn, 'auth=' + m.auth, 'role=' + m.role,
    m.overflowEls.length ? 'OVERFLOW-ELS ' + m.overflowEls.join(' | ') : '');
}

(async () => {
  await new Promise(r => srv.listen(8769, r));
  const exe = fs.readdirSync('/home/hatch/workspace/sealedscope/.e2e/pw/chrome-headless-shell')
    .map(d => `/home/hatch/workspace/sealedscope/.e2e/pw/chrome-headless-shell/${d}/chrome-headless-shell-linux64/chrome-headless-shell`)
    .find(p => fs.existsSync(p));
  const proxy = (() => { const u = new URL(process.env.https_proxy); return { server: u.protocol + '//' + u.host, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password), bypass: '127.0.0.1,localhost' }; })();
  const browser = await chromium.launch({ executablePath: exe, proxy });

  // Public
  {
    const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    await wire(ctx);
    const page = await ctx.newPage();
    const errs = []; page.on('pageerror', e => errs.push(e.message.slice(0, 140)));
    for (const [label, url] of PUBLIC)
      for (const [w, h] of WIDTHS) await shot(page, 'public-' + label, w, h, url);
    for (const [label, url] of [['home','/#/home'],['login','/#/login'],['signup','/#/signup'],['detail','/#/projects/sealedscope-example']]) {
      for (const [w,h] of [[320,568],[390,844]]) {
        await page.setViewportSize({width:w,height:h});
        await page.goto('http://127.0.0.1:8769'+url,{waitUntil:'domcontentloaded'}).catch(()=>{});
        await page.waitForTimeout(1800);
        await page.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));
        await page.waitForTimeout(400);
        const m=await metrics(page);
        const file=`viewport-${label}-${w}.png`;
        await page.screenshot({path:path.join(outDir,file)});
        results.push({label:'viewport-'+label,width:w,file,...m});
        console.log('viewport',label,w,'bottom='+m.bottomNav,'burger='+m.hamburger,'logoClip='+m.logoClip,'projTabClip='+m.projTabClip);
      }
    }
    console.log('public pageerrors:', JSON.stringify(errs.slice(0, 6)));
    await ctx.close();
  }

  // Logged-in roles (login once per role, resize+reload per width)
  for (const [label, key, route] of ROLES) {
    const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    await wire(ctx);
    const page = await ctx.newPage();
    const errs = []; page.on('pageerror', e => errs.push(e.message.slice(0, 140)));
    await page.goto('http://127.0.0.1:8769/#/login', { waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForTimeout(1800);
    await page.fill('#sbEmail', creds[key].email);
    await page.fill('#sbPassword', creds[key].password);
    await page.click('#sbSignIn');
    await page.waitForTimeout(5000);
    console.log(label, 'after-login hash=', await page.evaluate(() => location.hash),
      'auth=', await page.evaluate(() => document.body.dataset.auth));
    for (const [w, h] of WIDTHS) await shot(page, label, w, h, route);
    for (const [w, h] of WIDTHS) await shot(page, label + '-settings', w, h, '/#/settings');
    // Workspace tabs + settings API panel at mobile + desktop.
    for (const [w, h] of [[390, 844], [1920, 1080]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto('http://127.0.0.1:8769' + route, { waitUntil: 'domcontentloaded' }).catch(() => {});
      await page.waitForTimeout(2000);
      const tabs = await page.evaluate(() =>
        [...document.querySelectorAll('.ws-tab')].filter(e => !e.hidden)
          .map(e => e.dataset.wsTabBtn));
      for (const tab of tabs) {
        if (tab === 'now') continue;
        await page.click(`[data-ws-tab-btn="${tab}"]`).catch(() => {});
        await page.waitForTimeout(600);
        const m = await metrics(page);
        const file = `${label}-tab-${tab}-${w}.png`;
        await page.screenshot({ path: path.join(outDir, file), fullPage: true });
        results.push({ label: label + '-tab-' + tab, width: w, file, ...m });
        console.log(label, 'tab', tab, w, 'overflowX=' + m.overflowX, 'panes=' + m.panes, 'pageH=' + m.pageH);
      }
      await page.goto('http://127.0.0.1:8769/#/settings', { waitUntil: 'domcontentloaded' }).catch(() => {});
      await page.waitForTimeout(1500);
      await page.click('[data-settings-section="sbApiBlock"]').catch(() => {});
      await page.waitForTimeout(600);
      const m2 = await metrics(page);
      const f2 = `${label}-settings-api-${w}.png`;
      await page.screenshot({ path: path.join(outDir, f2), fullPage: true });
      results.push({ label: label + '-settings-api', width: w, file: f2, ...m2 });
      console.log(label, 'settings-api', w, 'overflowX=' + m2.overflowX, 'textLen=' + m2.textLen);
    }
    if (label === 'owner') {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('http://127.0.0.1:8769' + route, { waitUntil: 'domcontentloaded' }).catch(() => {});
      await page.waitForTimeout(2500);
      await page.click('#wsTab-now').catch(() => {});
      await page.waitForTimeout(400);
      const before = await page.evaluate(() => document.body.dataset.wsTab);
      await page.click('.workflow-bucket.is-now .queue-row').catch(() => {});
      await page.waitForTimeout(800);
      const after = await page.evaluate(() => ({
        tab: document.body.dataset.wsTab,
        focus: document.activeElement && document.activeElement.id,
        projectsVisible: !!document.querySelector('#wsPane-projects:not([hidden])'),
      }));
      console.log('PROBE owner act-now click', before, '->', JSON.stringify(after));
      results.push({ label: 'probe-owner-actnow', width: 390, file: null, overflowX: 0, overflowEls: [], ...after });
    }
    console.log(label, 'pageerrors:', JSON.stringify(errs.slice(0, 6)));
    await ctx.close();
  }

  await browser.close(); srv.close();
  fs.writeFileSync(path.join(outDir, 'metrics.json'), JSON.stringify(results, null, 1));
  const bad = results.filter(r => r.overflowX > 0 || r.overflowEls.length);
  console.log(`\nTOTAL ${results.length} shots, overflow problems: ${bad.length}`);
  for (const b of bad) console.log(' BAD', b.label, b.width, b.overflowX, b.overflowEls.join(' | '));
})().catch(e => { console.error(e); process.exit(1); });
