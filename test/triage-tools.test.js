// Bulk triage + saved views + internal notes + Owner approval
// (node test/triage-tools.test.js)
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const D = require("../frontend/dashboard.js");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const R = (id, status, extra = {}) => ({ id, title: id, status,
  created_at: "2027-01-01T00:00:00Z", project_id: "p1",
  projects: { name: "Alpha", sla_days: 7 }, ...extra });

// Bulk eligibility: only triaging/needs_info, only from open
// triage states, never same-state, never decided/retesting.
ok(D.BULK_STATUSES.join() === "triaging,needs_info", "bulk statuses narrow");
for (const bad of ["approved", "rejected", "claimed", "duplicate", "resolved", "submitted"])
  ok(!D.bulkStatusEligible(R("a", "submitted"), bad), "no bulk " + bad);
ok(D.bulkStatusEligible(R("a", "submitted"), "triaging"), "submitted->triaging");
ok(D.bulkStatusEligible(R("a", "triaging"), "needs_info"), "triaging->needs_info");
ok(D.bulkStatusEligible(R("a", "needs_info"), "triaging"), "needs_info->triaging");
ok(!D.bulkStatusEligible(R("a", "triaging"), "triaging"), "same state no-op blocked");
for (const st of ["approved", "claimed", "rejected", "duplicate", "resolved", "retesting"])
  ok(!D.bulkStatusEligible(R("a", st), "triaging"), st + " not bulk-movable");
ok(D.bulkAssignEligible(R("a", "retesting")) &&
   !D.bulkAssignEligible(R("a", "approved")) &&
   !D.bulkAssignEligible(R("a", "claimed")), "assign open queue only");

// Bulk plan: per-report reason mandatory, errors point per item.
const good = D.bulkPlan([
  { report: R("a", "submitted"), reason: "repro confirmed" },
  { report: R("b", "triaging"), reason: "need version info" },
], "needs_info");
ok(good.ok && good.errors.length === 0, "valid bulk plan");
const noReason = D.bulkPlan([
  { report: R("a", "submitted"), reason: "ok reason" },
  { report: R("b", "submitted"), reason: "  " },
], "triaging");
ok(!noReason.ok && noReason.errors.length === 1 &&
   noReason.errors[0].id === "b", "missing per-report reason flagged on that item");
ok(!D.bulkPlan([], "triaging").ok, "empty bulk blocked");
ok(!D.bulkPlan([{ report: R("a", "submitted"), reason: "x".repeat(1001) }],
  "triaging").ok, "overlong reason blocked");
ok(!D.bulkPlan([{ report: R("a", "approved"), reason: "valid reason" }],
  "triaging").ok, "approved report blocked in plan");

// Partial failure summary is honest.
const sum = D.bulkSummary([
  { id: "a", ok: true }, { id: "b", ok: false }, { id: "c", ok: true }]);
ok(sum.done === 2 && sum.failed === 1 && !sum.allDone &&
   sum.failedIds.join() === "b", "partial failure summary");
ok(D.bulkSummary([{ id: "a", ok: true }]).allDone, "all done only when all ok");
ok(!D.bulkSummary([]).allDone, "empty is not all-done");

// Sort orders a saved view can pin.
const rows = [
  R("old", "submitted", { created_at: "2027-01-01T00:00:00Z" }),
  R("new", "submitted", { created_at: "2027-01-05T00:00:00Z" }),
  R("mid", "submitted", { created_at: "2027-01-03T00:00:00Z" }),
];
ok(D.sortReports(rows, "newest").map(r => r.id).join() === "new,mid,old", "newest sort");
ok(D.sortReports(rows, "oldest").map(r => r.id).join() === "old,mid,new", "oldest sort");
ok(D.sortReports(rows, "deadline").map(r => r.id).join() === "old,mid,new",
   "deadline soonest first");
ok(D.sortReports(rows, "bogus", Date.parse("2027-01-06T00:00:00Z"), "me")
     .length === 3, "unknown sort falls back to queue");

// Saved views: normalize, dedupe, cap, overwrite by name.
const pid = "123e4567-e89b-12d3-a456-426614174000";
const v = D.normalizeView({ name: " Overdue ", status: "submitted",
  projectId: pid, search: "xss", queue: "overdue", sort: "deadline" });
ok(v.name === "Overdue" && v.projectId === pid && v.queue === "overdue" &&
   v.sort === "deadline", "view normalized");
const vBad = D.normalizeView({ name: "A", status: "bogus",
  projectId: "not-a-uuid", queue: "bogus", sort: "bogus" });
ok(vBad.status === "" && vBad.projectId === "" && vBad.queue === "all" &&
   vBad.sort === "queue", "bogus view fields fall back safe");
ok(D.normalizeView({ name: "  " }) === null, "nameless view rejected");
ok(D.parseViews("not json").length === 0, "bad storage parses empty");
ok(D.parseViews(JSON.stringify([v, { ...v, name: "overdue" }, vBad])).length === 2,
   "duplicate view names deduped");
let views = [];
for (let i = 0; i < D.VIEW_LIMIT; i++)
  views = D.upsertView(views, { name: "v" + i });
ok(views.length === D.VIEW_LIMIT, "views fill to cap");
ok(D.upsertView(views, { name: "one more" }) === null, "cap blocks new view");
const overwritten = D.upsertView(views, { name: "V0", status: "triaging" });
ok(overwritten.length === D.VIEW_LIMIT &&
   overwritten[0].status === "triaging", "same name overwrites at cap");

// Internal note cap.
ok(D.NOTE_MAX === 2000, "note cap 2000");
ok(D.noteError("") && D.noteError("   "), "empty note rejected");
ok(D.noteError("x".repeat(2001)), "overlong note rejected");
ok(D.noteError("looks like dup of #12, checking") === null, "normal note ok");

// Migration + schema: RLS is the guard, not UI hiding.
const mig = read("supabase/migration-triage-tools.sql");
const schema = read("supabase/schema.sql");
for (const needle of [
  "create table if not exists public.report_internal_notes",
  "check (char_length(btrim(body)) between 1 and 2000)",
  "create or replace function public.is_report_triager(rid uuid)",
  "join public.project_admins pa",
  "and public.is_approved_admin()",
  "create policy report_internal_notes_select",
  "using (public.is_report_triager(report_id))",
  "with check (author_id = auth.uid() and public.is_report_triager(report_id))",
  "using (author_id = auth.uid() and public.is_report_triager(report_id))",
  "revoke all on public.report_internal_notes from public, anon;",
  "grant select, insert, update, delete on public.report_internal_notes to authenticated;",
  "internal note author/report cannot change",
  "create or replace function public.list_assignable_triagers()",
  "only an approved Triager can list assignable Triagers",
  "create or replace function public.list_pending_program_requests()",
  "only an approved Project Owner can list Project Owner requests",
  "and p.id <> auth.uid()",
  "create or replace function public.decide_program_request(target uuid, approve boolean)",
  "Project Owner cannot decide its own role request",
  "not a pending Project Owner request",
  "values (target, 'program', case when approve then 'approved' else 'rejected' end, actor);",
  "revoke execute on function public.decide_program_request(uuid, boolean) from public, anon, authenticated;",
  "grant execute on function public.approve_program_request(uuid) to authenticated;",
  "grant execute on function public.reject_program_request(uuid) to authenticated;",
  // guard trigger re-validates the exact program transition
  "old.requested_role = 'program'",
  "new.role = 'program' and new.requested_role = 'program'",
]) {
  ok(mig.includes(needle), "migration has: " + needle.slice(0, 64));
  ok(schema.includes(needle), "schema aligned: " + needle.slice(0, 64));
}
// Notes policies never open to owner/hunter/anon lanes.
const notesBlock = mig.slice(mig.indexOf("report_internal_notes_select"),
  mig.indexOf("list_assignable_triagers"));
ok(!/owns_project|researcher_id|to anon/.test(notesBlock),
   "notes RLS has no owner/hunter/anon lane");

// Frontend wiring.
const app = read("frontend/supabase-app.js");
const html = read("frontend/index.html");
for (const id of ["sbBulkBar", "sbBulkCount", "sbBulkAssignee", "sbBulkAssign",
                  "sbBulkStatus", "sbBulkReasons", "sbBulkApplyStatus",
                  "sbBulkResults", "sbBulkSelectVisible", "sbBulkClear",
                  "sbSavedViews", "sbViewName", "sbSaveView", "sbViewList",
                  "sbReportProjectFilter", "sbReportSort",
                  "sbPendingPrograms"])
  ok(html.includes('id="' + id + '"'), "html has " + id);
ok(html.includes('<option value="triaging">Triaging</option>') &&
   html.includes('<option value="needs_info">Needs info'),
   "bulk status options are triaging/needs_info only");
const bulkStatusBlock = html.slice(html.indexOf('id="sbBulkStatus"'),
  html.indexOf('id="sbBulkReasons"'));
ok(!/approved|rejected|claimed/.test(bulkStatusBlock),
   "no bulk approve/reject/claim option exists");
ok(html.includes("they are never bulked"), "bulk limits stated in UI");
for (const needle of [
  'sb.rpc("assign_report"', 'sb.rpc("triage_report"',
  "p_expected_status: it.report.status",
  "bulkPlan(items, status)", "bulkSummary(results)",
  "still selected",
  'sb.rpc("list_assignable_triagers")',
  "sealedscope.savedViews.", "applyView", "upsertView(loadViews()",
  'sb.from("report_internal_notes")',
  "Internal notes (Triagers only)",
  "note.author_id === me.id",
  'sb.rpc("list_pending_program_requests")',
  '"approve_program_request"', '"reject_program_request"',
  "migration-triage-tools.sql",
]) ok(app.includes(needle), "app wiring: " + needle);
// Bulk code path must not touch on-chain approve/reject/claim.
const bulkBlock = app.slice(app.indexOf("async function bulkAssign()"),
  app.indexOf("// Saved views: device-local"));
ok(!/approveOnchain|rejectOnchain|claimOnchain|verifyVaultTransition/.test(bulkBlock),
   "bulk never calls on-chain transitions");
// Internal notes panel only renders for Triagers.
ok(/loadInternalNotes[\s\S]{0,200}isTriagerNow\(\)/.test(app),
   "notes panel gated to Triager in UI (RLS is the guard)");
// Saved views are device-local: localStorage, no server write.
const viewsBlock = app.slice(app.indexOf("const viewsKey"),
  app.indexOf("// ---- Internal notes"));
ok(viewsBlock.includes("localStorage") && !/sb\.from|sb\.rpc/.test(viewsBlock),
   "saved views device-local only");

console.log("triage-tools: " + n + " PASS");
