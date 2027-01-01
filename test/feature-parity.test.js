// Feature parity vs Immunefi/Cantina: status chips, audit timeline,
// Hunter claim history (node test/feature-parity.test.js)
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const D = require("../frontend/dashboard.js");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const R = (id, status, extra = {}) => ({ id, title: id, status,
  created_at: "2027-01-01T00:00:00Z", researcher_id: "me",
  projects: { name: "Alpha", sla_days: 7 }, ...extra });

// Status chips: counts per lifecycle state, All first-class.
const counts = D.statusCounts([R("a", "submitted"), R("b", "submitted"),
  R("c", "claimed"), R("d", "bogus")]);
ok(counts[""] === 4 && counts.submitted === 2 && counts.claimed === 1 &&
   counts.approved === 0, "status counts");
ok(D.STATUS_ORDER.length === 9 && D.STATUS_ORDER[0] === "submitted", "chip order");

// Timeline: submitted + decisions oldest-first, tier stripped.
const tl = D.timelineEvents(R("a", "claimed"), [
  { decision: "claimed", tier: 3, reason: "collected", created_at: "2027-01-05T00:00:00Z" },
  { decision: "approved", tier: 3, reason: "blind tier, proof solid", created_at: "2027-01-03T00:00:00Z" },
  { decision: "submitted", reason: "dup", created_at: "2027-01-01T00:00:00Z" },
]);
ok(tl.map(e => e.decision).join() === "submitted,approved,claimed", "timeline order");
ok(tl.every(e => !("tier" in e)), "tier never in timeline");
ok(tl[1].reason.includes("proof"), "written reason kept");

// Timeline fallback from report timestamps when log unreadable.
const fb = D.timelineEvents(R("a", "resolved", {
  first_triaged_at: "2027-01-02T00:00:00Z",
  decided_at: "2027-01-03T00:00:00Z",
  resolved_at: "2027-01-06T00:00:00Z" }), []);
ok(fb.map(e => e.decision).join() === "submitted,triaging,approved,resolved",
   "timestamp fallback");
const rej = D.timelineEvents(R("a", "rejected", {
  status_changed_at: "2027-01-04T00:00:00Z", status_reason: "out of scope" }), []);
ok(rej[1].decision === "rejected" && rej[1].reason === "out of scope",
   "rejection reason in fallback");

// Claim history: own approved=ready, claimed=collected, newest first.
const hist = D.claimHistory([
  R("a", "approved", { decided_at: "2027-01-03T00:00:00Z" }),
  R("b", "claimed", { decided_at: "2027-01-05T00:00:00Z" }),
  R("c", "submitted"),
  R("d", "claimed", { researcher_id: "other", decided_at: "2027-01-06T00:00:00Z" }),
], "me");
ok(hist.length === 2 && hist[0].report.id === "b" && hist[0].state === "collected" &&
   hist[1].state === "ready", "claim history states + ownership");

// Static wiring: chips, timeline fetch without tier, claim block, watchlist.
const app = fs.readFileSync(path.join(__dirname, "../frontend/supabase-app.js"), "utf8");
const html = fs.readFileSync(path.join(__dirname, "../frontend/index.html"), "utf8");
ok(html.includes('id="sbStatusChips"') && html.includes('id="sbClaimHistoryBlock"'),
   "chips + claim history in page");
ok(app.includes('select("decision,reason,created_at")'), "timeline never selects tier");
ok(app.includes("renderStatusChips") && app.includes("renderClaimHistory") &&
   app.includes("loadTimeline"), "parity renderers wired");
ok(app.includes("sealedscope.watchlist") && html.includes('data-project-filter="watching"'),
   "watchlist wired");
const mig = fs.readFileSync(path.join(__dirname, "../supabase/migration-report-timeline.sql"), "utf8");
ok(mig.includes("r.researcher_id = auth.uid()") && mig.includes("is_project_admin"),
   "timeline RLS opens to Hunter + assigned Triager");
const matrix = fs.readFileSync(path.join(__dirname, "../FEATURE-MATRIX.md"), "utf8");
ok(matrix.includes("Immunefi") && matrix.includes("Cantina") && matrix.includes("❌"),
   "feature matrix honest gaps");

// --- Opportunities surface batch (Immunefi/Cantina) ---
const PR = (id, extra = {}) => ({ id, slug: id, name: id, status: "active",
  tier_caps: [0, 100, 500, 2000, 10000], ...extra });
const stats = D.projectStats([PR("a", { vault_address: "0x1" }), PR("b"),
  PR("c", { status: "paused", tier_caps: [0, 50] })]);
ok(stats.open === 2 && stats.vaultLive === 1 && stats.highestCap === 10000,
   "platform stats from loaded public rows only");
ok(D.projectStats([]).highestCap === 0, "empty stats honest zero");
const fc = D.projectFilterCounts([PR("a", { vault_address: "0x1" }), PR("b")],
  new Set(["b"]));
ok(fc.all === 2 && fc.watching === 1 && !("active" in fc) && !("vault" in fc),
   "filter chip counts");
ok(D.projectBadges(PR("a", { safe_harbor: "yes" })).join() ===
   "Open,Sealed payout,Safe harbor,PoC required", "badges from real fields");
ok(!D.projectBadges(PR("a")).includes("Safe harbor"),
   "no safe-harbor badge without published text");
ok(D.projectBadges(PR("a", { status: "paused" }))[0] === "Paused", "paused badge");
ok(!D.projectBadges(PR("a", { safe_harbor: "x" })).join(" ").match(/KYC|deposit/i),
   "no KYC/deposit badge claimed");
// Leaderboard search keeps original rank; score bar bounded.
const lb = [{ pseudonym: "alice", reputation_points: 30, reports_valid: 3, accepted_ratio: 1 },
            { pseudonym: "bob", reputation_points: 10, reports_valid: 1, accepted_ratio: 0.5 }];
ok(D.leaderboardFilter(lb, "bob")[0].rank === 2, "search keeps true rank");
ok(D.leaderboardFilter(lb, "").length === 2, "empty search shows all");
ok(D.scorePercent(15, 30) === 50 && D.scorePercent(99, 30) === 100 &&
   D.scorePercent(5, 0) === 0, "score percent bounded");
ok(D.hunterBadges(lb[0], 1).includes("Top 1") &&
   D.hunterBadges(lb[0], 1).includes("80%+ accepted"), "metric badges");
ok(D.hunterBadges(lb[1], 2).includes("First valid report"), "first valid badge");
// Static wiring + negative guards (QC): public surface must not leak.
ok(html.includes('id="sbProjectStats"') && html.includes('id="sbProjectClear"') &&
   html.includes('id="sbProjectResultCount"') && html.includes("Opportunities"),
   "opportunities stats/clear/count in page");
ok(html.includes('id="sbLeaderboardSearch"') && html.includes('id="sbHunterProfile"'),
   "leaderboard search + public profile in page");
ok(app.includes("renderProjectStats") && app.includes("showHunterProfile") &&
   app.includes("renderLeaderboard") && app.includes("project-layout") &&
   app.includes("project-mobile-cta"), "surface renderers wired");
ok(app.includes('.eq("status", "active")'),
   "directory query only active projects (RLS is the gate, not hidden buttons)");
// Negative: stats/profile code paths reference no sealed/private fields.
const statsBlock = app.slice(app.indexOf("function renderProjectStats"),
  app.indexOf("function renderProjects()"));
ok(!/payout|earner|ask|tier(?!_caps)|report_count/i.test(
     statsBlock.replace(/No payout totals[^\n]*/, "")),
   "stats show no payout/earner/ask/report-count");
const profileBlock = app.slice(app.indexOf("function showHunterProfile"),
  app.indexOf("function renderLeaderboard()"));
ok(!/\.email|wallet_address|\.title|sealed_ask|claim_amount/i.test(profileBlock),
   "public profile reads no email/wallet/title/amount fields");
ok(!/fully private|100% private|completely anonymous/i.test(html + app),
   "no fully-private overclaim");
const css = fs.readFileSync(path.join(__dirname, "../frontend/styles.css"), "utf8");
ok(css.includes(".project-mobile-cta") && css.includes("position:sticky") &&
   !/\.project-mobile-cta\{[^}]*position:fixed/.test(css),
   "mobile CTA sticky in-flow, never fixed overlay over form");
ok(css.includes("grid-template-columns:minmax(0,1fr) 320px"),
   "detail two-column desktop");
console.log("feature-parity: " + n + " PASS");
