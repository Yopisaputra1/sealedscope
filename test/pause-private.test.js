// Pause-submissions + private/invite-only programs
// (node test/pause-private.test.js)
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const D = require("../frontend/dashboard.js");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

// Pure gate logic: active + switch on. Pre-migration rows default open.
ok(D.submissionsOpen({ status: "active" }), "legacy row open");
ok(D.submissionsOpen({ status: "active", submissions_open: true }), "open switch");
ok(!D.submissionsOpen({ status: "active", submissions_open: false }), "paused switch closes");
ok(!D.submissionsOpen({ status: "paused", submissions_open: true }), "paused status closes");
ok(!D.submissionsOpen({ status: "draft" }) && !D.submissionsOpen(null), "draft/null closed");
ok(D.isPrivate({ visibility: "private" }) && !D.isPrivate({ visibility: "public" }) &&
   !D.isPrivate({}), "visibility flag");

// Badges tell the truth per state.
ok(D.projectBadges({ status: "active", submissions_open: false })[0] === "Submissions paused",
   "paused badge");
ok(D.projectBadges({ status: "active", visibility: "private" })
     .includes("Private · invite-only"), "private badge");
ok(D.projectBadges({ status: "active" })[0] === "Open", "open badge (never Live on a testnet demo)");

// Stats/filter counts exclude paused from "open".
const rows = [
  { slug: "a", status: "active", tier_caps: [0, 1, 2, 3, 4] },
  { slug: "b", status: "active", submissions_open: false, tier_caps: [0, 1, 2, 3, 4] },
  { slug: "c", status: "active", visibility: "private", tier_caps: [0, 1, 2, 3, 9] },
];
ok(D.projectStats(rows).open === 2, "stats open excludes paused");
ok(D.filterProjects(rows, { submissions: "open" }, new Set()).length === 2, "submissions facet excludes paused");

// Migration: server-side gates, not UI hiding.
const mig = read("supabase/migration-pause-private.sql");
const schema = read("supabase/schema.sql");
for (const needle of [
  "add column if not exists submissions_open boolean not null default true",
  "check (visibility in ('public', 'private'))",
  "create table if not exists public.project_hunters",
  "create policy projects_select",
  "visibility = 'public')\n         or owner_id = auth.uid()",
  "and p.submissions_open",
  "or public.is_invited_hunter(p.id)",
  "create trigger guard_report_project_open before insert on public.reports",
  "submissions are paused by the Project Owner",
  "private, invite-only program",
  "create or replace function public.set_project_submissions",
  "only the approved Project Owner of this project can pause",
  "create or replace function public.list_hunters()",
  "and pr.visibility = 'public'",
  // Anon directory reads call is_invited_hunter via the projects policy;
  // without this grant they fail permission-denied (function is false
  // when auth.uid() is null, so the grant leaks nothing).
  "grant execute on function public.is_invited_hunter(uuid) to anon;",
]) {
  ok(mig.includes(needle), "migration has: " + needle.slice(0, 60));
  ok(schema.includes(needle), "schema aligned: " + needle.slice(0, 60));
}
// Invite insert is owner-only and Hunter-only; delete owner or self.
ok(/project_hunters_insert[\s\S]*?owns_project\(project_id\)[\s\S]*?is_researcher_id\(hunter_id\)/.test(mig),
   "invite insert owner+hunter gated");
ok(/project_hunters_delete[\s\S]*?hunter_id = auth\.uid\(\) or public\.owns_project/.test(mig),
   "invite delete owner or self");
// Chat follows visibility.
ok(/can_read_project_chat[\s\S]*?visibility = 'private'[\s\S]*?is_invited_hunter/.test(mig),
   "private chat invite-gated");

// Frontend wiring: owner controls, invite panel, submit guard pre-tx.
const app = read("frontend/supabase-app.js");
const html = read("frontend/index.html");
for (const needle of [
  'sb.rpc("set_project_submissions"',
  '"Pause submissions"', '"Resume submissions"',
  '"Make private"', '"Make public"',
  'sb.from("project_hunters")',
  'sb.rpc("list_hunters")',
  "Submissions are paused for this project",
  "no on-chain transaction was sent",
  "submissions_open,visibility",
]) ok(app.includes(needle), "app wiring: " + needle);
for (const id of ["sbProjVisibility", "sbInviteProject", "sbInviteHunterName", "sbInviteHunterList",
                  "sbInviteBtn", "sbProjectHunters"])
  ok(html.includes('id="' + id + '"'), "html has " + id);
// Paused detail page shows no submit form to Hunters.
ok(app.includes('me.role==="researcher" && !subsOpen(pr)'), "paused hides form branch");

console.log("pause-private: " + n + " PASS");
