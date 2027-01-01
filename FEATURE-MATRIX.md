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
| Watchlist / bookmarks | ✅ server-side | 🟡 device-local only, no sync |
| Tier caps on card + detail | ✅ | ✅ Low–Critical caps, vault status |
| Scope / out of scope / safe harbor / disclosure / SLA | ✅ | ✅ all on project page, locked after first report |
| Leaderboard | ✅ | ✅ points-only table: search, score bars, points/valid/accepted columns; no period tabs (RPC has no date dimension — not faked); live board empty until first valid report |
| Hall of fame / public Hunter profiles | ✅ | 🟡 public profile from leaderboard aggregates (initials, pseudonym, rank/points/valid/ratio, metric badges); no email/wallet/report titles; skills/bio not in public RPC so not shown; no hall-of-fame page yet |
| Public disclosed reports | ✅ | 🚫 reports stay private; disclosure policy text only |
| Stats (paid out, reports resolved) | ✅ | 🟡 Opportunities stats strip + proof caps/tx on Home; no paid-out totals or report counts (amounts sealed, directory must not leak activity) |

## Hunter

| Feature | Immunefi/Cantina | SealedScope |
|---|---|---|
| Submit from project page, scope in view | ✅ | ✅ form lives on project detail, project locked |
| Structured fields (asset, category, CWE, root cause, impact, steps) | ✅ | ✅ + quality checklist, leakage warning, draft autosave (ask/severity never drafted) |
| Severity self-rating | ✅ public | ✅ sealed on-chain, Triager never sees it |
| Ask / payout negotiation in thread | ✅ | 🚫 sealed ask, blind tier, `min(ask, cap)` — the product |
| Attachments | ✅ | ✅ 10 files / 10 MB, allowlist, SHA-256, signed URLs |
| Duplicate warning before submit | 🟡 | ✅ own-similar warning + server fingerprint |
| Submission history + status pills | ✅ | ✅ dashboard, deadline per report |
| Status filter chips with counts | ✅ | ✅ |
| Report chat thread | ✅ | ✅ realtime, rate-limited, email alert without content |
| Needs-info round trip | ✅ | ✅ SLA clock pauses, reply resumes |
| Dispute / appeal | 🟡 | ✅ once, second reviewer, overturn re-decides |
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
| Fund escrow/vault | ✅ | ✅ FHE vault BSC testnet, mock token; ❌ no refund/pause yet |
| Invite/approve/revoke Triagers | ✅ | ✅ per-project, role approval gate |
| Approve new Project Owners | ✅ | 🟡 built, not live: approved Owner approves/rejects pending Owner requests in UI (never own), guard trigger re-validates transition, role_audit logged — needs `migration-triage-tools.sql` live; first Owner still bootstrapped in SQL |
| Incoming reports + deadlines | ✅ | ✅ |
| Pause program / close submissions | ✅ | ✅ one-click Pause/Resume submissions; project stays visible, server (RLS + trigger) rejects new reports, existing reports keep triaging — needs `migration-pause-private.sql` live |
| Private/invite-only program | ✅ | ✅ visibility flag + account-bound Hunter invites (`project_hunters`); private absent from directory, project/chat/submit owner+Triager+invited only, auditor profile never names private — needs `migration-pause-private.sql` live |
| Analytics funnel | ✅ | 🟡 lifecycle/SLA/workload; no funnel/conversion |
| CSV export | ✅ | ✅ metadata only, no amounts, formula-injection safe |
| Webhooks / API keys | ✅ | ❌ |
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
| 2FA / TOTP | ✅ | ❌ |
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
5. 2FA, API keys/webhooks, server-side watchlist.
6. Mainnet path: real token, refund/pause vault, KYC/tax, audit.
