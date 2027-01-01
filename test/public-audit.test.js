// Public audit fixes (2027-01-01): scroll reset per route, no
// duplicate page headings, project name as detail heading, no
// leftover signup text, forgot-password feedback in-form, one
// sign-in term / no duplicate CTA, onboarding wrap + state across
// pages, leaderboard empty CTA, Watch on the card (mobile),
// thousands-separated caps + one date format, privacy page in the
// app style, Home repetition cut. (node test/public-audit.test.js)
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const read = p => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const html = read("frontend/index.html");
const css = read("frontend/styles.css");
const pages = read("frontend/pages.js");
const sb = read("frontend/supabase-app.js");
const ux = read("frontend/ux-batch.js");
const privacy = read("frontend/privacy.html");

// Scroll reset only on a real route change, manual restoration.
ok(pages.includes("hashNow !== lastHash") && pages.includes("scrollTo(0, 0)") &&
   pages.includes('scrollRestoration = "manual"'),
   "scroll resets per route change");
ok(!sb.includes('d.scrollIntoView({block:"start"})'),
   "project detail does not bury the hero heading");

// No duplicate headings under the hero.
ok(!html.includes("<h2>Opportunities</h2>") &&
   !html.includes("<h3>How it works</h3>") &&
   !html.includes("<h2>My profile</h2>") &&
   !html.includes("<h2>Auditor") &&
   html.includes('<h2 id="sbAppTitle" hidden>'),
   "one heading per page (hero)");

// Detail heading + browser title = project name.
ok(sb.includes("setHeading(pr.name") &&
   sb.includes('pr.name+" — SealedScope"') &&
   !sb.includes('el("h2",null,pr.name)'),
   "project detail heading is the project name");

// No leftover signup text; gate note only on Sign in.
ok(sb.includes('gateNote.hidden = loggedIn || location.hash !== "#/login"') &&
   sb.includes("title.hidden = !loggedIn") &&
   sb.includes("Create your account, then verify your email."),
   "auth card text follows the route, no signup leftovers");

// Forgot password without email: feedback in-form + focus.
ok(sb.includes('sayAuth("in", "Enter your email above first, then tap Forgot password again') &&
   sb.includes('emailEl.setAttribute("aria-invalid", "true")') &&
   sb.includes("emailEl.focus()"),
   "forgot-password empty email gives in-form feedback");

// One term (Sign in), no duplicate CTA.
ok(!sb.includes('"Login to submit"') && sb.includes('"Sign in to submit"') &&
   html.includes("Sign-in only") && !html.includes("Login only") &&
   css.includes('body[data-page="login"] #sbDashSignIn{display:none}') &&
   css.includes(".project-aside .aside-cta{display:none}"),
   "Sign in term consistent, duplicate CTAs hidden");
// Yopi's mandated email button label stays.
ok(html.includes('id="sbSignIn">Login with email</button>'),
   "email button label unchanged");

// Onboarding: 4-role wrap + state across pages.
ok(ux.includes('"login-roles onboarding-roles"') &&
   css.includes(".onboarding-roles{grid-template-columns:repeat(4,1fr)}") &&
   css.includes(".onboarding-roles{grid-template-columns:1fr 1fr"),
   "onboarding roles wrap 4-across / 2x2 mobile");
ok(ux.includes("sealedscope.onboarding.state") &&
   ux.includes("syncFromRoute") &&
   ux.includes('addEventListener("hashchange", syncFromRoute)'),
   "onboarding role+step persist across pages");

// Leaderboard empty states carry a next step.
ok(sb.includes("function emptyCta(") &&
   sb.includes("Browse opportunities →") &&
   (sb.match(/emptyCta\(/g) || []).length >= 3 &&
   sb.includes('"Clear search"'),
   "leaderboard empty states have CTAs, one board");

// Watch on the project card, separate from the open button.
ok(sb.includes('el("article","project-card")') &&
   sb.includes('"project-card-main"') &&
   sb.includes('isWatching(pr)?"★ Watching":"☆ Watch"') &&
   css.includes(".project-card-foot .watch-btn"),
   "Watch toggle on card, not nested in the open button");

// Caps with thousands separators; raw caps stay parseable.
const D = require("../frontend/dashboard.js");
ok(D.fmtNum(10000) === "10,000" && D.fmtNum(2000) === "2,000" &&
   D.fmtNum(500) === "500", "fmtNum thousands separators");
ok(sb.includes("capsInputText") &&
   sb.includes('$("sbProjCaps").value = capsInputText(pr.tier_caps)') &&
   html.includes('value="0,100,500,2000,10000"'),
   "edit-form caps stay raw comma numbers");
ok(!html.includes("caps-strip") && sb.includes("Caps live in the Rewards tab") &&
   html.includes("High — cap 2,000") &&
   !/cap 2000|cap 10000/.test(html),
   "static caps formatted");

// One date format everywhere.
ok(D.fmtDate("2027-01-01T12:00:00Z") === "1 Jan 2027",
   "fmtDate is 1 Jan 2027");
ok(!/toLocaleDateString\(\)|toLocaleString\(\)/.test(sb),
   "no locale-ambiguous dates left in supabase-app");
const U = require("../frontend/ux-batch.js");
ok(U.fmtDate("2027-01-01T12:00:00Z") === "1 Jan 2027" &&
   U.fmtNum(10000) === "10,000", "ux-batch same number/date voice");
ok(U.trustTimeline({ tier_caps: [0, 100, 500, 2000, 10000] })
     .some(e => e.detail.includes("2,000 / 10,000")),
   "trust timeline caps formatted");

// Privacy page in the app style.
ok(privacy.includes('class="page-nav"') &&
   privacy.includes("Privacy &amp; Terms — SealedScope") &&
   privacy.includes("Last updated: 1 Jan 2027") &&
   css.includes('body[data-page="privacy"] .card'),
   "privacy shares nav/title/date/card style");

// Home repetition cut: no Who-does-what wall, fewer feature boxes.
const home = html.slice(html.indexOf('id="home-summary"'),
  html.indexOf('id="leaderboard-page"'));
ok(!home.includes("Who does what") &&
   (home.match(/box feature/g) || []).length <= 10,
   "home feature wall cut");
ok(home.includes("Hunter sees") && home.includes("Triager sees") && home.includes('id="tiJourney"') &&
   home.includes('id="tiXray"') && home.includes("Browse opportunities"),
   "home split hero + journey + xray + CTA, no wall");

// frontend == docs for every touched file.
for (const f of ["index.html", "styles.css", "pages.js", "supabase-app.js",
                 "ux-batch.js", "dashboard.js", "app.js", "auditor.js",
                 "privacy.html"])
  ok(read("frontend/" + f) === read("docs/" + f), "frontend == docs " + f);

console.log(`public-audit.test.js: ${n}/${n} PASS`);
