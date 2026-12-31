// Pre-login guide: Home + Projects must explain the product to a
// first-time client/Hunter without needing an account, and the
// Projects guide must not smuggle a Sign in control into Projects
// (sign-in lives in the header + #/login only).
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "frontend/index.html"), "utf8");
const docs = fs.readFileSync(path.join(root, "docs/index.html"), "utf8");
const css = fs.readFileSync(path.join(root, "frontend/styles.css"), "utf8");
let pass = 0, fail = 0;
function ok(name, cond) { if (cond) { pass++; } else { fail++; console.log("FAIL", name); } }
function section(start, end) {
  const a = html.indexOf(start), b = html.indexOf(end, a);
  return a >= 0 && b > a ? html.slice(a, b) : "";
}
const home = section('id="home-summary"', 'id="how-page"');
const how = section('id="how-page"', 'id="wallet-card"');
const projects = section('id="project-directory"', 'id="real-app"');
ok("frontend == docs index", html === docs);
ok("home: plain-words explanation", home.includes("In plain words"));
ok("home: no account needed", home.includes("no account needed to look around"));
ok("home: client path", home.includes("For project teams (clients)") && home.includes("pick <b>Project Owner</b>"));
ok("home: hunter path", home.includes("For Hunters") && home.includes("pick <b>Hunter</b>"));
ok("home: public vs private", home.includes("What stays public?") && home.includes("What stays private?"));
ok("home: pre-signup checklist", home.includes("Before you create an account — 30-second checklist"));
ok("wording: role pick only on Create account", home.includes("Pick your role on Create account") &&
   how.includes("Pick your role on the Create account page") &&
   !html.includes("Pick your role on the sign-in page") &&
   !html.includes("Sign in</b> at the top right and pick"));
ok("wording: existing users sign in without role pick", home.includes("Already have an account?") &&
   home.includes("no role pick again") && html.includes("Already registered? Sign in"));
ok("home: honest testnet limit in guide", home.includes("mock token — no real money, not audited"));
ok("home: no duplicate sign-in button in guide", !home.includes('href="#/login"'));
ok("projects: browse without account", projects.includes("no account needed"));
ok("projects: how to read a card", projects.includes("How to read a card") && projects.includes("Top cap"));
ok("projects: before submitting scope check", projects.includes("Before submitting") && projects.includes("do not test it"));
ok("projects: reward formula explained", projects.includes("min(ask, cap)"));
ok("projects: client explanation", projects.includes("For project teams") && projects.includes("public promise"));
ok("projects: guide has no sign-in control", !projects.split('id="sbProjectDetail"')[0].includes('href="#/login"'));
ok("guide css present", css.includes(".guide-grid"));
ok("cache-bust bumped", html.includes("styles.css?v=20270101-projectchat"));
ok("how: nav link present", html.includes('href="#/how" data-nav-page="how"'));
ok("how: 4 steps moved", how.includes("1 · Fund the vault") && how.includes("4 · Claim once"));
ok("how: FAQ moved", how.includes("<h3>FAQ</h3>") && how.includes("Who can see my ask?"));
ok("home: how/FAQ no longer on Home", !home.includes("<h3>How it works</h3>") && !home.includes("<h3>FAQ</h3>"));
const pages = fs.readFileSync(path.join(root, "frontend/pages.js"), "utf8");
ok("how: route + block mapping", pages.includes('how:') && pages.includes('"how-page": ["how"]'));
ok("privacy copy honest: not E2E", home.includes("not</b> end-to-end encrypted") && how.includes("stored as plaintext"));
ok("how: pre-paint CSS gate", css.includes(':not([data-route="how"]) #how-page'));
console.log(`public-guide: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
