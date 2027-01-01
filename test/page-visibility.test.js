// SealedScope page-block visibility (node test/page-visibility.test.js)
// Regression: on desktop the Sign in card rendered inside Projects
// because #real-app was visible by default until deferred pages.js ran.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

const html = fs.readFileSync(path.join(__dirname, "../frontend/index.html"), "utf8");
const css = fs.readFileSync(path.join(__dirname, "../frontend/styles.css"), "utf8");

// 1. Route is stamped before first paint (head, before </head>).
const stamp = html.indexOf("document.documentElement.dataset.route");
ok(stamp !== -1 && stamp < html.indexOf("</head>"), "route stamped in head");
// 2. Sign-in / auditor / home blocks are default-hidden in markup.
for (const id of ["real-app", "auditor-panel", "home-summary", "project-directory", "notifications-page", "profile-page"]) {
  const tag = new RegExp(`id="${id}"[^>]*style="display:none"`);
  ok(tag.test(html), `#${id} default-hidden`);
}
// 3. CSS gates #real-app off every non-login/role page (incl. Projects).
ok(/:not\(\[data-route="login"\]\):not\(\[data-route="signup"\]\):not\(\[data-route="verify"\]\):not\(\[data-route="program"\]\):not\(\[data-route="admin"\]\):not\(\[data-route="researcher"\]\) #real-app,/.test(css) &&
   css.includes("#sbSubmitHome{display:none}"),
   "CSS hides #real-app outside login/role pages");
ok(css.includes('html[data-route]:not([data-route="projects"]) #project-directory,'),
   "CSS hides #project-directory outside Projects");
// 4. Header Sign in lives in the header, not in Projects/nav.
ok(html.indexOf('id="sbDashSignIn"') < html.indexOf('class="page-nav"'),
   "header Sign in is above the page nav");
ok(!/id="sbProjectFeed"[\s\S]*?id="sbDashSignIn"/.test(html),
   "no Sign in inside the Projects feed");
// 5. Local assets are cache-busted so desktop cannot mix old/new files.
ok(/styles\.css\?v=/.test(html) && /pages\.js\?v=/.test(html), "assets cache-busted");

// 6. Behaviour: pages.js apply() with a fake DOM.
const els = {};
const mk = () => ({ style: {}, dataset: {}, hidden: false, textContent: "",
  classList: { toggle() {} }, setAttribute() {}, removeAttribute() {},
  getAttribute: () => "" });
const navEls = ["home","projects","how","leaderboard","program","admin","researcher","auditor"]
  .map(page => { const el = mk(); el.getAttribute = () => page; return el; });
const navHidden = () => Object.fromEntries(navEls.map(el => [el.getAttribute(), el.hidden]));
global.document = {
  title: "", body: mk(), documentElement: mk(), readyState: "complete",
  getElementById: (id) => (els[id] = els[id] || mk()),
  querySelectorAll: (sel) => sel === "[data-nav-page]" ? navEls : [],
};
global.location = { hash: "#/projects" };
global.addEventListener = () => {};
delete require.cache[require.resolve("../frontend/pages.js")];
const P = require("../frontend/pages.js");

ok(P.BLOCK_PAGES["real-app"].indexOf("projects") === -1, "real-app not a Projects block");
ok(P.apply("projects") === "projects", "projects resolves");
ok(els["real-app"].style.display === "none", "Sign in hidden on Projects");
ok(els["project-directory"].style.display === "", "Projects feed shown on Projects");
ok(els["home-summary"].style.display === "none", "Home summary hidden on Projects");
ok(global.document.documentElement.dataset.route === "projects", "route synced: projects");

ok(P.apply("login") === "login", "login resolves");
ok(els["real-app"].style.display === "", "Sign in shown on Login");
ok(els["project-directory"].style.display === "none", "Projects feed hidden on Login");
ok(global.document.documentElement.dataset.route === "login", "route synced: login");

ok(P.apply("signup") === "signup", "signup resolves");
ok(els["real-app"].style.display === "", "Create account shown on Signup");
ok(els["sbSignUpForm"].hidden === false && els["sbSignInForm"].hidden === true,
   "signup page shows create-account form only");
ok(P.apply("login") === "login" && els["sbSignInForm"].hidden === false &&
   els["sbSignUpForm"].hidden === true && els["sbVerifyForm"].hidden === true,
   "login page shows sign-in form only");
ok(P.apply("verify") === "verify" && els["sbVerifyForm"].hidden === false &&
   els["sbSignInForm"].hidden === true && els["sbSignUpForm"].hidden === true,
   "verify page shows verification form only");

// Simulator login-only: locked signed-out/demo, unlocked signed-in on How.
P.setAuth(null);
ok(P.apply("how") === "how" && els["simulator"].style.display === "none" &&
   els["simulator-locked"].style.display === "", "simulator locked signed out");
P.setDemo();
ok(P.apply("how") === "how" && els["simulator"].style.display === "none",
   "simulator locked in demo fallback");
P.setAuth("researcher");
ok(P.apply("how") === "how" && els["simulator"].style.display === "" &&
   els["simulator"].hidden === false && els["simulator-locked"].style.display === "none",
   "simulator unlocked signed in");
P.setAuth(null);
ok(P.apply("how") === "how" && els["simulator"].hidden === true,
   "simulator re-locks on logout");

ok(P.apply("home") === "home", "home resolves");
ok(els["real-app"].style.display === "none", "Sign in hidden on Home");
ok(els["home-summary"].style.display === "", "Home summary shown on Home");

// Notifications: own page, login only, never on role pages.
P.setAuth(null);
ok(P.apply("notifications") === "login", "notifications signed out -> login");
ok(els["notifications-page"].style.display === "none", "notifications hidden signed out");
P.setAuth("program");
ok(P.apply("notifications") === "notifications", "notifications signed in resolves");
ok(els["notifications-page"].style.display === "", "notifications shown on own page");
ok(els["real-app"].style.display === "none", "role app hidden on notifications page");
ok(P.apply("program") === "program" && els["notifications-page"].style.display === "none",
   "notifications hidden on Project Owner page");
P.setAuth(null);


// Signed-in nav: Owner/Triager role only; Hunter +Projects/Leaderboard.
P.setAuth("program"); P.apply("program");
ok(JSON.stringify(navHidden()) === JSON.stringify({home:true,projects:true,how:true,leaderboard:true,program:false,admin:true,researcher:true,auditor:true}),
   "Owner nav: role page only, public nav hidden");
ok(els["brandHome"].href === "#/program", "brand points to Owner page signed in");
P.setAuth("admin"); P.apply("admin");
ok(navHidden().home && navHidden().projects && !navHidden().admin,
   "Triager nav: role page only");
P.setAuth("researcher"); P.apply("researcher");
ok(navHidden().home && navHidden().how && !navHidden().projects &&
   !navHidden().leaderboard && !navHidden().researcher,
   "Hunter nav: Hunter + Projects + Leaderboard, no Home/How");
P.setAuth(null); P.apply("home");
ok(!navHidden().home && !navHidden().projects && !navHidden().how &&
   navHidden().program, "signed-out nav: public pages, role hidden");
ok(els["brandHome"].href === "#/home", "brand points Home signed out");

// Profile: own page, login only, never on role pages.
ok(P.apply("profile") === "login", "profile signed out -> login");
P.setAuth("program");
ok(P.apply("profile") === "profile" && els["profile-page"].style.display === "",
   "profile shown on own page");
ok(P.apply("program") === "program" && els["profile-page"].style.display === "none",
   "profile hidden on Project Owner page");
P.setAuth(null);

console.log(`page-visibility.test.js: ${n}/${n} PASS`);
