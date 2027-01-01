# SealedScope audit — updated 2027-01-01 (honest)

## Live update — 2027-01-01 afternoon (supersedes stale lines below)
- All six Supabase migrations are **live** (attachments/notifications,
  project-chat-email, leaderboard, social-web3-auth, triage-lifecycle,
  duplicate-intel after a verified rerun). Live e2e-check **34 PASS /
  0 FAIL / 0 PENDING-MIGRATION**; dummy write-pass **27 PASS**;
  GitHub Pages serves the hardening build.
- **Google OAuth is In production** (public; homepage + privacy URL set)
  and the Supabase **Web3 wallet provider is enabled** (Ethereum +
  Solana). A real-wallet login/on-chain browser flow is still unproven.
- **Brevo SMTP works** (short SMTP key, login
  `cbde4a001@smtp-brevo.com`): password-reset email Delivered, then
  **Confirm email turned ON** (`mailer_autoconfirm=false`) and a dummy
  signup verification email was delivered end-to-end.
- **Activity email is live**: Edge Function `chat-email-notifications`
  ACTIVE + Database Webhook on `email_outbox` INSERT; after granting
  `select on public.profiles to service_role`, a chat alert
  ("New activity on SealedScope", no chat/report text or amounts) was
  Delivered to a real test inbox and the outbox drained to **0 pending**.
- Still open: real-wallet submit/blind-approve/claim + Auditor decrypt
  in the browser, final ≤3-minute video, X post, HackQuest
  registration/submission (deadline 2027-01-15 23:59 UTC), no
  withdraw/refund/pause in the vault, not audited, mock token.

Original verdict (2026-12-31): **privacy concept is real and proven on
testnet; the platform was NOT yet publish-ready.** Much of that gap
closed on 2027-01-01 (see live update above); the remaining blockers
are the real-wallet proof, video/X/HackQuest, and the honest limits
below — do not claim finished before those pass.

## Proven (verified this audit)
- Vault live BSC testnet `0xe95eb427c9c3106177d86ab22858d791617e2c06`:
  bytecode 11,532 B, caps 0/100/500/2000/10000, nextReportId 2,
  report 0 Claimed, report 1 Submitted (RPC read).
- Hardhat 6/6, vault helpers 20/20, profile 6/6. Frontend/docs identical,
  JS syntax OK. Pages 200, profile.js 200.
- Supabase anon: profiles/reports/messages 401 (RLS deny), projects 200
  but **empty list — no active project exists live**, auth health 200.

## Vs HackerOne / Bugcrowd / Immunefi
| Core platform feature | H1/BC/Immunefi | SealedScope |
|---|---|---|
| Structured report (asset, category, impact, steps/PoC) | yes | **added this audit** (was title+summary only; admin could not even read summary in UI — fixed) |
| Scope + out-of-scope + safe harbor + disclosure + SLA | yes | **added this audit** (was scope text only) |
| Report search/filter, age/SLA visibility | yes | **added this audit** (client-side) |
| Duplicate / N/A / needs-info triage categories | yes | **added** as decision category (status enum still coarse) |
| Attachments / PoC files | yes | **live 2027-01-01** (private bucket, RLS per report, SHA-256, write-pass verified) |
| Notifications (email/in-app), @mentions | yes | **live 2027-01-01** (in-app realtime + Brevo activity email via Edge Function/webhook, delivered; no @mentions) |
| Researcher reputation / leaderboard | yes | **live 2027-01-01** (public leaderboard, reputation points only — amounts never rank; empty until first valid report) |
| Private/invite programs, program stats/analytics | yes | missing |
| KYC, real payout, tax, mediation by platform | yes | mock token testnet only; dispute = second reviewer only |
| 2FA, API, webhooks, integrations (Jira/Slack) | yes | missing |
| Wallet-signature identity binding | Immunefi-ish | Web3/SIWE provider enabled 2027-01-01; profile wallet address still self-declared, real-wallet login unproven |
| Auditor decrypt in UI | n/a | **built 2027-01-01** (auditor-wallet check + permit decrypt of entitlement/receipt; needs real auditor wallet to prove live) |
| Fund reclaim / refund / pause if expired | escrow norms | **missing** — vault funds can lock forever |
| Password reset | yes | **added this audit** |

## Bugs found & fixed this audit (local, need push + migration)
1. Approved tier was plaintext-readable via API + shown in report list,
   contradicting sealed-tier claim. UI no longer selects/shows it;
   `supabase/migration-audit-fixes.sql` revokes column select.
2. Claim never synced web status (researcher cannot UPDATE reports);
   added `mark_report_claimed` RPC (owner, approved->claimed only) + UI call.
3. Web-only Approve/Claim/Reject could diverge from chain; now blocked,
   on-chain buttons only.
4. Admin could not read report summary in UI; report detail panel added.
5. No password reset; added. Structured report + policy/SLA fields added
   (`supabase/migration-platform-gaps.sql`, UI falls back pre-migration).

## Submit blockers (in order)
1. **Real-account E2E never done**: 3 accounts sign-up -> email confirm ->
   Program owner-approval (SQL only, no owner UI) -> create project ->
   deploy vault (MetaMask + tBNB) -> fund -> Admin approve-request ->
   assign -> Researcher submit (browser FHE SDK via esm.sh CDN, untested
   with a real wallet) -> blind approve -> claim -> chat/dispute.
   Directory is empty live, so a judge cannot test any role today.
2. ~~Migrations not run live~~ — resolved 2027-01-01: all six
   migrations live, e2e 34/0/0, hardening + privacy + grant fixes pushed.
3. Video: only 60s silent demo.mp4; need <=3min voiced pitch. X thread
   not posted ([X_POST_URL]/[VIDEO_URL] placeholders). HackQuest not
   registered/submitted. Deadline 2027-01-15 23:59 UTC.
4. RLS negative tests are SQL scenarios, not run live with impersonation.
5. Contract: no withdraw/refund/pause, tier-0 approve = claim 0,
   deadline expiry locks funds, not audited, mock token.
6. Chat/report summary plaintext in DB (disclosed), metadata public,
   auditor ACL permanent (disclosed).

## Next build order
Migrations, Google/Web3 auth, Brevo Confirm email and activity email
all live and verified 2027-01-01 (see top). Next: real-wallet
submit/blind-approve/claim + Auditor decrypt proof, then final video,
X post and HackQuest submission. Vault refund/pause remains missing
by design for this testnet build — Owners are warned before funding
that testnet funds cannot be withdrawn. Do not claim submit-ready
before the real-wallet E2E passes.

## Simple layout pass (2027-01-01)
One main action per page, SealedScope identity kept (not a Conflux copy):
Researcher = submit form first, Admin = reports first, Program = My
projects first, Projects = directory, Auditor = receipt check with
workflow/proof/matrix/hidden folded shut. Notifications, profile,
attachments, Admins and dispute fold shut by default; wallet is a slim
bar; Home keeps all 14 feature explanations at one sentence each.
Verified: node --check all JS, pages order assertions, vault helpers
27/27, profile 6/6, HTML nesting/unique ids, all 136 JS-referenced ids
present, frontend == docs, e2e-check 16 PASS / 0 FAIL / 7
PENDING-MIGRATION (unchanged). No screenshot: no local browser here.
Not pushed, migration still not run live.

## Login-gated nav + Projects dashboard (2027-01-01)
Before login the nav is Home + Projects only; Projects is the
dashboard (active/vault/highest-cap stats, project list, "Sign in &
pick your role" CTA). The login page (#/login) holds the role picker
(Project Owner/Triager/Hunter). Role pages + Auditor appear only
after login, nav shows only the signed-in role's page; wrong-role or
signed-out deep links redirect to #/login (picker preselected) or to
the own role page. Pending Triager/Project Owner requests stay on the
Hunter page until approved. Demo fallback (no Supabase config)
unlocks all role pages locally. Verified: fake-DOM gate harness
20/20, node --check all JS, vault helpers 27/27, profile 6/6, ids
161 unique / 144 JS refs present, frontend == docs, e2e-check live
16 PASS / 0 FAIL / 7 PENDING-MIGRATION (unchanged). Not pushed.

- 2027-01-01: Projects changed from dashboard/stats to a bug-bounty project feed: clickable project cards (avatar initials, name, slug/status, description, scope, highest cap, vault state) open a dedicated project detail view at `#/projects/<slug>` with back link, reward facts, scope/rules, vault/auditor, and role-aware submit/sign-in CTA. Verified JS syntax, frontend=docs, HTML nesting/unique IDs, vault helpers 27/27, profile 6/6, live e2e-check 16 PASS / 0 FAIL / 7 PENDING-MIGRATION. Not pushed; attachments/notifications migration still pending live.

- 2027-01-01: Public Home (before login) now carries How it works
  (4 steps), Testnet proof summary (fund 500 / ask 400 / cap 500 /
  claim 400 + BscScan links + decrypt summary), Hunter leaderboard
  and FAQ (ask visibility, payout formula, public vs private, roles,
  dispute/duplicates, testnet honesty). Leaderboard reads the narrow
  anon RPC `hunter_leaderboard()` (`supabase/migration-leaderboard.sql`,
  also in schema.sql, T17 tests): pseudonym + points/valid/accepted
  ratio only, no email/wallet/amount/highest-tier. Until that
  migration runs live the leaderboard shows a clear load error with
  Retry; e2e-check reports it PENDING-MIGRATION. Not pushed.

- 2027-01-01: Sign-in focused to email + Google + connect wallet
  (X/Telegram dropped from the login UI). Google = Supabase OAuth
  'google' with PKCE (hash router preserved), authorize-URL probe so a
  disabled provider explains the owner setup step instead of stranding
  the user on an error page, role pick stashed across the redirect and
  filed as a pending request. Connect wallet = Supabase Web3 SIWE
  signature (no tx/gas). Live probe 2027-01-01: only email enabled —
  Google `provider is not enabled`, Web3 `web3_provider_disabled`;
  owner must enable Google (OAuth client ID/secret) + Web3 Wallet
  toggle and run `supabase/migration-social-web3-auth.sql` (nullable
  profile email — wallet accounts have none; display name from
  provider handle, never Google full name). Profile edit gains
  Connect wallet (address only, saved) / Disconnect wallet (saved
  address removed + local state; wallet-side revoke and sign-out are
  separate, stated in UI). User dashboard at top of each role page:
  submission history with submission dates, projects, triage
  deadlines (submitted + project sla_days, default 7), nearest
  deadline; RLS-scoped data only, amounts never shown. Verified:
  auth-login helpers 27/27, node --check, frontend == docs,
  e2e-check live (see report). Not pushed; migration not run live.

- 2027-01-01: Role access researched from Bugcrowd / Intigriti /
  HackerOne / Immunefi official docs and applied (ROLE-ACCESS.md):
  state-vs-money split (Triager lifecycle + blind approve, Owner
  program/users/funding, never approve/decrypt), assignment-scoped
  Triager access, lifecycle submitted→triaging→needs_info (SLA
  pauses, Hunter reply resumes)→approved→retesting→resolved,
  duplicate/rejected terminal with mandatory written reason,
  duplicate must link an earlier same-project original, queue
  overdue-first with mine/unassigned/overdue/waiting/retesting
  filters, owner dashboard (per-project lifecycle, SLA breach rate,
  avg first triage, Triager workload — aggregates only). Reputation:
  valid = approved/claimed/retesting/resolved (10 + 5/tier, a
  confirmed fix never erases points), duplicate +2. Sign-in button
  moved from Projects feed to the header (Sign in / Open my page).
  `supabase/migration-triage-lifecycle.sql` appended to schema.sql;
  T19 RLS scenarios; e2e-check probes lifecycle columns/RPCs with a
  fake UUID (read-only). Migration still must run live in the
  Supabase SQL Editor before lifecycle RPCs answer; UI falls back
  honestly pre-migration.

- 2027-01-01: Duplicate intelligence + submit limits
  (`frontend/triage-intel.js`, `supabase/migration-duplicate-intel.sql`
  appended to schema.sql, T22 RLS scenarios, triage-intel 35/35):
  structured root_cause/CWE, server fingerprint, staff-only
  possible-duplicate candidates with score/reasons (Hunters cannot
  call the RPC), Hunter quota 3/project/hour + 10/day + 20 open with
  advisory-lock counting and server-stamped id/created_at/status,
  Owner 3 projects/day, written reason required for approve too,
  evidence immutability extended to root_cause/CWE/fingerprint.
  Submit preview separates readable vs sealed fields and warns on
  ask/secret leakage; report list gains next-action, possible-
  duplicate flags, pagination and amount-free CSV export.
  Migration run live 2027-01-01 (verified rerun); quotas/RPC active.

- 2027-01-01: QC hardening appended to
  `supabase/migration-duplicate-intel.sql` + schema (T23 scenarios):
  lifecycle/dispute/project preset clearing, atomic
  `sync_report_decision()` RPC and revocation of direct reports
  UPDATE / report_decisions INSERT, caps/Triager/Auditor lock after
  vault binding, duplicate-point anti-farming, report-chat rate
  limit, vault_events tx+action uniqueness, and email routing for
  report_submitted/status_changed/dispute_filed/attachment_added
  plus chat with 6/hour + 20/day recipient caps. Frontend approve/
  reject uses the RPC with a labelled pre-migration fallback; Edge
  Function copy covers all kinds without sensitive content.
  Migration run live 2027-01-01.
