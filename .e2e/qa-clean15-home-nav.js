// Focused clean15 QA: home nav must not overlay formula/CTA.
// Viewport screenshots (what a phone shows) + full-page mobile shots
// (where the old fixed bar appeared mid-page over the CTA).
const fs = require('fs'), http = require('http'), path = require('path');
const { chromium } = require('./pw/node_modules/playwright-core');
const root = '/home/hatch/workspace/sealedscope/frontend';
const outDir = '/home/hatch/workspace/sealedscope/.e2e/shots-clean15-home-nav';
fs.mkdirSync(outDir, { recursive: true });
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const srv = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('nf'); }
  res.writeHead(200, { 'Content-Type': mime[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
async function wire(ctx) {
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
const WIDTHS = [[320, 568], [390, 844], [768, 1024], [1920, 1080]];
(async () => {
  await new Promise(r => srv.listen(8771, r));
  const exe = fs.readdirSync('/home/hatch/workspace/sealedscope/.e2e/pw/chrome-headless-shell')
    .map(d => `/home/hatch/workspace/sealedscope/.e2e/pw/chrome-headless-shell/${d}/chrome-headless-shell-linux64/chrome-headless-shell`)
    .find(p => fs.existsSync(p));
  const proxy = (() => { const u = new URL(process.env.https_proxy); return { server: u.protocol + '//' + u.host, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password), bypass: '127.0.0.1,localhost' }; })();
  const browser = await chromium.launch({ executablePath: exe, proxy });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await wire(ctx);
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', e => errs.push(e.message.slice(0, 140)));
  const results = [];
  for (const [w, h] of WIDTHS) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto('http://127.0.0.1:8771/#/home', { waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForTimeout(2200);
    const m = await page.evaluate(() => {
      const rect = s => { const e = document.querySelector(s); if (!e) return null;
        const r = e.getBoundingClientRect();
        return { top: Math.round(r.top + scrollY), bottom: Math.round(r.bottom + scrollY),
          left: Math.round(r.left), right: Math.round(r.right),
          h: Math.round(r.height), display: getComputedStyle(e).display,
          pos: getComputedStyle(e).position }; };
      const nav = rect('.bottom-nav'), browse = rect('.cta-primary'),
        create = rect('.cta-secondary'), formula = rect('.formula');
      const overlap = (a, b) => !!(a && b && a.display !== 'none' &&
        a.top < b.bottom && b.top < a.bottom && a.left < b.right && b.left < a.right);
      return { width: innerWidth, auth: document.body.dataset.auth,
        page: document.body.dataset.page,
        overflowX: document.documentElement.scrollWidth - innerWidth,
        nav, browse, create, formula,
        navOverBrowse: overlap(nav, browse), navOverCreate: overlap(nav, create),
        navOverFormula: overlap(nav, formula),
        debug:{caps:getComputedStyle(document.querySelector('.formula-caps')).display,gh:getComputedStyle(document.querySelector('.gh-link')).display,receipt:getComputedStyle(document.querySelector('#receipt-page')).display,mode:getComputedStyle(document.querySelector('.mode-bar')).display,hero:getComputedStyle(document.querySelector('.hero')).display,route:document.documentElement.dataset.route},
        navLabels: [...document.querySelectorAll('.bottom-nav a')].map(a => a.textContent.trim()) };
    });
    await page.screenshot({ path: path.join(outDir, `home-viewport-${w}.png`) });
    if (w <= 640) await page.screenshot({ path: path.join(outDir, `home-fullpage-${w}.png`), fullPage: true });
    results.push(m);
    console.log(w, 'auth=' + m.auth, 'nav=' + (m.nav ? m.nav.pos + '/' + m.nav.display + ' top=' + m.nav.top : 'none'),
      'browseTop=' + (m.browse && m.browse.top), 'createTop=' + (m.create && m.create.top),
      'overlap browse/create/formula=' + m.navOverBrowse + '/' + m.navOverCreate + '/' + m.navOverFormula,
      'overflowX=' + m.overflowX);
  }
  fs.writeFileSync(path.join(outDir, 'metrics.json'), JSON.stringify({ results, pageerrors: errs }, null, 1));
  console.log('pageerrors:', JSON.stringify(errs.slice(0, 6)));
  await browser.close(); srv.close();
  const bad = results.some(m => m.overflowX > 0 || m.navOverBrowse || m.navOverCreate || m.navOverFormula);
  process.exit(bad || errs.length ? 1 : 0);
})();
