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
ok("home: split duplicate gone, caps not duplicated", !home.includes("split-hero") &&
   !home.includes("caps-strip"));
ok("home: proof detail once in How", count(html, 'id="proof-section"') === 1 && !html.includes("proof-theatre"));
ok("home: interactive journey mount", home.includes('id="tiJourney"'));
ok("home: xray cut (duplicate)", !home.includes('id="tiXray"'));
ok("home: split panels gone", !home.includes("split-hunter") &&
   !home.includes("split-triager"));
ok("home: honest limits in banner+hero only (clean14)", !home.includes("Honest limits") &&
   html.includes("mock cUSDT · no real funds · not audited") &&
   // Plaintext warning lives once, in the hero sub — not repeated in
   // the honest-limits note below it.
   count(html, "Report text and chat are access-controlled plaintext") === 1 &&
   !home.includes("access-controlled plaintext"));
// Duplicates removed from Home.
for (const gone of ["What is SealedScope?", "All features", "What stays public?",
                    "What stays private?", "30-second checklist",
                    "tiProofStrip", "<h3>Testnet proof</h3>", "<h3>FAQ</h3>"])
  ok("home duplicate gone: " + gone, !home.includes(gone));
ok("home: proof links not repeated (How only)",
   count(home, "testnet.bscscan.com") === 0);
ok("home: onboarding wizard not duplicated on Home",
   !pages.includes('"onboarding-section": ["how"'));
// How: simulator + visible example panels + trimmed FAQ.
ok("how: public simulator cut, gated only", !how.includes('id="tiSimulator"'));
ok("how: example health/trust duplicates gone (concept once, QA)",
   !how.includes('id="tiExampleProject"') &&
   !how.includes('id="tiTrustExample"'));
ok("how: FAQ search mount", how.includes('id="sbFaqSearch"'));
ok("how: FAQ present, ask question kept",
   how.includes("<h3>FAQ</h3>") && how.includes("Who can see my ask?"));
ok("how: duplicate FAQ gone", !how.includes("What is public, what is private?"));
ok("how: 4-step boxes gone (journey covers it)",
   !how.includes("1 · Fund the vault"));
ok("how: role wording", how.includes("Pick your role on the Create account page"));
ok("hidden-section duplicate removed", !html.includes('id="hidden-section"') &&
   !pages.includes("hidden-section"));
// Opportunities: short head, 2-box guide, one seed CTA.
ok("projects: guide fold duplicate gone", !projects.includes("How to read a card"));
ok("projects: seed strip kept", projects.includes("example program"));
ok("projects: duplicate guide boxes gone",
   !projects.includes("How rewards work") && !projects.includes("public promise"));
ok("projects: seed strip one CTA", count(projects, "Open the example program") === 1 &&
   !projects.includes("Create account — Hunter"));
ok("projects: no sign-in control in feed",
   !projects.split('id="sbProjectDetail"')[0].includes('href="#/login"'));
// Visual system for the new public surface.
for (const cls of [".home-cta", ".ti-journey-track"])
  ok("css " + cls, css.includes(cls));
ok("how: route + block mapping", pages.includes('how:') &&
   pages.includes('"how-page": ["how"]'));
ok("how: pre-paint CSS gate", css.includes(':not([data-route="how"]) #how-page'));
console.log(`public-guide: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
