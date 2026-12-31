# SealedScope E2E dummy-account test — 2026-12-31

Verdict: **real-user flow is blocked at step 1 (sign-up).** Concept/proof
are real; a new person cannot get in today. Fix that before features.

## What was actually tested live (API, publishable key, no Yopi password/signing)
- `GET /auth/v1/settings` 200: email auth on, sign-up on,
  `mailer_autoconfirm: false` (email confirmation mandatory).
- Anon directory: `GET /rest/v1/projects` 200 with **empty list** —
  no active project exists live, so a Researcher has nothing to report to.
- Anon `reports` 401 permission denied (RLS works).
- Sign-up dummy researcher/admin/program accounts: **failed**.
  Exact error on retry: `429 over_email_send_rate_limit —
  "email rate limit exceeded"`. Sign-in afterwards:
  `400 invalid_credentials` (no usable account was created).
  Supabase free mailer quota is exhausted; every new user hits this.

## Exact blockers, in flow order
1. **Sign-up email**: confirmation required + free-mailer rate limit
   (429). Real fix options: (a) owner turns off "Confirm email" in
   Supabase Auth settings for the testnet demo, or (b) configure custom
   SMTP. Dashboard action, owner session only — cannot be done via API
   with the publishable key.
2. **No approved Program account** exists, and Program approval is
   SQL-only (no owner UI). Without it nobody can create a project, so
   the directory stays empty and Researcher/Admin flows cannot start.
3. **Example project seed** is ready but cannot run until blocker 2 is
   cleared: `supabase/seed-example-project.sql` (honest testnet example,
   mock token, no real payout; raises a clear error if no approved
   Program exists).
4. Migrations `migration-audit-fixes.sql` + `migration-platform-gaps.sql`
   still need to run live (dashboard SQL Editor).
5. After accounts exist: deploy/fund/submit/approve/claim still need a
   real wallet + tBNB + browser FHE SDK test (signing = human step).

## Unblock sequence for the owner session (browser, ~10 min)
1. Supabase Dashboard > Authentication > Providers > Email:
   turn OFF "Confirm email" (testnet demo) — or add custom SMTP.
2. Authentication > Users > Add user: create dummy Program, Admin,
   Researcher users (auto-confirm), passwords set by owner.
3. SQL Editor: approve the Program profile
   (`update profiles set role='program', requested_role='program',
   role_status='approved' where email='...';`), run the two pending
   migrations, then `seed-example-project.sql`.
4. Then E2E can run: Program approves Admin in UI, assigns Admin to the
   example project, Researcher submits, Admin blind-approves, claim.

## Usability fix shipped with this test (local, needs push)
- Auth errors are now plain-language with the next step (rate limit /
  email not confirmed / wrong credentials / already registered)
  instead of raw "Auth failed: ...".
- "Resend confirmation email" button added to the sign-in card.
- `frontend/` and `docs/` kept identical; `node --check` passes.

Dummy credentials from the failed sign-up attempts are stored locally
mode 600 under `.e2e/` (gitignored area; accounts do not exist).
