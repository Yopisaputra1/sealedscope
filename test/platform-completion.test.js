// Platform completion backend batch (node test/platform-completion.test.js)
// Static verification of migration-platform-completion.sql, its
// schema.sql append, the platform-api Edge Function and the docs.
// No live database is touched: RLS/RPC behaviour is asserted from
// the SQL text that will run in the Supabase SQL Editor.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const mig = read("supabase/migration-platform-completion.sql");
const schema = read("supabase/schema.sql");
const fn = read("supabase/functions/platform-api/index.ts");
const setup = read("SUPABASE-SETUP.md");
const matrix = read("FEATURE-MATRIX.md");
const config = read("supabase/config.toml");

// schema.sql carries the whole migration verbatim (append pattern).
ok(schema.includes(mig.trim()), "schema.sql appends migration verbatim");
ok(schema.includes(
  "-- Platform completion batch (same as migration-platform-completion.sql)."),
  "schema append labelled");

// ---- 1) project_watchlist: own-only, visible projects only ----
for (const needle of [
  "create table if not exists public.project_watchlist",
  "primary key (user_id, project_id)",
  "create or replace function public.can_watch_project(pid uuid)",
  "(p.status = 'active' and p.visibility = 'public')",
  "or p.owner_id = auth.uid()",
  "or public.is_project_admin(pid)",
  "and public.is_invited_hunter(pid)",
  "create policy project_watchlist_select",
  "create policy project_watchlist_insert",
  "with check (user_id = auth.uid()\n              and public.can_watch_project(project_id))",
  "create policy project_watchlist_delete",
  "revoke all on public.project_watchlist from public, anon;",
  "grant select, insert, delete on public.project_watchlist to authenticated;",
  "watchlist limit reached (200 projects)",
]) ok(mig.includes(needle), "watchlist: " + needle.slice(0, 60));
ok(!/create policy project_watchlist_update/.test(mig),
   "watchlist has no update policy");

// ---- 2) public profile opt-in + hall of fame ----
for (const needle of [
  "add column if not exists skills text[] not null default '{}'",
  "add column if not exists public_profile boolean not null default false",
  "check (bio is null or char_length(bio) <= 280)",
  "coalesce(cardinality(v), 0) <= 10",
  "char_length(btrim(s)) not between 1 and 32",
  "create or replace function public.sanitize_public_text",
  "create trigger guard_public_profile_fields",
  "raise exception 'bio must be at most 280 characters'",
  "raise exception 'at most 10 skills'",
  "raise exception 'each skill must be at most 32 characters'",
  "create or replace function public.update_my_public_profile(",
  "grant update (skills, public_profile) on public.profiles to authenticated;",
  "create or replace function public.hall_of_fame(p_limit int default 50)",
  "select * from public.hunter_leaderboard(",
  "create or replace function public.hunter_public_profile(p_pseudonym text)",
  "and p.public_profile is true",
  "public.chain_tx_verifications",
]) ok(mig.includes(needle), "public profile: " + needle.slice(0, 60));

// Public RPC bodies must never reference private fields.
for (const name of ["hall_of_fame", "hunter_public_profile"]) {
  const start = mig.indexOf("create or replace function public." + name);
  const body = mig.slice(start, mig.indexOf("$$;", start));
  for (const banned of ["email", "wallet", "approved_tier", "tier_caps",
                        "sealed_ask_ref", "r.title", "summary"]) {
    ok(!body.includes(banned), name + " never touches " + banned);
  }
}

// ---- 3) Program global-power tightening ----
for (const needle of [
  "AUDIT (schema.sql before this migration)",
  "create or replace function public.owns_any_project()",
  "create or replace function public.list_hunters()",
  "pr.owner_id = auth.uid()",
  "create or replace function public.invite_hunter_to_project(",
  "pseudonym is ambiguous",
  "create or replace function public.list_admins()",
  "create or replace function public.list_assignable_triagers_for_project(",
  "using (decided_by = auth.uid() or target_id = auth.uid())",
  "select p.id, null::text, p.display_name, p.role_requested_at",
  "only an approved Project Owner with a project can decide Admin requests",
  "only an approved Project Owner with a project can decide Project Owner requests",
  "only an approved Project Owner with a project can revoke an Admin",
]) ok(mig.includes(needle), "global power: " + needle.slice(0, 60));
// Triager-assigned / Hunter-own paths are not redefined away here.
ok(!mig.includes("create policy reports_select"), "reports RLS untouched");
ok(!mig.includes("create or replace function public.can_access_report"),
   "can_access_report untouched");
ok(!mig.includes("create or replace function public.is_project_admin"),
   "is_project_admin untouched");

// ---- 4) attachment quotas ----
for (const needle of [
  "new.size_bytes > 10485760",
  "report_files >= 10",
  "report_bytes + new.size_bytes > 52428800",
  "project_bytes + new.size_bytes > 524288000",
  "uploader_bytes + new.size_bytes > 262144000",
  "from storage.objects o",
  "new.size_bytes := actual_bytes;",
  "hashtextextended('attach-project:' || pid::text, 23)",
  "hashtextextended('attach-uploader:' || new.uploader_id::text, 23)",
  "storage_path must start with the report id folder",
]) ok(mig.includes(needle), "attachment quota: " + needle.slice(0, 60));

// ---- 5) email outbox dead-letter/backoff, service-role only ----
for (const needle of [
  "add column if not exists max_attempts int not null default 5",
  "add column if not exists dead_letter_at timestamptz",
  "'skipped', 'dead_letter'",
  "create or replace function public.fail_email_outbox(",
  "interval '5 minutes'",
  "interval '6 hours'",
  "create or replace function public.requeue_dead_letter_email(p_id uuid)",
  "grant execute on function public.claim_email_outbox(int) to service_role;",
  "grant execute on function public.fail_email_outbox(uuid, text)",
  "grant execute on function public.complete_email_outbox(uuid, boolean, text)",
  "current_setting('app.email_cron_url', true)",
  "pg_available_extensions",
  "cron.schedule(",
  "email cron skipped",
]) ok(mig.includes(needle), "email outbox: " + needle.slice(0, 60));
for (const rpc of ["claim_email_outbox(int)", "fail_email_outbox(uuid, text)",
                   "requeue_dead_letter_email(uuid)"]) {
  ok(mig.includes("revoke all on function public." + rpc),
     rpc + " revoked from clients");
}
ok(setup.includes("Outbox scheduling fallback"), "setup documents cron fallback");
ok(setup.includes("app.email_cron_url"), "setup documents cron settings");

// ---- 6) API keys: hash only, plaintext once, read-only scopes ----
for (const needle of [
  "create table if not exists public.api_keys",
  "key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$')",
  "scopes <@ array['projects:read', 'leaderboard:read',",
  "revoke all on public.api_keys from public, anon, authenticated;",
  "create or replace function public.create_api_key(",
  "plain := 'ss_live_' || encode(extensions.gen_random_bytes(32), 'hex');",
  "encode(sha256(convert_to(plain, 'UTF8')), 'hex')",
  "api key limit reached (10 active keys)",
  "create or replace function public.list_my_api_keys()",
  "create or replace function public.revoke_api_key(p_id uuid)",
  "create or replace function public.verify_api_key(p_key text)",
  "grant execute on function public.verify_api_key(text) to service_role;",
  "row.expires_at <= now()",
]) ok(mig.includes(needle), "api keys: " + needle.slice(0, 60));
const listKeys = mig.slice(mig.indexOf("list_my_api_keys()"),
  mig.indexOf("revoke_api_key"));
ok(!listKeys.includes("key_hash"), "list_my_api_keys never returns the hash");

// ---- 6b) webhooks: own-project, secret server-only, outbox ----
for (const needle of [
  "create table if not exists public.webhook_subscriptions",
  "secret text not null check (secret ~ '^whsec_[0-9a-f]{64}$')",
  "revoke all on public.webhook_subscriptions from public, anon, authenticated;",
  "create or replace function public.create_webhook_subscription(",
  "only the Project Owner of this project can add webhooks",
  "webhook limit reached for this project (5)",
  "create or replace function public.list_my_webhook_subscriptions()",
  "create or replace function public.delete_webhook_subscription(p_id uuid)",
  "create table if not exists public.webhook_outbox",
  "revoke all on public.webhook_outbox from public, anon, authenticated;",
  "create trigger webhook_on_report after insert or update of status",
  "create trigger webhook_on_message after insert on public.messages",
  "create or replace function public.claim_webhook_outbox(p_limit int default 20)",
  "create or replace function public.fail_webhook_outbox(",
  "create or replace function public.complete_webhook_outbox(p_id uuid)",
  "grant execute on function public.claim_webhook_outbox(int) to service_role;",
]) ok(mig.includes(needle), "webhooks: " + needle.slice(0, 60));
const listHooks = mig.slice(mig.indexOf("list_my_webhook_subscriptions()"),
  mig.indexOf("delete_webhook_subscription"));
ok(!listHooks.includes("secret"), "list webhooks never returns the secret");
const payload = mig.slice(mig.indexOf("enqueue_webhook_event("),
  mig.indexOf("webhook_on_report()"));
for (const banned of ["title", "email", "wallet", "tier", "amount",
                      "sealed", "summary", "body"]) {
  ok(!payload.includes("'" + banned + "'"),
     "webhook payload has no " + banned);
}

// ---- 6c) platform-api Edge Function ----
for (const needle of [
  "verify_api_key",
  "projects:read", "leaderboard:read", "reports:read",
  "read-only api: GET only",
  "invalid, expired or revoked api key",
  "hall_of_fame",
  "x-sealedscope-signature",
  "sha256=${signature}",
  "claim_webhook_outbox", "fail_webhook_outbox", "complete_webhook_outbox",
  "isPrivateHost",
  'redirect: "manual"',
  "AbortSignal.timeout(10_000)",
  "CRON_SECRET",
]) ok(fn.includes(needle), "platform-api: " + needle.slice(0, 60));
// tier_caps is a public directory field and is allowed on /projects.
for (const banned of ["sealed_ask_ref", "approved_tier",
                      "select(\"*\")", ".insert(", ".update(", ".delete("]) {
  ok(!fn.includes(banned), "platform-api never touches " + banned);
}
ok(config.includes("[functions.platform-api]"), "config registers platform-api");
ok(/\[functions\.platform-api\]\nverify_jwt = false/.test(config),
   "platform-api verify_jwt=false (own auth)");

// ---- 7) 2FA documented, no fake backend ----
ok(mig.includes("2FA: no backend change"), "migration notes 2FA");
ok(setup.includes("supabase.auth.mfa.enroll"), "setup documents MFA flow");
ok(matrix.includes("Supabase Auth MFA"), "matrix honest about 2FA");

// Docs/matrix honesty: built, not live.
ok(setup.includes("migration-platform-completion.sql"), "setup step present");
ok(matrix.includes("migration-platform-completion.sql"), "matrix needs migration");
ok(matrix.includes("built, not live"), "matrix says built not live");

console.log(`platform-completion.test.js: ${n}/${n} PASS`);
