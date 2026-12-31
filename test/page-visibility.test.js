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
for (const id of ["real-app", "auditor-panel", "home-summary", "project-directory"]) {
  const tag = new RegExp(`id="${id}"[^>]*style="display:none"`);
  ok(tag.test(html), `#${id} default-hidden`);
}
// 3. CSS gates #real-app off every non-login/role page (incl. Projects).
ok(/:not\(\[data-route="login"\]\):not\(\[data-route="program"\]\)[^{]*#real-app\{display:none!important\}/.test(css),
   "CSS hides #real-app outside login/role pages");
ok(/:not\(\[data-route="projects"\]\) #project-directory\{display:none!important\}/.test(css),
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
  classList: { toggle() {} }, setAttribute() {}, getAttribute: () => "" });
global.document = {
  title: "", body: mk(), documentElement: mk(), readyState: "complete",
  getElementById: (id) => (els[id] = els[id] || mk()),
  querySelectorAll: () => [],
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

ok(P.apply("home") === "home", "home resolves");
ok(els["real-app"].style.display === "none", "Sign in hidden on Home");
ok(els["home-summary"].style.display === "", "Home summary shown on Home");

console.log(`page-visibility.test.js: ${n}/${n} PASS`);
