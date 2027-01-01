// Public role gates: one demo mode, Auditor
// invite-only explained at signup, Triager has no rights before
// approval+assignment, proof bar up front, scroll-top + real 404,
// Chat/Submit sign-in CTA panels, dedupe, empty filters hidden,
// skeletons, sealed-vs-plaintext straightened.
// (node test/public-role-gates.test.js)
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const read = p => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const html = read("frontend/index.html");
const css = read("frontend/styles.css");
const pagesJs = read("frontend/pages.js");
const sb = read("frontend/supabase-app.js");
const privacy = read("frontend/privacy.html");

// One demo mode, stated once, on app + privacy.
ok(html.includes('class="mode-bar"') && privacy.includes('class="mode-bar"') &&
   html.includes("mock cUSDT · no real funds · not audited"),
   "one testnet-demo mode bar everywhere");
ok(!html.includes('class="eyebrow"'), "eyebrow duplicate of mode bar removed");
// Cards never say Live on a testnet demo.
const D = require("../frontend/dashboard.js");
ok(D.projectBadges({ status: "active" })[0] === "Open" &&
   !/Vault live|Vaults live/.test(html + sb),
   "no Live wording on cards/stats/filters");
ok(sb.includes("mock cUSDT"), "card cap labelled mock cUSDT");

// Signup: Auditor invite-only, Triager no rights before assign.
const signUp = html.slice(html.indexOf('id="sbSignUpForm"'),
  html.indexOf('id="sbVerifyForm"'));
ok(signUp.includes("Auditor is not a signup role") &&
   signUp.includes("invite-only, wallet-only") &&
   !signUp.includes('data-requested-role="auditor"'),
   "Auditor explained at signup, not a fake signup role");
ok(signUp.includes("no access and no rights until approved") &&
   signUp.includes("assign them to a project"),
   "Triager selectable but rightless before approval+assignment");

// Proof bar: vault/tx/docs visible (GitHub once, in header), video/X pending.
ok(!html.includes('id="proof-bar"') && html.includes('id="proof-section"') &&
   html.includes("Claim 400 tx") && !html.includes('aria-label="Proof"') &&
   html.includes("GitHub ↗") && !html.includes("Docs ↗") &&
   !html.includes("Code on GitHub") &&
   !html.includes("Demo video — at submission") &&
   !html.includes("X thread — at submission"),
   "proof detail in How only, footer Proof gone");

// Unknown route = 404 + scroll-top, never silent Home.
const P = require("../frontend/pages.js");
ok(P.routeFromHash("#/nope") === "notfound" &&
   P.routeFromHash("") === "home" &&
   P.routeFromHash("#/projects/some-slug") === "projects" &&
   P.routeFromHash("#/how") === "how",
   "unknown route resolves to 404");
ok(html.includes('id="notfound-page"') && html.includes('id="notfoundPath"') &&
   pagesJs.includes("hashNow !== lastHash"),
   "404 page + scroll reset on route change");

// Chat/Submit anon: sign-in panel CTA, not a dead end.
ok(sb.includes('"Sign in to chat"') && sb.includes('"Sign in to submit"') &&
   (sb.match(/signin-panel/g) || []).length >= 2 &&
   sb.includes("New here? Create account"),
   "chat/submit anon panels carry sign-in + create CTAs");

// Empty filters/controls hidden; skeletons while loading.
ok(html.includes('id="sbLeaderboardControls" hidden') &&
   sb.includes("controls.hidden = !leaderboardRows.length"),
   "leaderboard controls hidden while board empty");
ok(sb.includes("facetVisibility(projects,watchlist())") &&
   sb.includes("facetRow.hidden=!vis.controls||!vis.anyFacet"),
   "project filters hidden while directory empty");
ok(sb.includes('el("div","skeleton")') &&
   html.includes('aria-label="Loading leaderboard"'),
   "skeleton loading, not bare Loading text");

// Sealed vs plaintext, straight everywhere.
ok(html.includes("Sealed payouts for bug bounties.") &&
   html.includes("Report text and chat are access-controlled plaintext"),
   "hero says sealed amounts, plaintext report text");
ok(privacy.includes("What is sealed — and what is plaintext") &&
   privacy.includes("a granted auditor cannot, it decrypts receipts only") &&
   privacy.includes("Auditor is invite-only"),
   "privacy matches hero, auditor cannot read reports");

// Public empty text carries no internal migration filenames.
ok(!sb.includes("sbHallOfFame") && !html.includes("Hall of fame"),
   "one leaderboard board, hall duplicate gone");

// frontend == docs for touched files.
for (const f of ["index.html", "styles.css", "pages.js", "supabase-app.js",
                 "dashboard.js", "privacy.html"])
  ok(read("frontend/" + f) === read("docs/" + f), "frontend == docs " + f);

console.log(`public-role-gates.test.js: ${n}/${n} PASS`);
