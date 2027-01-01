# SealedScope real app — Supabase setup (free, about 10 minutes)

Real email / Google / wallet login, Project Owner / Triager / Hunter roles, reports and realtime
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
   enabled. **Email verification is mandatory for email/password
   accounts**: a new account cannot use SealedScope until its owner
   opens the confirmation link. **Confirm email** is currently **off**
   on the live project (`mailer_autoconfirm: true` in
   `/auth/v1/settings`), so the site fails closed — Create account is
   paused and creates nothing, while existing confirmed accounts can
   still sign in. Do **not** simply flip Confirm email on first: the
   built-in mailer only sends to organization team members, 2
   emails/hour for the whole project (`email_address_not_authorized` /
   `over_email_send_rate_limit` for everyone else), which would lock
   public users out. Safe order: enable **custom SMTP**
   (**Authentication → Emails → SMTP Settings**; free trial path in
   step 3a) → prove delivery to a **non-team** inbox →
   add `https://yopisaputra1.github.io/sealedscope/**` to
   **Authentication → URL Configuration** redirect allowlist → turn
   **Confirm email** on → verify `/auth/v1/settings` now shows
   `mailer_autoconfirm: false` → E2E with a fresh non-team account
   (sign-up returns no session, sign-in before the link is rejected,
   the link returns to `#/login`, then sign-in works with the chosen
   name/role request intact; also run
   `supabase/migration-social-web3-auth.sql` so the profile trigger
   reads `user_name`). Negative E2E before announcing it: direct-API
   sign-up + password token for an unconfirmed account is rejected,
   reload/restore opens nothing, resend stays anti-enumeration, a
   reused/expired link fails clearly, Forgot password does not become
   a confirmation shortcut, and Google sign-in with the same email as
   an unconfirmed email account does not pre-hijack/link it. Accounts
   created while autoconfirm was on are already marked confirmed and
   are not retroactively verified. Sign-up, resend and password-reset links all
   return to `#/login`. Google uses Google's verified email identity;
   wallet accounts have no email.
3a. **Free trial SMTP (Brevo, no custom domain yet)**: the chosen
   zero-cost path for the trial is Brevo's free plan (300 emails/day,
   no credit card; sending starts only after Brevo approves the
   account, and some accounts must ask Brevo support to activate SMTP
   for transactional mail). The project owner creates the Brevo
   account personally — password/verification stay in the owner's
   hands — then:
   - **Settings → Senders, Domains, IPs → Senders → Add a sender**:
     From name `SealedScope`, From email an inbox the owner controls.
     Verify it with the 6-digit code Brevo sends to that inbox. A
     free-provider address (e.g. `@gmail.com`) cannot be
     domain-authenticated, so Brevo rewrites the visible sender domain
     to `@brevosend.com`, and free-plan mail carries a "Sent with
     Brevo" sticker; that is acceptable for a labelled trial
     only. Before public launch/mainnet, authenticate a real domain
     (Brevo code + DKIM + DMARC) and switch the sender — the SMTP
     credentials do not change.
   - **Settings → SMTP & API → SMTP tab**: generate a dedicated
     **SMTP key** named for SealedScope (not an API key; the relay
     rejects API keys, and an API key has wider scope). Enable 2FA on
     the Brevo account. The key is pasted only into Supabase — never
     into chat, this repo, screenshots, or frontend code. Note its
     creation date/expiry; Brevo deactivates an SMTP key after 90
     days without a successful send, so send a periodic test and
     re-check the key first if auth mail suddenly stops. Rotate by
     creating the new key, installing it in Supabase, proving a send,
     then disabling the old key. Do **not** enable Brevo Authorized
     IP blocking until Supabase's egress IPs are proven stable and
     registered, or auth mail locks itself out. Turn Brevo link/open
     tracking off for auth mail so confirmation links are not
     rewritten.
   - Supabase **Authentication → Emails → SMTP Settings** → enable
     custom SMTP **through the Dashboard** (enabling via the
     Management API can leave the email rate limit at 2/hour until
     `rate_limit_email_sent` is set manually; verify 30/hour under
     **Authentication → Rate Limits** afterwards). Keep auth email
     templates plain — no marketing copy, few links/images. Sender
     name `SealedScope`; Sender email exactly the
     verified Brevo sender; Host `smtp-relay.brevo.com`; Port `587`;
     Username the exact SMTP login shown on Brevo's SMTP tab (it may
     look like `xxxx@smtp-brevo.com`, not the account email);
     Password the SMTP key; minimum interval per user stays `60`
     seconds. Keep Supabase's default post-SMTP rate limit
     (30 emails/hour) for the trial — do not raise it to match
     Brevo's 300/day.
   - Add the redirect allowlist from step 3, then prove delivery
     **before** flipping Confirm email: trigger a password reset for
     an existing confirmed test account whose inbox is **not** a
     Supabase organization team member, and confirm it arrives
     (check spam; Brevo **Transactional → Email logs** shows the
     attempt). Only then turn **Confirm email** on and run the fresh
     non-team sign-up E2E in step 3, checking inbox/spam placement
     and SPF/DKIM/DMARC headers at more than one mailbox provider.
     Before opening public sign-up, enable Supabase CAPTCHA
     (Turnstile/hCaptcha) for sign-up/resend/reset or keep the trial
     to an invite/allowlist cohort: the public anon key lets bots
     call Auth directly, and email-bombing many addresses can burn
     the 300/day quota and get the Brevo platform suspended. Watch
     Brevo bounce/complaint/quota logs. Snapshot the auth config
     (autoconfirm, SMTP, rate limits, templates, redirect URLs,
     CAPTCHA) before changing it. If delivery fails after Confirm
     email is on, pause Create account **and** disable new sign-ups
     server-side, fix SMTP, then resend to pending users — do **not**
     roll back to autoconfirm, which would silently confirm new
     accounts; existing confirmed accounts keep signing in either
     way.
3b. **Google + connect-wallet sign-in** (the login page offers email,
   Google, and Connect wallet; X/Telegram are intentionally not wired):
   - Run `supabase/migration-social-web3-auth.sql` once in the SQL Editor
     (wallet accounts have no email; profile creation must not fail).
   - **Google**: create an OAuth client (Web application) in Google Cloud
     Console with authorized redirect URI
     `https://<project-ref>.supabase.co/auth/v1/callback`, then in
     **Authentication → Sign In / Providers → Google** turn it on and paste
     the client ID/secret. Until then the Google button probes the
     provider and explains this step instead of redirecting to an error.
   - **Connect wallet**: in **Authentication → Sign In / Providers** turn
     on the **Web3 Wallet** provider (no secret needed). Sign-in is a
     SIWE signature only — no transaction, no gas. Until it is on, the
     button reports `web3_provider_disabled` honestly.
   - **Authentication → URL Configuration**: Site URL = the live site,
     redirect allowlist includes `https://yopisaputra1.github.io/sealedscope/**`
     (Google returns to `#/login`; the role picked before redirect is
     filed as a pending request, never self-approved).
   - After sign-in, **My profile — edit** edits pseudonym/bio and can
     **Connect wallet** (fills + saves the address, no signature) or
     **Disconnect wallet** (removes the saved address; revoke the site
     inside the wallet too — disconnect does not sign the account out).
   - **My dashboard** (top of each role page) shows submission history
     with submission dates, projects, and triage deadlines
     (submitted date + project `sla_days`, default 7).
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
   role: **Hunter** is active immediately; **Project Owner** / **Triager** are
   saved as a pending request (`requested_role`, `role_status='pending'`)
   and grant nothing — no staff tools, no reading other people's reports —
   until approved. Nobody can self-promote, in the UI or via API.
7. **Triager requests are approved by the Project Owner in the web UI**: sign in as
   an approved Project Owner → **Triagers** panel → **Approve** / **Reject** a
   pending request, or **Revoke** a current Triager. Pending Triager requests
   expire after 14 days (reject, then they re-request). Every decision is
   audit-logged in `role_audit` with who decided. Revoking works
   immediately, even for sessions already signed in (RLS reads the profile
   on every query). A Project Owner can only decide Triager requests — never
   Project Owner requests, never itself.
   **Project Owner requests stay SealedScope-owner-only**: approve in the **SQL Editor**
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
   `supabase/migration-program-adds-admin.sql` (Project-Owner-approves-Triager
   RPCs, audit log, expiry, revoke), then
   `supabase/migration-multi-project.sql` (projects directory,
   project-bound reports, per-project Triagers), then
   `supabase/migration-auto-vault.sql` (per-project vault deploy/fund
   from the Project Owner's own wallet, locked vault binding, audit log), then
   `supabase/migration-role-profiles.sql` (role profiles, decision
   history, disputes, auditor grant lookup), then
   `supabase/migration-attachments-notifications.sql` (private
   `report-attachments` storage bucket + metadata, trigger-created
   in-app notifications with realtime), then
   `supabase/migration-project-chat-email.sql` (login-only chat inside
   each project + chat email outbox; run after the attachments/
   notifications migration), then
   `supabase/migration-leaderboard.sql` (public Hunter leaderboard RPC:
   pseudonym + reputation points only, no amounts), then
   `supabase/migration-social-web3-auth.sql` (Google/wallet sign-in:
   nullable profile email, provider-handle display name).

8. **Many projects**: an approved Project Owner signs in → **My projects** →
   create Project A, Project B, … (name, slug, description, public scope,
   tier caps, status). Set a project **Active** and it appears in the
   public **Projects** directory (search + detail; only name/scope/tier
   caps/status are public). The Solana/Bitcoin cards there are labelled
   team-made examples/demos — not official programs, not open for reports.
   Assign approved Triagers per project in **Project Triagers**. A Hunter
   picks a project when submitting; the report is bound to that project.
   Only that project's Project Owner and its assigned Triagers can read or
   triage it — cross-project access is denied by RLS, including direct
   API calls.
8b. **Vault per project (testnet, mock token)**: set the Triager
   wallet (and optional Auditor wallet) on the project, then click
   **Deploy vault (wallet)** — the Project Owner's own wallet deploys the locked
   `SealedScopeVault` template on BSC testnet (chain 97) with the project
   caps; `vault_address`, deploy tx and Project Owner wallet are saved
   automatically (owner-only RLS, locked once set). Click **Fund vault**
   to mint/wrap cUSDCMock and fund encrypted. A Hunter then submits
   severity + ask sealed on-chain from their wallet, the Triager approves a
   tier blind from the Triager wallet, and the Hunter claims once.
   Every step is an explicit wallet confirmation — no server key, no
   automatic signing. Steps are audit-logged in `vault_events`.
8c. **Role profiles**: after sign-in, **My profile** shows each role its
   own view. Hunter: pseudonym, self-declared wallet (not
   signature-verified yet, deliberately not unique), bio, and reputation
   **points** (flat 10 per chain-verified valid report), valid count
   and accepted ratio — never money; ask/claim amounts are
   stored nowhere and shown nowhere. Project Owner: its projects with scope,
   tier caps, vault, fund events (count + last tx; amount stays
   encrypted), assigned Triagers and auditor disclosure. Triager: assigned
   projects, append-only decision history (status/tier + written reason;
   rejecting requires a reason), and disputes. A Hunter may appeal
   once per report after an approve/reject decision; a second reviewer
   (an assigned Triager who did not make the original decision) resolves
   it — overturned means they re-decide with the normal tools, logging a
   fresh decision. The **Auditor** page also has a public grant lookup
   by wallet: which active projects disclosed that auditor, receipt-only
   scope, permanent ACL, consent-by-submitting — public disclosure data
   only, no reports or amounts. Profiles are own-row-only via the API;
   cross-role views go through the narrow `my_profile()` /
   `auditor_profile()` RPCs.
9. Test the flow: sign in as the hunter → pick a project → create a
   report → send a chat message. Sign in as a Triager assigned to that
   project in another browser/phone → the same report is visible → reply
   in chat (realtime) → update status/tier. A different hunter, another
   project's Project Owner, and an unassigned Triager cannot see that report.

10. Triage lifecycle: run `supabase/migration-triage-lifecycle.sql`
    once (also appended to `schema.sql` for fresh installs). It adds
    needs_info / duplicate / retesting / resolved states, assignment,
    written-reason enforcement, duplicate-of linking, retest RPCs and
    the `owner_dashboard()` aggregate RPC. Until it runs, the web UI
    shows a clear "run the migration" message for lifecycle actions
    and `node scripts/e2e-check.js` reports them PENDING-MIGRATION.
    Role-access design record: `ROLE-ACCESS.md`.

11. **Project chat + chat email notifications**: run
    `supabase/migration-project-chat-email.sql` once (also appended to
    `schema.sql`). Every project page then has a **Project chat** that
    only signed-in users can read/post (scope/rules Q&A — never report
    details, proof, ask amounts or secrets; those stay in the private
    report chat). RLS: active projects for authenticated users, draft
    projects only owner/assigned Triagers; sender is stamped from the
    profile server-side; 10 messages/minute and 100/day per user;
    sender, project owner and assigned Triagers can delete.
    Chat messages (report + project) also enqueue an **email outbox**
    row per recipient — throttled to one email per user/thread/15
    minutes, skipped when the profile has no email or turned
    **Email me about new chat messages** off in Edit profile. The email
    contains no chat text, report title or amounts, only a link.
    To actually send (owner-only; keys never go in chat or the repo):

    ```bash
    supabase functions deploy chat-email-notifications
    supabase secrets set BREVO_API_KEY=... EMAIL_FROM=verified-sender@example.com EMAIL_FROM_NAME=SealedScope SITE_URL=https://yopisaputra1.github.io/sealedscope/ CRON_SECRET=...
    ```

    `BREVO_API_KEY` is a Brevo **API key** (Settings → SMTP & API → API
    keys), different from the SMTP key in §3a; `EMAIL_FROM` must be a
    verified Brevo sender. `supabase/config.toml` sets
    `verify_jwt = false` for this function because it authenticates
    with its own `CRON_SECRET` bearer token, not a Supabase JWT — the
    function itself returns 401 on a wrong/missing secret.
    For **immediate** email on chat, add a Database Webhook:
    **Database → Webhooks → Create** — table `public.email_outbox`,
    event `INSERT`, type HTTP Request `POST` to
    `https://<project-ref>.supabase.co/functions/v1/chat-email-notifications`,
    header `Authorization: Bearer <CRON_SECRET>`. Each queued chat
    email then triggers the function at once; the first alert for a
    thread sends immediately and repeats inside 15 minutes are
    suppressed (at most one alert per user/thread/15 minutes) so a
    busy chat cannot flood an inbox or burn the Brevo quota. Keep a
    slow fallback schedule too (Supabase Cron every 15 minutes, same
    header) so retries drain if a webhook is missed; stale `sending`
    claims are reclaimed after 10 minutes. Until Brevo, secrets and
    the webhook exist, emails stay queued in `email_outbox` and
    nothing is sent — in-app notifications still work.

12. Duplicate intelligence + submit limits: run
    `supabase/migration-duplicate-intel.sql` once (after platform-gaps
    and triage-lifecycle; also appended to `schema.sql`). Adds
    root_cause/CWE, a server fingerprint, Hunter quota
    (3/project/hour, 10/day, 20 open), Project Owner 3 projects/day,
    a written reason for approve/reject/duplicate/needs-info, and the
    staff-only `possible_duplicate_reports()` RPC. Similarity flags
    candidates for a human; it never auto-rejects, renaming a title
    does not hide a duplicate, and Hunters cannot call the RPC.
    The same file carries QC hardening: preset-proof inserts, atomic
    `sync_report_decision()` (direct reports UPDATE and forged
    decision-log INSERT revoked), caps/Triager/Auditor lock after a
    vault is bound, duplicate-point anti-farming, report-chat rate
    limits, vault-event dedupe, and email alerts for
    submitted/status/dispute/attachment/chat (6/hour + 20/day per
    recipient, no sensitive content). Redeploy
    `chat-email-notifications` after running it so new email kinds
    render correctly. Verify with `node scripts/e2e-check.js`.

13. **Server-side tx verification**: deploy the Edge Function first,
    then run `supabase/migration-tx-verification.sql` once (also appended
    to `schema.sql`), then ship the matching frontend. Order matters —
    the frontend deliberately has no client-trusted fallback.

    ```bash
    supabase functions deploy verify-vault-transition
    # optional: BSC_TESTNET_RPC_URLS=<comma-separated chain-97 RPCs>
    # every configured endpoint must agree on receipt/code/report
    ```

    Approve/reject/claim web sync now goes through
    `verify-vault-transition`: signed-in caller, assigned-Triager/report-
    owner authorization, BSC testnet chain 97, canonical receipt with
    3 confirmations, exact vault event, submit-tx binding
    (researcher/report hash), current on-chain status, cUSDCMock token,
    caps/role separation, and locked-template runtime bytecode hash.
    Only then does the service-role apply RPC move web status and record
    `chain_tx_verifications`. Reputation points count verified
    approve/claim rows only; the old `sync_report_decision()` /
    `mark_report_claimed()` RPCs fail closed. The encrypted tier is
    never stored from the UI. Until this migration + function are live,
    do not ship the matching frontend or approve/claim sync will
    honestly fail instead of moving web status.

14. **Triage tools**: run `supabase/migration-triage-tools.sql` once
    (also appended to `schema.sql`), then ship the matching frontend.
    It adds `report_internal_notes` (RLS: only Triagers assigned to
    the report's project can read/write; own-note edit/delete;
    2000-char cap — Hunter/Project Owner/Auditor/anon get nothing),
    `list_assignable_triagers()` for the bulk-assign picker (bulk
    itself reuses `assign_report`/`triage_report` per report, so
    partial failure is per item and approve/reject/claim stay
    on-chain), and Project Owner approval RPCs
    (`list_pending_program_requests`, `approve_program_request`,
    `reject_program_request`): an approved Owner decides pending
    Owner requests, never their own, guard trigger re-validates,
    `role_audit` logs it. The first Owner is still bootstrapped in
    SQL. Saved views are device-local and need no migration.

15. **Platform completion** (frontend built, not live — ship in
    this order): run `supabase/migration-platform-completion.sql`
    once (also appended to `schema.sql`), deploy
    `supabase/functions/platform-api`
    (`supabase functions deploy platform-api`; it needs the same
    `CRON_SECRET` secret as chat email for webhook delivery),
    redeploy `verify-vault-transition` (it now also knows the
    pause/refund vault template, 8666 bytes), enable MFA (below),
    then ship the matching frontend. Until the migration is live
    the frontend degrades honestly: watchlist falls back to
    device-local labelled not-synced, hall of fame says
    built-not-live, skills/public-toggle and API-key/webhook
    saves report the missing migration instead of pretending. It adds server-side
    `project_watchlist` (own-row RLS, visible projects only),
    opt-in public Hunter profiles (`profiles.skills` /
    `profiles.public_profile`, default off, `update_my_public_profile`,
    `hall_of_fame`, `hunter_public_profile` — chain-verified
    aggregates only, no email/wallet/amount/tier/title), Project
    Owner global-power tightening (Hunter/Triager lists scoped to
    the caller's own projects, pending-request lists without
    emails, role decisions require owning a project, `role_audit`
    own-decisions only — see the audit notes in the migration),
    attachment quotas (10 files / 10 MB per file / 50 MB per report /
    500 MB per project / 250 MB per uploader, real storage-object
    size wins over the declared size), `email_outbox` dead-letter +
    capped exponential backoff (`claim_email_outbox` /
    `fail_email_outbox` / `complete_email_outbox` /
    `requeue_dead_letter_email`, service-role only), read-only API
    keys (`create_api_key` shows the plaintext once, only its
    SHA-256 hash is stored; `list_my_api_keys`, `revoke_api_key`;
    scopes `projects:read` / `leaderboard:read` / `reports:read`),
    and project webhooks (`create_webhook_subscription` shows the
    HMAC secret once, it is never selectable by clients;
    `list_my_webhook_subscriptions`, `delete_webhook_subscription`;
    delivery by `platform-api` `POST /webhook-deliver` with
    `x-sealedscope-signature: sha256=<HMAC(timestamp.body)>`).
    API routes: `GET /functions/v1/platform-api/projects`,
    `/leaderboard`, `/reports` with `Authorization: Bearer ss_live_…`
    (report rows are metadata only).

    **Outbox scheduling fallback**: the migration schedules
    `pg_cron` + `pg_net` only when both extensions are available
    AND `app.email_cron_url` / `app.cron_secret` database settings
    are configured (see the guarded block in the migration; the
    secret is never written into the SQL file). If that block
    no-ops, schedule delivery outside the database instead:
    Supabase Dashboard → Integrations → Cron (or any external cron)
    POSTing every 5 minutes to the `chat-email-notifications` and
    `platform-api/webhook-deliver` function URLs with header
    `Authorization: Bearer <CRON_SECRET>`, plus the existing
    Database Webhook on `email_outbox` INSERT for immediate email.
    Without any scheduler, queued email/webhooks simply wait —
    retries and dead-lettering still apply once a drain runs.

    **2FA**: no backend table or migration. The profile UI is
    built (`supabase.auth.mfa.enroll` shows QR/secret once →
    `challenge` → `verify(code)`, `listFactors` / `unenroll` to
    manage factors); enable MFA in Dashboard → Authentication →
    MFA before shipping it, or enrollment fails with that message.
    The app deliberately does NOT gate sessions on aal2 yet.
    Optional later hardening: require
    `(auth.jwt() ->> 'aal') = 'aal2'` in sensitive RPCs once
    enrollment exists — do not add that check before enrollment,
    or every existing session locks out.

    **Vault pause/refund**: new-template vaults expose
    pause/unpause/refund; the Owner UI shows those controls only
    when `readVault` returns the new fields non-null (legacy
    vaults stay locked, no buttons). Existing projects keep their
    legacy vault until the Owner deploys a new one.

## Security (honest limits)

- Row-level security: a hunter only sees their own reports/chat; a
  Project Owner only sees reports of projects it owns; a Triager only sees
  reports of projects they are assigned to; chat is append-only; roles
  cannot be changed through the API. Anon can read only the active-project
  directory, never reports/chat/profiles.
- The ask amount is **never** stored in plaintext in the database — only a
  sealed on-chain reference (`sealed_ask_ref`). Never write amounts in chat.
- The free tier is enough for a demo/hackathon. Keep email confirmation
  on (with custom SMTP) for email/password accounts; before mainnet or
  real funds also audit the RLS policies, set up backups, and consider
  a paid tier.
