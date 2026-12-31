# SealedScope audit — 2026-12-31 (honest)

Verdict: **privacy concept is real and proven on testnet; the platform is
NOT yet a publish-ready bug-bounty platform and NOT ready to submit as a
finished product.** Yopi and Salsa are right: it is still raw.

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
| Attachments / PoC files | yes | **missing** |
| Notifications (email/in-app), @mentions | yes | **missing** (realtime chat only, "Other side" labels) |
| Researcher reputation / leaderboard | yes | points in profile; no public leaderboard |
| Private/invite programs, program stats/analytics | yes | missing |
| KYC, real payout, tax, mediation by platform | yes | mock token testnet only; dispute = second reviewer only |
| 2FA, API, webhooks, integrations (Jira/Slack) | yes | missing |
| Wallet-signature identity binding | Immunefi-ish | profile wallet self-declared, not verified |
| Auditor decrypt in UI | n/a | **missing** — auditor page reads handle only, no decrypt button |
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
2. Migrations not run live: migration-audit-fixes.sql,
   migration-platform-gaps.sql. Fixes not pushed (no git/gh auth here).
3. Video: only 60s silent demo.mp4; need <=3min voiced pitch. X thread
   not posted ([X_POST_URL]/[VIDEO_URL] placeholders). HackQuest not
   registered/submitted. Deadline 2027-01-15 23:59 UTC.
4. RLS negative tests are SQL scenarios, not run live with impersonation.
5. Contract: no withdraw/refund/pause, tier-0 approve = claim 0,
   deadline expiry locks funds, not audited, mock token.
6. Chat/report summary plaintext in DB (disclosed), metadata public,
   auditor ACL permanent (disclosed).

## Next build order
E2E with real accounts first (finds the real breakage), then attachments,
notifications, auditor decrypt UI, vault refund/pause, leaderboard,
then video/X/HackQuest. Do not claim submit-ready before E2E passes.
