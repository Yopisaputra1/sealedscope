# SealedScope feature matrix vs Immunefi / Cantina

Honest parity audit, 2027-01-01. ✅ = works end to end, 🟡 = partial,
❌ = missing, 🚫 = deliberately not copied (would break the sealed
payout model). "Inside" matters as much as surface: a feature only
counts ✅ when the workflow behind it actually runs.

## Discovery (public)

| Feature | Immunefi/Cantina | SealedScope |
|---|---|---|
| Project directory, cards, search | ✅ | ✅ Opportunities: search + sort by cap/name, result count, clear filters |
| Filter chips (open, funded) | ✅ | ✅ All / Open / Vault live / ★ Watching, each with live count |
| Platform stats strip | ✅ paid totals | ✅ honest facts only (open projects, vaults live, highest cap, testnet proof); 🚫 no payout totals/top earner — amounts sealed |
| Card badges (live, safe harbor, PoC) | ✅ | ✅ Live/Paused, Sealed payout, Safe harbor only when published, PoC required; started/updated dates when present |
| Program page two-column + sticky summary | ✅ | ✅ content left, sticky caps/vault/SLA/checklist/CTA right; mobile in-flow sticky CTA (never covers form) |
| Watchlist / bookmarks | ✅ server-side | 🟡 built, not live: signed-in sync to `project_watchlist` (own-row RLS, visible projects only), one-time device-list migration (visible slugs only), Watching filter/counts read the server set; anonymous stays device-local and labelled, pre-migration fallback labelled not-synced — needs `migration-platform-completion.sql` live before shipping this frontend |
| Tier caps on card + detail | ✅ | ✅ Low–Critical caps, vault status |
| Scope / out of scope / safe harbor / disclosure / SLA | ✅ | ✅ all on project page, locked after first report |
| Leaderboard | ✅ | ✅ points-only table: search, score bars, points/valid/accepted columns; no period tabs (RPC has no date dimension — not faked); live board empty until first valid report |
| Hall of fame / public Hunter profiles | ✅ | 🟡 built, not live: hall-of-fame section from `hall_of_fame()`, tap-through public profile with bio/skills only from opt-in `hunter_public_profile(pseudonym)` (rendered as text, never markup), edit-profile skills (max 10 × 32) + public toggle via `update_my_public_profile` — needs `migration-platform-completion.sql` live; until then the section honestly says built-not-live |
| Public disclosed reports | ✅ | 🚫 reports stay private; disclosure policy text only |
| Stats (paid out, reports resolved) | ✅ | 🟡 Opportunities stats strip + proof caps/tx on Home; no paid-out totals or report counts (amounts sealed, directory must not leak activity) |

## Hunter

| Feature | Immunefi/Cantina | SealedScope |
|---|---|---|
| Submit from project page, scope in view | ✅ | ✅ form lives on project detail, project locked |
| Structured fields (asset, category, CWE, root cause, impact, steps) | ✅ | ✅ + quality checklist, leakage warning, draft autosave (ask/severity never drafted) |
| Severity self-rating | ✅ public | ✅ sealed on-chain, Triager never sees it |
| Ask / payout negotiation in thread | ✅ | 🚫 sealed ask, blind tier, `min(ask, cap)` — the product |
| Attachments | ✅ | ✅ 10 files / 10 MB, allowlist, SHA-256, signed URLs; 🟡 server quotas (50 MB/report, 500 MB/project, 250 MB/uploader, real object size wins) built, not live — needs `migration-platform-completion.sql` |
| Duplicate warning before submit | 🟡 | ✅ own-similar warning + server fingerprint |
| Submission history + status pills | ✅ | ✅ dashboard, deadline per report |
| Status filter chips with counts | ✅ | ✅ |
| Report chat thread | ✅ | ✅ realtime, rate-limited, email alert without content |
| Needs-info round trip | ✅ | ✅ SLA clock pauses, reply resumes |
| Dispute / appeal | 🟡 | ✅ once, second reviewer, overturn re-decides; local mock E2E `scripts/dispute-e2e.js` covers file → freeze → second-reviewer overturn/uphold → re-decide (no live data; on-chain claim freeze is web-state only, see script header) |
| Payout / claim history | ✅ amounts shown | ✅ ready vs collected; 🚫 amounts sealed, receipt decrypt only |
| Reputation points / accepted ratio | ✅ | ✅ flat points only for chain-verified approve/claim, duplicate cap 3/original; web-only status earns 0 — needs tx-verification migration + Edge Function live |
| KYC / tax forms | ✅ | ❌ testnet trial; needed before mainnet money |
| Notifications + email digest | ✅ | ✅ bell page + activity email; 🟡 no digest scheduling/opt-out UI depth |

## Triager (Immunefi triage / Cantina review)

| Feature | Immunefi/Cantina | SealedScope |
|---|---|---|
| Inbox queue, overdue first | ✅ | ✅ SLA queue sort + queue filters |
| Assign / unassigned / workload | ✅ | ✅ per-project assignment, owner workload view |
| Lifecycle submitted→triaging→needs_info→approved→retesting→resolved | ✅ | ✅ CAS transitions, written reasons |
| Duplicate linking, first-valid-wins | ✅ | ✅ duplicate candidates + root-cause keys, human decides |
| Audit timeline per report | ✅ | ✅ decision log in detail (needs migration-report-timeline.sql for Hunter/second-Triager read) |
| Blind approve | ❌ (they see ask) | ✅ SealedScope-only: tier without seeing ask/severity |
| Self-triage guard | 🟡 | ✅ contract + backend reject own report |
| Bulk actions | ✅ | 🟡 built, not live: bulk assign + bulk triaging/needs_info with per-report written reason, CAS per item, partial failure listed and failed items stay selected; 🚫 bulk approve/reject/claim deliberately absent (on-chain per report) — needs `migration-triage-tools.sql` for the assignable-Triager picker |
| Saved views / custom filters | ✅ | 🟡 built, not live: named device-local views (status/project/search/queue/sort, per account, cap 20) + project filter and sort orders; no server sync |
| Internal notes vs Hunter-visible | ✅ | 🟡 built, not live: Triager-only internal notes in report detail, RLS = assigned Triagers of that project only (Hunter/Owner/Auditor/anon denied), own-note edit/delete, 2000-char cap — needs `migration-triage-tools.sql` live |
| SLA analytics / breach rate | ✅ | ✅ owner dashboard aggregates |

## Project Owner (program)

| Feature | Immunefi/Cantina | SealedScope |
|---|---|---|
| Create project, scope, caps, SLA | ✅ | ✅ caps locked at deploy, scope locked after first report |
| Fund escrow/vault | ✅ | 🟡 FHE vault BSC testnet, mock token; pause/unpause/refund built, not live: Owner UI renders controls only for new-template vaults (`readVault` legacy fields non-null), confirm dialog + `refundState` gate (deadlines + 30-day claim window), legacy vaults honestly locked; verifier knows the new template (8666 bytes) — needs vault redeploy per project + `verify-vault-transition` redeploy |
| Invite/approve/revoke Triagers | ✅ | 🟡 per-project + role approval gate live; built-not-live tightening: invite by exact pseudonym (`invite_hunter_to_project`, no email enumeration), per-project assign picker (`list_assignable_triagers_for_project`, pseudonyms + assigned flag), pending lists render pseudonym with email null — needs `migration-platform-completion.sql` live |
| Approve new Project Owners | ✅ | 🟡 built, not live: approved Owner approves/rejects pending Owner requests in UI (never own), guard trigger re-validates transition, role_audit logged — needs `migration-triage-tools.sql` live; first Owner still bootstrapped in SQL |
| Incoming reports + deadlines | ✅ | ✅ |
| Pause program / close submissions | ✅ | ✅ one-click Pause/Resume submissions; project stays visible, server (RLS + trigger) rejects new reports, existing reports keep triaging — needs `migration-pause-private.sql` live |
| Private/invite-only program | ✅ | ✅ visibility flag + account-bound Hunter invites (`project_hunters`); private absent from directory, project/chat/submit owner+Triager+invited only, auditor profile never names private — needs `migration-pause-private.sql` live |
| Analytics funnel | ✅ | 🟡 lifecycle/SLA/workload; no funnel/conversion |
| CSV export | ✅ | ✅ metadata only, no amounts, formula-injection safe |
| Webhooks / API keys | ✅ | 🟡 built, not live: profile UI for read-only API keys (create/list/revoke, plaintext once with copy, scopes/expiry) + own-project webhooks (owner project picker, create/list/delete, secret once) over hash-only keys / server-only secrets + `platform-api` delivery — needs `migration-platform-completion.sql` live + `platform-api` deploy before shipping this frontend; webhook DNS-rebinding residual documented in the function |
| Team seats / multiple owners | ✅ | ❌ single owner |

## Auditor

| Feature | Immunefi/Cantina | SealedScope |
|---|---|---|
| Receipt-only decrypt | ❌ | ✅ SealedScope-only, granted per report |
| Read all reports | ✅ (their auditors) | 🚫 deliberately receipt-only |

## Platform / trust

| Feature | Immunefi/Cantina | SealedScope |
|---|---|---|
| Email + Google + wallet login | ✅ | ✅ confirm-email enforced, Web3 provider on |
| 2FA / TOTP | ✅ | 🟡 built, not live: profile TOTP enroll (QR/secret once) → challenge/verify, factor list/unenroll via Supabase Auth MFA; deliberately NO aal2 session gate yet (would lock out existing sessions) — needs MFA enabled in Supabase Dashboard before shipping |
| Role pages only after login, clean nav | ✅ | ✅ |
| Notifications page | ✅ | ✅ |
| Profile page | ✅ | ✅ |
| Audit log append-only | ✅ | ✅ report_decisions + role_audit; 🟡 no external hash-chain anchor |
| On-chain payout verification in web sync | ✅ | 🟡 built, not live: Edge Function verifies chain 97 receipt/event, submit binding, vault template bytecode, token/caps/roles, actor, 3 confirmations; old client-trusted sync RPCs fail closed; points count verified rows only — needs `migration-tx-verification.sql` + deploy `verify-vault-transition` before frontend |
| Rate limits / anti-spam quotas | ✅ | ✅ submit/chat/email caps |
| Mainnet real-money payout | ✅ | ❌ BSC testnet mock only — the honest big gap |
| Mobile usable | ✅ | 🟡 responsive, no native app |
| i18n | 🟡 | ❌ English product only |

## Next safe steps (in order)

1. Run `supabase/migration-report-timeline.sql` live.
2. Deploy `verify-vault-transition`, run `supabase/migration-tx-verification.sql` live, then ship matching frontend (order matters: frontend has no client-trusted fallback).
3. Run `supabase/migration-pause-private.sql` live (pause switch + private/invite-only built, not yet live).
4. Run `supabase/migration-triage-tools.sql` live (internal notes RLS, assignable-Triager picker, Owner approval RPCs), then ship matching frontend; bulk/saved views degrade honestly before that (picker falls back to self-assign, notes panel explains the migration).
5. Run `supabase/migration-platform-completion.sql` live, deploy `platform-api`, redeploy `verify-vault-transition` (new pause/refund template), enable Supabase Auth MFA — then ship this frontend (server watchlist, hall of fame/public profiles, invite/assign pickers, vault pause/refund UI, 2FA, API keys/webhooks are all built and degrade honestly until then).
6. Mainnet path: real token, per-project vault redeploy for pause/refund, aal2 gate after 2FA enrollment, KYC/tax, audit.

## Roadmap ideas (PM, 2027-01-01 — honest, not built unless marked)

| Idea | State |
|---|---|
| Onboarding wizard per role | ✅ guided wizard per role (Owner/Triager/Hunter/Auditor, device-local done flag, presentation only) + project detail tabs Scope/Rewards/Rules/Chat/Submit, sealed-ask visual (Hunter own ask only), who-sees-what matrix in Rules tab, report quality meter, project trust timeline — built + pushed 2027-01-01 |
| Project health score | ✅ weighted 0–100 from public facts (submissions/vault/scope/safe-harbor/auditor/SLA/caps/freshness), badge + sort + min-health filter + detail breakdown; no amounts/counts (features.js) |
| Reputation passport | 🟡 partial: leaderboard + hall of fame + opt-in profile; portable passport not built |
| Duplicate early-warning | ✅ duplicate candidates + fingerprint at submit |
| SLA countdown / escalation | 🟡 countdown + overdue queue built; auto-escalation not built |
| Owner scope/rewards templates | ✅ 3 built-in (contracts/web/lean) + save own device-local; fills empty only unless overwrite ticked |
| Triage keyboard shortcuts | ✅ j/k move, o/Enter open, / search, ? help (Triager page, never while typing; approve/reject stay clicks) |
| Saved search + alerts | ✅ device-local saved searches (criteria whitelist, cap 20) + new-match alert banner + optional browser notification; no email/server copy, labelled local |
| Public receipt verifier | ✅ #/receipt no wallet/account, shareable link params, binding checks + verdict; amount never opens |
| Dispute center | ✅ #/disputes login-only unified inbox (RLS report_disputes), filter open/upheld/overturned, stats, second-reviewer resolve via RPC |

Build order (Salsa verdict): 1 onboarding wizard per role, 2 project
health score (no amounts, no small report counts), 3 reputation
passport (opt-in, no ask/claim/titles), 4 duplicate early-warning
(flag only, never auto-reject), 5 SLA countdown/escalation,
6 scope template checklist (safe harbor + caps), 7 receipt verifier
(own grant only), 8 dispute center (timeline/reason/appeal/audit).
Keyboard + saved-search alerts built device-local 2027-01-01 (screenshot-QA batch, all POVs); server/email alerts still roadmap.

## Audit koreksi existing (2027-01-01, trio)
- ✅ Reputation copy fixed everywhere: flat 10/valid + 2/duplicate-of-valid, tier never multiplies (stale "highest tier / valid reports and tiers" claims removed). Salsa note "duplicate poin nol" conflicts with the earlier trio verdict (+2 capped); changing it needs a server RPC migration + trio re-verdict, not a copy edit — parked honestly.
- ✅ Who-sees-what matrix generic (no proof amounts), now also in project Rules tab. Leaderboard kept (Yopi ordered its own page); matrix complements it, not replaces.
- ✅ Features wall folded, API/webhook/vault pause-refund labelled New/New vaults (not sold as E2E-proven), skeleton/empty/retry states present.
- 🟡 Parked, needs backend/live proof: Owner approval four-eyes, chat email digest/coalesce, commitment-timestamp duplicate check, public receipt verifier, export audit pack, E2E dummy live chain sync approve/claim/receipt idempotent (wallet asli). Not faked in UI.

## Immunefi pattern batch (2027-01-01, trio)
- ✅ Rich discovery filters (submissions open/paused, vault live/pending, safe harbor published, min top cap, max SLA) + sort cap/name/SLA/newest, on top of search + chips. Public fields only.
- ✅ Grid/Table toggle (device-local): dense table Project/Scope/Top cap/Status/SLA/Vault/Auditor/Readiness; mobile hides secondary columns.
- ✅ Program readiness (health) from public facts only — submissions, vault, safe harbor, auditor, SLA. No report counts, no amounts.
- ✅ Detail tabs Information / Scope / Resources / Rewards / Rules / Chat / Submit. Scope = parsed target table (in/out, type) + published text as the rule. Resources = safe harbor, disclosure, vault, auditor.
- ✅ Interactive pre-submit checklist (5 items, per-project device-local) gates the sticky/mobile CTA, with honest-limits copy. Server guards unchanged.
- ✅ Triage & disclosure process timeline in Rules: submit sealed → triaging/SLA → blind decision → claim once → dispute mediation (second reviewer) → disclosure policy. Duplicate first-valid, PoC required, safe harbor.
- ✅ Leaderboard search + sort points/valid/accepted (rank preserved), score bars; all-time only — period boards need dated reputation data, not faked.
- 🚫 Rejected openness, covered by negative tests (`test/immunefi-patterns.test.js`): ask negotiation, public amount/tier/claim, earned/payout totals, disclosed reports, sensitive titles/identity in profiles, free public chat, plaintext severity/ask. Process copied, openness not.

## Visible per-role features (2027-01-01, trio — built + pushed)
- ✅ Project Owner command center (one screen in Owner tools): programs live/total, vaults deployed, open reports, SLA overdue, waiting-on-Hunter, paused/private, nearest deadline + next-action line. Aggregates only.
- ✅ Triager dense inbox + SLA clock: open assigned reports soonest-deadline first, age, status, live "Xd Yh left / Overdue / paused" clock, click opens report. Blind — no asks.
- ✅ Hunter duplicate early-warning on submit form vs own report history (flag only, never auto-reject) + reputation passport opt-in device-local card (points only, no amounts/titles/wallet).
- ✅ Auditor receipt-binding verifier: locked caps, three separate wallets, disclosed-auditor match, sealed receipt handle, claim-tx format + BscScan link — public reads, amount never opened.
- ✅ Public seed/empty CTA: example-program strip on Opportunities (honest testnet/mock, no fake listings or seeded payouts) + existing leaderboard/hall empty CTAs.
- 🟡 Still parked honestly: passport publishing/sync (device toggle only), duplicate warning vs other Hunters' reports (server fingerprint exists staff-side; Hunter-facing cross-check would leak), auto-escalation, four-eyes, wallet-asli E2E.

## Trio ideas batch + public tidy (2027-01-01, local, not pushed)
New ideas built in `frontend/trio-ideas.js` (mirror `docs/`), not
just fixes to existing surfaces:
- ✅ Sealed-envelope journey (interactive, tap each hand-off) on
  Home + dashboard; role-lens preview + privacy meter (sealed-field
  count per role) on Home; sealed payout simulator with lens switch
  (Triager/Owner/Public lens = sealed, no ask-derived bars) on How.
- ✅ Bounty health (9 public-fact checks) + freshness pulse +
  safe-harbor badge + scope map (in/out typed nodes) + cap/fund
  gauge + trust-timeline visual: visible example program on How,
  real fields on project detail. No report counts, no amounts;
  funded balance labelled unknown unless a public read supplies it.
- ✅ Submission coach (leakage detection) + duplicate radar
  (own-history fingerprint, flag only) + SHA-256 draft commitment
  (ask/severity never inputs) on the submit form.
- ✅ Blind queue cards + SLA clock, dispute timeline, per-role
  workspace colours, export audit pack (sanitized JSON) on the
  signed-in dashboard; auditor receipt passport (QR-ready payload
  + deterministic seal pattern — honestly not a scannable QR; no
  QR encoder vendored) on the Auditor page.
- ✅ Public tidy (Yopi: duplicates/messy, must look different):
  Home wall removed (What-is box, 4 guide boxes, checklist fold,
  10 feature boxes, testnet-proof box, onboarding duplicate) →
  one CTA row, caps strip (Reject 0…Critical 10,000 + proof line),
  journey track, 2 audience cards, lens, one honest-limits note.
  How: 4-step boxes + duplicate FAQ + workflow POV grid +
  hidden-section removed; example panels visible, not folded.
  Opportunities guide 4→2 boxes, seed strip one CTA; Leaderboard
  copy deduped. Proof links live only in the proof bar (+ tx list
  in proof fold).
- 🟡 Honest limits: presentation/local only — commitment and
  passport are device-local previews, radar sees own history only,
  health/trust use public fields, dispute freeze is web-state.
  No screenshot QA yet (no browser in this workspace); verified by
  27 node test files + static duplicate counts.

- Redesign publik 2027-01-01 malam: header gelap padat satu baris, Home split Hunter/Triager + sealed-envelope klik + privacy X-ray slider + proof theatre di atas fold, Opportunities list/table default kartu kecil filter berguna saja, detail tab Info/Scope/Rewards/Rules/Chat/Submit caps hanya di Rewards, leaderboard satu board. Duplikat onboarding/caps/proof/CTA/guide/hall dibuang.

## Feature layer + screenshot-QA batch (2027-01-01, all POVs)
- ✅ features.js: health score, saved search/alerts, Owner templates, Triager j/k, Dispute Center, public receipt verifier, password show/strength/caps-lock, profile completeness, notification filter/search, FAQ search, Privacy TOC.
- ✅ QA dedupe: detail trio/trust/matrix/sealed-visual repeats removed (health Info once, scope Scope once folded text, process Rules once), How example panels removed, Demo/X placeholders removed, token display mock cUSDT (contract cUSDCMock noted), leaderboard empty = table row, sticky mobile padding, scope-map parser = dashboard rule, gauge renamed cap ladder, GitHub once in header, Hunter/Triager cards top-aligned.
- 🟡 Not live-proven: dispute center + saved alerts need signed-in dummy E2E; receipt verifier needs live chain read check. Local only, not pushed in this batch.

## Immunefi logged-in layer (2027-01-01)
- ✅ My Submissions (Hunter): Submitted/Drafts tabs, status +
  mediation + payout-state filters; Owner incoming / Triager
  queue share mediation+payout filters. Severity filter is
  Hunter device-local label only — sealed severity is never
  server-filtered or disclosed. Drafts multi/per-account/device,
  readable fields only, cleared on sign-out.
- ✅ Submit wizard: Project & target (in-scope picker fills
  asset) → Bug → Proof → Sealed numbers.
- ✅ Settings (#/settings): Profile / Wallets / Payments /
  Security / API; payments = wallet + claim state, no credits,
  no KYC, no amounts. Welcome guide per role from real state.
