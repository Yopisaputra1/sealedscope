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
   until the owner approves. Nobody can self-promote, in the UI or via API.
7. Approve a pending request in the **SQL Editor** (replace the email):

   ```sql
   update public.profiles
      set role = requested_role, role_status = 'approved'
    where email = 'person@example.com' and role_status = 'pending';
   ```

   Reject instead: `update public.profiles set requested_role='researcher',
   role_status='approved' where email='person@example.com';`

   On an already-live project, first run
   `supabase/migration-role-request.sql` once in the SQL Editor (it also
   includes the admin-only approve policy).

8. Test the flow: sign in as the researcher → create a report → send a chat
   message. Sign in as admin in another browser/phone → the same report is
   visible → reply in chat (arrives in realtime, no refresh) → update
   status/tier. A different researcher cannot see that report.

## Security (honest limits)

- Row-level security: a researcher only sees their own reports/chat;
  program and admin see all reports; chat is append-only; roles cannot be
  changed through the API.
- The ask amount is **never** stored in plaintext in the database — only a
  sealed on-chain reference (`sealed_ask_ref`). Never write amounts in chat.
- The free tier is enough for a demo/hackathon. Before mainnet or real
  funds: enable email confirmation, audit the RLS policies, set up backups,
  and consider a paid tier.
