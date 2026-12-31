# SealedScope E2E dummy-account test — 2026-12-31 (updated)

Verdict: **sign-up blocker cleared.** Confirm-email is OFF
(`mailer_autoconfirm: true`), dummy accounts for all three roles exist
live and sign in. Remaining blocker to a usable flow: approve the dummy
Program (owner SQL only) and seed the honest example project. Until
then the public directory is still empty.

## Tested live this run (API, publishable key, no Yopi password/signing)
- `GET /auth/v1/settings` 200: email auth on, sign-up on,
  **`mailer_autoconfirm: true`** (confirm email off).
- Sign-up dummy accounts (credentials local mode 600 in `.e2e/creds.json`,
  gitignored; emails are `@example.com` dummies):
  - Researcher `sealedscope-e2e-researcher-1798706024@example.com`
    id `e2597626-158e-4672-9ae4-5dc3599be091` — session issued at once,
    email auto-confirmed, profile `role=researcher,
    requested_role=researcher, role_status=approved` (active immediately).
  - Admin `sealedscope-e2e-admin-1798706024@example.com`
    id `573c339e-ca1a-4b25-a0d9-f40543faf9bd` — profile
    `role=researcher, requested_role=admin, role_status=pending`
    (correct: waits for Program approval).
  - Program `sealedscope-e2e-program-1798706024@example.com`
    id `516c230d-25dc-43ef-891b-718417efd6d2` — profile
    `role=researcher, requested_role=program, role_status=pending`
    (correct: waits for owner approval).
- Sign-in with password: 200 + session for all three.
- Negative gates (all correctly denied):
  - Program self-promote via API PATCH: 400 `role can only be changed
    by the project owner or an approved Program (Admin requests only)`;
    profile unchanged after.
  - Pending Program create project: 403 RLS violation on `projects`.
  - Pending Admin calling `list_pending_admin_requests` RPC: 400
    `only an approved Program can list Admin requests`.
- Researcher reads: `projects` 200 `[]` (directory still empty),
  own `reports`/`messages` 200 `[]`.

## Exact next step (owner session, SQL Editor — browser task)
Approve the dummy Program, then run `supabase/seed-example-project.sql`
(honest testnet example, mock token, no real payout, vault
`0xe95eb427c9c3106177d86ab22858d791617e2c06`):

```sql
update public.profiles
   set role = 'program', requested_role = 'program',
       role_status = 'approved', role_decided_at = now()
 where email = 'sealedscope-e2e-program-1798706024@example.com'
   and requested_role = 'program' and role_status = 'pending';
-- then run supabase/seed-example-project.sql in full
select slug, name, status, vault_address from public.projects;
```

Expected: 1 row updated; seed inserts/activates
`sealedscope-example` / "SealedScope Example (testnet)".

## After that (API-testable without signing)
1. Program signs in, approves Admin via `approve_admin_request` RPC
   (UI panel Admins), assigns Admin to the example project.
2. Researcher submits a web report to the active project; Admin reads
   it, chat works; cross-role RLS negatives re-checked live.
3. On-chain submit/blind-approve/claim still need a real wallet +
   tBNB + browser FHE SDK test (signing = human step).

## History
Earlier today sign-up failed: `mailer_autoconfirm: false` + free-mailer
`429 over_email_send_rate_limit`, no accounts created. Turning confirm
email off fixed it; the same dummy credentials then signed up cleanly.
Migrations `migration-audit-fixes.sql` + `migration-platform-gaps.sql`
were run live after that (owner session).

## Flow test after Program approve + seed (2026-12-31, live API)
Program approved, example project active in directory (anon sees it).
- Program `list_pending_admin_requests` 200, `approve_admin_request` 200,
  Admin profile now `admin/admin/approved`; `list_admins` 200.
- Researcher web report insert (no RETURNING) 201, structured fields ok;
  Program reads report 200; chat researcher<->Program insert/read 201/200.
- **BUG 1 (blocks UI): assign Admin always 403 RLS.** Policy subquery on
  `profiles` is subject to own-row RLS, so Program never sees Admin row.
- **BUG 2 (blocks UI): report insert with `.select("id")` (frontend path)
  always 403 RLS.** RETURNING needs SELECT policy on the new row;
  `can_access_report(id)` subquery cannot see the just-inserted row.
- Fix ready, not yet run live: `supabase/migration-e2e-rls-fixes.sql`
  (security-definer `is_approved_admin_id`, direct `researcher_id` check
  in `reports_select`); `schema.sql` patched to match. Owner session must
  run it in SQL Editor, then re-test assign + Admin read/chat + submit.
- RLS negatives all correct: anon reports/messages/profiles 401;
  outsider researcher read report/chat `[]`, chat insert 403, approve
  RPC 400; researcher approve RPC 400; unassigned Admin read report `[]`,
  chat insert 403; researcher/Program/unassigned-Admin status updates
  change nothing (status stayed `submitted`); `approved_tier` select 403.
- Dummy reports created: `168cf174-1357-4feb-9aab-6d9713f64d36` (minimal,
  chat thread), `abbc7a58-a1ba-4757-b8ef-870847426c8d` (structured).
