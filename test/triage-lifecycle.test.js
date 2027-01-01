// SealedScope triage lifecycle / SLA queue / owner dashboard helpers
// (node test/triage-lifecycle.test.js)
const assert = require("node:assert");
const D = require("../frontend/dashboard.js");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const now = Date.parse("2027-01-10T00:00:00Z");
const R = (id, status, created, extra = {}) => ({
  id, title: id, status, created_at: created,
  projects: { name: "Alpha", sla_days: 7 }, ...extra,
});

// Lifecycle sets: needs_info/retesting open, duplicate/resolved decided,
// retesting/resolved still valid (points survive a confirmed fix).
ok(D.isOpen("needs_info") && D.isOpen("retesting") && !D.isOpen("approved"), "open set");
ok(D.isDecided("duplicate") && D.isDecided("resolved") && D.isDecided("approved"), "decided set");
ok(D.isValid("retesting") && D.isValid("resolved") && !D.isValid("duplicate"), "valid set");
ok(D.statusLabel("needs_info") === "Needs info", "label needs info");
ok(D.statusTone("submitted") === "new" && D.statusTone("approved") === "good" &&
   D.statusTone("rejected") === "bad" && D.statusTone("bogus") === "dead", "status pill tones");

// SLA: needs_info pauses the clock (waiting on Hunter), retest window
// runs from retest_requested_at, decided states have no deadline.
const waiting = R("w", "needs_info", "2027-01-01T00:00:00Z");
ok(D.slaState(waiting, now) === "waiting_hunter", "needs_info pauses SLA");
ok(D.deadlineLabel(waiting, now) === "waiting on Hunter", "waiting label");
const retest = R("r", "retesting", "2026-12-01T00:00:00Z",
  { retest_requested_at: "2027-01-09T00:00:00Z" });
ok(D.deadlineAt(retest) === Date.parse("2027-01-16T00:00:00Z"), "retest window");
ok(D.deadlineAt(R("d", "duplicate", "2027-01-01T00:00:00Z")) === null, "duplicate no deadline");
ok(D.deadlineAt(R("x", "resolved", "2027-01-01T00:00:00Z")) === null, "resolved no deadline");

// Queue: most overdue first, then due-soon, mine before others,
// waiting-on-Hunter after actionable, decided last.
const q = [
  R("decided", "resolved", "2027-01-09T00:00:00Z"),
  R("waiting", "needs_info", "2026-12-20T00:00:00Z"),
  R("fresh", "submitted", "2027-01-09T00:00:00Z", { assigned_to: "other" }),
  R("mine", "triaging", "2027-01-08T00:00:00Z", { assigned_to: "me" }),
  R("overdue2", "submitted", "2027-01-01T00:00:00Z"),
  R("overdue9", "submitted", "2026-12-25T00:00:00Z"),
];
const sorted = D.queueSort(q, now, "me").map(r => r.id);
ok(sorted[0] === "overdue9" && sorted[1] === "overdue2", "overdue first, worst first");
ok(sorted.indexOf("mine") < sorted.indexOf("fresh"), "mine before others on-track");
ok(sorted.indexOf("waiting") > sorted.indexOf("fresh"), "waiting after actionable");
ok(sorted[sorted.length - 1] === "decided", "decided last");

// Filters: mine includes unassigned open, overdue, status filters.
ok(D.queueFilter(q, "overdue", now, "me").length === 2, "overdue filter");
ok(D.queueFilter(q, "unassigned", now, "me").map(r => r.id).join() === "overdue2,overdue9",
  "unassigned filter");
ok(D.queueFilter(q, "needs_info", now, "me").length === 1, "status filter");
ok(D.queueFilter(q, "mine", now, "me").some(r => r.id === "mine"), "mine filter");

// Owner summary: lifecycle counts, workload, SLA breach, first response.
const rows = [
  R("a", "submitted", "2027-01-01T00:00:00Z"),                       // overdue, unassigned
  R("b", "needs_info", "2027-01-05T00:00:00Z", { assigned_to: "t1" }),
  R("c", "retesting", "2026-12-20T00:00:00Z",
    { assigned_to: "t1", retest_requested_at: "2027-01-09T00:00:00Z",
      first_triaged_at: "2026-12-21T00:00:00Z" }),
  R("d", "duplicate", "2027-01-02T00:00:00Z",
    { decided_at: "2027-01-03T00:00:00Z", first_triaged_at: "2027-01-02T12:00:00Z" }),
  R("e", "resolved", "2026-12-01T00:00:00Z",
    { decided_at: "2026-12-20T00:00:00Z" }),                          // breached SLA
];
const own = D.ownerSummary(rows, [{ name: "Alpha", status: "active" }], now);
ok(own.open === 3 && own.overdue === 1 && own.needsInfo === 1 &&
   own.retesting === 1 && own.duplicate === 1 && own.resolved === 1 &&
   own.valid === 2, "owner lifecycle counts");
const t1 = own.workload.find(w => w.assignee === "t1");
ok(t1.open === 2 && t1.needsInfo === 1 && t1.retesting === 1, "triager workload");
ok(own.workload.some(w => w.assignee === "unassigned" && w.overdue === 1),
  "unassigned workload");
ok(own.slaBreachRate === 0.5, "breach rate 1 of 2 decided");
ok(Math.abs(own.avgFirstResponseHours - 18) < 0.01, "avg first triage hours");
ok(own.projects[0].byStatus.duplicate === 1, "per-project byStatus");
ok(D.ownerSummary([], [], now).slaBreachRate === null, "empty owner summary");

console.log(`triage-lifecycle.test.js: ${n}/${n} PASS`);
