// Command palette, toasts, filter sheet, bottom nav, submit wizard,
// password meter and role picker, all POVs.
const fs = require("fs"), path = require("path"), root = path.join(__dirname, "..");
const read = f => fs.readFileSync(path.join(root, f), "utf8");
const html = read("frontend/index.html"), css = read("frontend/styles.css"),
  sb = read("frontend/supabase-app.js"), modern = read("frontend/modern.js"),
  M = require("../frontend/modern.js"), F = require("../frontend/features.js");
let n = 0; const ok = (c, m) => { if (!c) { console.log("FAIL", m); process.exitCode = 1; } else n++; };

// Command palette pure logic.
ok(M.filterCommands("receipt").some(r => r.id === "receipt"), "cmdk finds receipt");
ok(M.filterCommands("", ["home", "projects"]).length === 2, "cmdk respects allowed nav");
ok(M.nextIndex(0, -1, 3) === 2 && M.nextIndex(2, 1, 3) === 0, "cmdk wraps");
ok(M.wizardProgress([true, false, true]).pct === 67, "wizard progress");
ok(modern.includes("metaKey") && modern.includes("Escape") &&
   modern.includes("aria-modal"), "cmdk keyboard + aria");
ok(modern.includes("SealedToast") && css.includes(".toast-stack"), "toast");
ok(modern.includes("filter-sheet") && css.includes(".filter-sheet{display:block;position:fixed"),
   "mobile filter sheet drawer");

// Landing bento, dual CTA, clean logo, one teal accent, radius 14.
ok(!html.includes('class="bento"') && !html.includes("tiXray"), "clean: decorative bento/xray cut");
ok(html.includes("Browse opportunities") &&
   html.includes("Create account — Hunter or Owner"), "dual CTA");
ok(!html.includes("#a3e635") && !html.includes("#2dd4bf") && html.includes("#84d8c2"), "desat teal logo, no lime/neon");
ok(css.includes("--radius-md:14px") && css.includes("--color-action:#63b8a6") &&
   css.includes("--accent:#63b8a6") && !css.includes("--color-action-2"),
   "radius14 one mint accent");
ok(css.includes("backdrop-filter:blur(14px)"), "glass app shell");

// Bottom nav + submit wizard + sticky above nav.
ok(html.includes('class="bottom-nav"') && html.includes("data-bottom-page"),
   "mobile bottom nav");
ok(html.includes('id="submitWizard"') && css.includes(".wizard-fill"),
   "submit wizard");
ok(css.includes('body[data-detail="1"] .bottom-nav{display:none}') &&
   css.includes(".project-detail{padding-bottom:calc(124px"), "detail one bottom bar, sticky never covers");

// Opp mobile card, nav, dedupe, leaderboard.
ok(css.includes("html body .project-row-name b{white-space:normal;overflow:visible"),
   "opp mobile name visible");
ok(css.includes(".project-row-head{display:none}"), "UPDATED head hidden mobile");
ok(css.includes("html body .topbar-row{display:flex!important;flex-wrap:nowrap!important"), "nav mobile no overflow");
ok(sb.includes('b!=="Open"&&b!=="Sealed payout"'), "OPEN/sealed dedupe");
ok(!sb.includes('"Score", "Points"') && sb.includes('"Rank / Hunter", "Points"'),
   "leaderboard points once");
ok(sb.includes("No ranked Hunters yet"), "leaderboard honest empty");
ok(css.includes(".pw-row{align-items:stretch;grid-template-columns:minmax(0,1fr) auto;gap:8px;position:relative;display:block}") &&
   css.includes(".pw-row button{position:absolute;right:6px") &&
   css.includes("#sbUpPasswordMeter .feat-meter{flex:1 1 160px"), "password Show inside field + meter");
ok(css.includes(".login-roles{display:grid;grid-template-columns:repeat(3,1fr)") &&
   css.includes("html body .login-roles{grid-template-columns:repeat(3,minmax(0,1fr))}"),
   "segmented role picker 3 across, no orphan");
ok(!css.includes(".status-dot") && css.includes(".chip-count") &&
   css.includes("@keyframes skeleton-slide") &&
   css.includes("position:sticky;top:calc(var(--header-h) + var(--sp-4))"), "dot/count/skeleton/rail");

// Health: unknown component is "not loaded", parts sum to total.
const partial = { status: "active", vault_address: "0x1", scope: "s",
  sla_days: 7, tier_caps: [0, 100, 500, 2000, 10000],
  updated_at: new Date().toISOString() };
const h = F.healthScore(partial);
ok(h.checks.some(c => c.known === false), "health unknown flagged");
ok(h.checks.reduce((a, c) => a + c.points, 0) === h.score,
   "health parts sum to total");
ok(sb.includes('"not loaded"'), "health breakdown honest");
ok(!/service_role|askAmount|claimAmount/.test(modern), "modern.js no secrets/amounts");

for (const f of ["index.html", "styles.css", "modern.js", "supabase-app.js", "features.js"])
  ok(read("frontend/" + f) === read("docs/" + f), "mirror " + f);
console.log(`command-palette-wizard: ${n} PASS`);
