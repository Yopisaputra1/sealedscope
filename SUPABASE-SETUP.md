# SealedScope real app — Supabase setup (free, about 10 minutes)

Real email login, Program / Admin / Researcher roles, reports and realtime
chat. Cost: $0 on the free tier. The project owner creates the account and
project — nobody creates an account in someone else's name.

## Setup steps

1. Open https://supabase.com → **Start your project** → sign up / sign in
   (GitHub or email). Create a **New project** (free): name `sealedscope`,
   keep the database password to yourself (never send it in chat), pick the
   nearest region (for example Singapore). Wait for the project to finish
   provisioning.
2. Left menu **SQL Editor** → **New query** → paste the full contents of
   [`supabase/schema.sql`](supabase/schema.sql) → **Run**.
   This creates the `profiles`, `reports` and `messages` tables, per-role
   row-level security, and realtime. It is safe to run again.
3. Menu **Authentication → Sign In / Providers → Email**: make sure it is
   enabled. For a quick test you may turn **Confirm email** off first (turn
   it back on before any public use).
4. Menu **Settings → API**: copy the **Project URL** and the
   **anon / publishable key**. Paste them into `frontend/config.js` **and**
   `docs/config.js` (the two files are identical; `docs/` is the copy live
   on GitHub Pages):

   ```js
   window.SEALEDSCOPE_SUPABASE = {
     url: "https://xxxx.supabase.co",
     anonKey: "eyJ...",
   };
   ```

   The anon key is safe to expose in the browser — row-level security is
   what protects the data. **Never** paste the `service_role` key into any
   file or chat.
5. Commit/push both config files. While the config is empty, the site
   automatically runs as the local demo.
6. Open the site → **Real app** panel. Before sign-up each user picks a
   role: **Researcher** is active immediately; **Program** / **Admin** are
   saved as a pending request (`requested_role`, `role_status='pending'`)
   and grant nothing — no staff tools, no reading other people's reports —
   until approved. Nobody can self-promote, in the UI or via API.
7. **Admin requests are approved by the Program in the web UI**: sign in as
   an approved Program → **Admins** panel → **Approve** / **Reject** a
   pending request, or **Revoke** a current Admin. Pending Admin requests
   expire after 14 days (reject, then they re-request). Every decision is
   audit-logged in `role_audit` with who decided. Revoking works
   immediately, even for sessions already signed in (RLS reads the profile
   on every query). A Program can only decide Admin requests — never
   Program requests, never itself.
   **Program requests stay owner-only**: approve in the **SQL Editor**
   (replace the email):

   ```sql
   update public.profiles
      set role = requested_role, role_status = 'approved'
    where email = 'person@example.com' and role_status = 'pending';
   ```

   Reject instead: `update public.profiles set requested_role='researcher',
   role_status='approved' where email='person@example.com';`

   On an already-live project, run each migration once in the SQL Editor:
   `supabase/migration-role-request.sql`, then
   `supabase/migration-program-adds-admin.sql` (Program-approves-Admin
   RPCs, audit log, expiry, revoke), then
   `supabase/migration-multi-project.sql` (projects directory,
   project-bound reports, per-project Admins), then
   `supabase/migration-auto-vault.sql` (per-project vault deploy/fund
   from the Program's own wallet, locked vault binding, audit log), then
   `supabase/migration-role-profiles.sql` (role profiles, decision
   history, disputes, auditor grant lookup).

8. **Many projects**: an approved Program signs in → **My projects** →
   create Project A, Project B, … (name, slug, description, public scope,
   tier caps, status). Set a project **Active** and it appears in the
   public **Projects** directory (search + detail; only name/scope/tier
   caps/status are public). The Solana/Bitcoin cards there are labelled
   team-made examples/demos — not official programs, not open for reports.
   Assign approved Admins per project in **Project Admins**. A Researcher
   picks a project when submitting; the report is bound to that project.
   Only that project's Program owner and its assigned Admins can read or
   triage it — cross-project access is denied by RLS, including direct
   API calls.
8b. **Vault per project (testnet, mock token)**: set the Admin/Triager
   wallet (and optional Auditor wallet) on the project, then click
   **Deploy vault (wallet)** — the Program's own wallet deploys the locked
   `SealedScopeVault` template on BSC testnet (chain 97) with the project
   caps; `vault_address`, deploy tx and Program wallet are saved
   automatically (owner-only RLS, locked once set). Click **Fund vault**
   to mint/wrap cUSDCMock and fund encrypted. A Researcher then submits
   severity + ask sealed on-chain from their wallet, the Admin approves a
   tier blind from the Triager wallet, and the Researcher claims once.
   Every step is an explicit wallet confirmation — no server key, no
   automatic signing. Steps are audit-logged in `vault_events`.
8c. **Role profiles**: after sign-in, **My profile** shows each role its
   own view. Researcher: pseudonym, self-declared wallet (not
   signature-verified yet, deliberately not unique), bio, and reputation
   **points** (10 per valid report + 5 per tier level), valid count,
   highest tier and accepted ratio — never money; ask/claim amounts are
   stored nowhere and shown nowhere. Program: its projects with scope,
   tier caps, vault, fund events (count + last tx; amount stays
   encrypted), assigned Admins and auditor disclosure. Admin: assigned
   projects, append-only decision history (status/tier + written reason;
   rejecting requires a reason), and disputes. A Researcher may appeal
   once per report after an approve/reject decision; a second reviewer
   (an assigned Admin who did not make the original decision) resolves
   it — overturned means they re-decide with the normal tools, logging a
   fresh decision. The **Auditor** page also has a public grant lookup
   by wallet: which active projects disclosed that auditor, receipt-only
   scope, permanent ACL, consent-by-submitting — public disclosure data
   only, no reports or amounts. Profiles are own-row-only via the API;
   cross-role views go through the narrow `my_profile()` /
   `auditor_profile()` RPCs.
9. Test the flow: sign in as the researcher → pick a project → create a
   report → send a chat message. Sign in as an Admin assigned to that
   project in another browser/phone → the same report is visible → reply
   in chat (realtime) → update status/tier. A different researcher, another
   project's Program, and an unassigned Admin cannot see that report.

## Security (honest limits)

- Row-level security: a researcher only sees their own reports/chat; a
  Program only sees reports of projects it owns; an Admin only sees
  reports of projects they are assigned to; chat is append-only; roles
  cannot be changed through the API. Anon can read only the active-project
  directory, never reports/chat/profiles.
- The ask amount is **never** stored in plaintext in the database — only a
  sealed on-chain reference (`sealed_ask_ref`). Never write amounts in chat.
- The free tier is enough for a demo/hackathon. Before mainnet or real
  funds: enable email confirmation, audit the RLS policies, set up backups,
  and consider a paid tier.
