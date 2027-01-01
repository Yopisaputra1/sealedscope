// Owner mobile header clean (2027-01-01 Yopi phone screenshot):
// hamburger + CmdK + Connect wallet + bell + avatar stacked over
// the logo, onboarding pick-a-role on the signed-in Owner page,
// public bottom nav inside the app, neon XY avatar.
// Mobile signed-in header = logo + hamburger + bell + avatar.
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
const read = f => fs.readFileSync(path.join(root, f), "utf8");
const css = read("frontend/styles.css"), html = read("frontend/index.html"),
  pages = read("frontend/pages.js"), wallet = read("frontend/wallet.js"),
  ux = read("frontend/ux-batch.js");
let n = 0;
const ok = (c, m) => { if (!c) { console.log("FAIL", m); process.exitCode = 1; } else n++; };

// Mobile (hamburger breakpoint): CmdK + topbar wallet + GitHub out
// of the header, brand never covered, bell/avatar reachable.
ok(css.includes("@media(max-width:899px){"), "mobile header breakpoint");
ok(css.includes(".cmdk-trigger{display:none!important}"), "CmdK hidden mobile");
ok(css.includes(".wallet-topbar{display:none!important}"),
  "topbar Connect wallet hidden mobile");
ok(css.includes(".gh-link{display:none!important}"), "GitHub hidden mobile");
ok(css.includes(".brand{flex:0 1 auto;min-width:0"), "logo shrinks, not covered");
ok(css.includes(".logo{white-space:nowrap}"), "logo one line");
ok(css.includes(".nav-toggle{flex:0 0 auto;margin-left:auto}"),
  "hamburger fixed size");
ok(css.includes(".notif-bell,.profile-avatar{width:38px;height:38px"),
  "bell + avatar 38px touch targets mobile");

// Connect wallet utility survives in the avatar menu (mobile),
// wired to the same connect/disconnect/switch actions.
ok(html.includes('id="sbProfileMenuWallet"') &&
   html.includes('id="sbProfileMenuSwitch"') &&
   html.includes('id="sbProfileMenuWalletStatus"'),
  "wallet items in profile menu");
ok(html.indexOf('id="sbProfileMenuWallet"') >
   html.indexOf('id="sbProfileMenuEdit"') &&
   html.indexOf('id="sbProfileMenuWallet"') <
   html.indexOf('id="sbProfileMenuSignOut"'),
  "wallet between Edit profile and Sign out");
ok(wallet.includes('getElementById("sbProfileMenuWallet")') &&
   wallet.includes("menuConnected && discBtn") &&
   wallet.includes("btn.click()") && wallet.includes("switchBtn.click()"),
  "menu wallet reuses connect/disconnect/switch");
ok(wallet.includes('"Disconnect wallet · " + short(account)') &&
   wallet.includes('"Connect wallet (testnet)"'),
  "menu wallet label reflects state");
ok(css.includes(".profile-menu .profile-menu-wallet,.profile-menu-wallet-status{display:none}"),
  "menu wallet hidden desktop (topbar wallet stays)");
ok(css.includes(".profile-menu .profile-menu-wallet{display:block;min-height:44px}"),
  "menu wallet shown mobile, 44px");
// Profile page keeps the saved-wallet form (real utility, all POVs).
ok(html.includes('id="sbProfileWallet"') &&
   html.includes('id="sbProfileConnectWallet"'),
  "profile saved-wallet form intact");

// Onboarding pick-a-role preview: gone from every POV.
ok(!html.toLowerCase().includes("onboarding"), "no onboarding in html");
ok(!pages.toLowerCase().includes("onboarding"), "no onboarding in pages.js");
ok(!ux.toLowerCase().includes("onboarding"), "no onboarding in ux-batch.js");
ok(!css.includes(".onboarding"), "no onboarding CSS");

// Bottom nav: signed-out public discovery only, every POV.
ok(pages.includes('doc.body.dataset.auth') &&
   pages.includes('"signed-in"') && pages.includes('"signed-out"'),
  "pages.js stamps body auth state");
ok(css.includes('body[data-auth="signed-in"] .bottom-nav{display:none!important}'),
  "bottom nav hidden signed-in");
ok(css.includes('body[data-auth="signed-in"] .wrap{'),
  "no bottom-nav clearance padding signed-in");

// Avatar muted: slate, ink initials, no neon gradient anywhere.
ok(css.includes(".profile-avatar{") &&
   css.includes("background:#2a3648;color:var(--ink)"),
  "avatar muted slate");
ok(!css.includes("linear-gradient(135deg,#22d3c5,#a3e635)"),
  "no neon avatar gradient");
ok(css.includes(".profile-avatar:hover{border-color:var(--accent)"),
  "avatar hover muted accent border");

// Cache-bust so Yopi's phone actually gets the fix.
for (const f of ["ux-batch.js", "wallet.js"])
  ok(html.includes(f + "?v=20270101-ownermobile"), "cache-bust " + f);
ok(html.includes("pages.js?v=20270102-screenshotv12"), "cache-bust pages.js immunefi-login");
ok(html.includes("styles.css?v=20270102-screenshotv12"), "cache-bust styles.css immunefi-login");

for (const f of ["index.html", "styles.css", "pages.js", "ux-batch.js", "wallet.js"])
  ok(read("frontend/" + f) === read("docs/" + f), "mirror " + f);

console.log("owner-mobile-header:", n, "PASS");
