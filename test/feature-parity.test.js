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

console.log("feature-parity: " + n + " PASS");
