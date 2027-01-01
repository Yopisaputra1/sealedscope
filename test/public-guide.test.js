// Public pages, tidied (2027-01-01, Yopi: duplicates + messy,
// new ideas must be visible): Home = one CTA row + caps strip +
// interactive sealed journey + two audience cards + role lens.
// How = simulator + example health/scope/trust + FAQ. No walls,
// no duplicate section/copy/CTA. Sign-in lives in header only.
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "frontend/index.html"), "utf8");
const docs = fs.readFileSync(path.join(root, "docs/index.html"), "utf8");
const css = fs.readFileSync(path.join(root, "frontend/styles.css"), "utf8");
const pages = fs.readFileSync(path.join(root, "frontend/pages.js"), "utf8");
let pass = 0, fail = 0;
function ok(name, cond) { if (cond) { pass++; } else { fail++; console.log("FAIL", name); } }
function section(start, end) {
  const a = html.indexOf(start), b = html.indexOf(end, a);
  return a >= 0 && b > a ? html.slice(a, b) : "";
}
function count(hay, needle) { return hay.split(needle).length - 1; }
const home = section('id="home-summary"', 'id="leaderboard-page"');
const how = section('id="how-page"', 'id="project-directory"');
const projects = section('id="project-directory"', 'id="real-app"');

ok("frontend == docs index", html === docs);
// Home: new ideas visible, one CTA row, caps strip, no wall.
ok("home: one primary CTA", count(home, 'class="cta-primary"') === 1 &&
   home.includes('href="#/projects">Browse opportunities'));
ok("home: create account CTA once", count(home, 'href="#/signup"') === 1);
ok("home: no duplicate sign-in CTA", !home.includes('href="#/login"'));
ok("home: caps strip", home.includes('class="caps-strip"') &&
   home.includes("Critical cap") && home.includes("10,000"));
ok("home: testnet proof once in strip", count(home, "fund 500") === 1);
ok("home: interactive journey mount", home.includes('id="tiJourney"'));
ok("home: role lens + privacy meter mount", home.includes('id="tiLens"'));
ok("home: two audience cards only", count(home, 'class="box audience') === 2 &&
   home.includes("For project teams") && home.includes("For Hunters"));
ok("home: honest limits one note", home.includes("Honest limits") &&
   home.includes("mock token — no real money, not audited") &&
   home.includes("not end-to-end encrypted"));
// Duplicates removed from Home.
for (const gone of ["What is SealedScope?", "All features", "What stays public?",
                    "What stays private?", "30-second checklist",
                    "tiProofStrip", "<h3>Testnet proof</h3>", "<h3>FAQ</h3>"])
  ok("home duplicate gone: " + gone, !home.includes(gone));
ok("home: proof links not repeated (proof-bar only)",
   count(home, "testnet.bscscan.com") === 0);
ok("home: onboarding wizard not duplicated on Home",
   pages.includes('"onboarding-section": ["how", "program"'));
// How: simulator + visible example panels + trimmed FAQ.
ok("how: payout simulator mount", how.includes('id="tiSimulator"'));
ok("how: bounty health/scope example visible (not folded)",
   how.includes('id="tiExampleProject"') &&
   !how.includes("Example program — bounty health"));
ok("how: trust timeline visual mount", how.includes('id="tiTrustExample"'));
ok("how: FAQ present, ask question kept",
   how.includes("<h3>FAQ</h3>") && how.includes("Who can see my ask?"));
ok("how: duplicate FAQ gone", !how.includes("What is public, what is private?"));
ok("how: 4-step boxes gone (journey covers it)",
   !how.includes("1 · Fund the vault"));
ok("how: role wording", how.includes("Pick your role on the Create account page"));
ok("hidden-section duplicate removed", !html.includes('id="hidden-section"') &&
   !pages.includes("hidden-section"));
// Opportunities: short head, 2-box guide, one seed CTA.
ok("projects: how to read a card", projects.includes("How to read a card") &&
   projects.includes("Top cap"));
ok("projects: before submitting", projects.includes("Before submitting") &&
   projects.includes("do not test it"));
ok("projects: duplicate guide boxes gone",
   !projects.includes("How rewards work") && !projects.includes("public promise"));
ok("projects: seed strip one CTA", count(projects, "Open the example program") === 1 &&
   !projects.includes("Create account — Hunter"));
ok("projects: no sign-in control in feed",
   !projects.split('id="sbProjectDetail"')[0].includes('href="#/login"'));
// Visual system for the new public surface.
for (const cls of [".home-cta", ".caps-strip", ".ti-journey-track",
                   ".ti-trust-track", ".audience-owner", ".guide-grid"])
  ok("css " + cls, css.includes(cls));
ok("how: route + block mapping", pages.includes('how:') &&
   pages.includes('"how-page": ["how"]'));
ok("how: pre-paint CSS gate", css.includes(':not([data-route="how"]) #how-page'));
console.log(`public-guide: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
