# Role access — researched from Bugcrowd, Intigriti, HackerOne, Immunefi

Researched 2027-01-01 from official docs, then applied to SealedScope.
Product text is English; this file is the design record.

## What the four platforms do

### HackerOne (docs.hackerone.com/en/articles/9095492-permissions)
- Org Member: view-only by default, no settings pages. Org Admin: edit
  users/groups/auth/API tokens, view audit log.
- Engagement: **Read only** vs **Program admin** (scope, guidelines,
  bounty settings, invitations, response targets, integrations).
- Report permissions are split three ways: **Read only** (view +
  internal comments), **Report** (public comments, change state
  assign/triage/close, request retests, suggest bounty, participants,
  disclosure), **Reward** (award bounty, retests with awards, suggest).
  Key lesson: *changing report state* and *awarding money* are
  separate permissions.
- States: New → Needs More Info (reply in report; >30 days closes
  Informative) → Triaged → Resolved / Duplicate / Informative /
  Not Applicable / Spam. Retest: program invites hacker; fixed →
  Resolved + bounty; still exists → back to Triaged.
- Reputation: Triaged/Resolved +7, duplicate of a resolved report
  (pre-public) +2, Not Applicable −5, Spam −10, retest +2.
- Response targets: time waiting on the hacker (Needs More Info) is
  excluded from the program's response clock.

### Bugcrowd (docs.bugcrowd.com — roles & submission status)
- Two levels: Organization (Owner = full access; Member = no program
  access until assigned; User Admin = add/delete members only, no
  program access) and Program (**Administrator** = reward + edit
  settings + assign roles, **Analyst** = view/edit submissions,
  comment, message researcher, set statuses, prioritize, assign
  submissions — but no reward, no settings; **Viewer** = view/export
  only).
- States: Open (New, Triaged) → Accepted (Unresolved = valid, needs
  fix, reward it; Resolved = fixed; Informational = reproducible,
  won't fix) / Rejected (Out of Scope, Not Reproducible, Not
  Applicable). Duplicate must name the original submission (or a
  known-issue artifact), inherits the original's end state, and a
  report can **never** be a duplicate of a Resolved one — if it still
  reproduces, the fix was bypassed and it is a new valid report.
- Blocked-by filter (customer / researcher / operations) and preset
  queues: Processing, Blocked, To review, To fix, Fixed.

### Intigriti (kb.intigriti.com — submission states, handling, triage)
- Managed triage first: reproduce, scope-check, dedupe, severity
  sense-check; noise (duplicate/spam/out-of-scope/not-applicable)
  closed before the customer sees it. Customer queue = **Pending**,
  then Accept (bounty auto-created from severity/tier) or Reject with
  a mandatory close reason + explanation message; Resolved after fix.
- States: Draft → Triage → Pending → Accepted → Closed → Archived.
  Close reasons: Resolved, Duplicate (link parent submission),
  Accepted risk, Informative, Out of scope, Spam, Not applicable.
- Duplicate = same root cause, same fix, even if PoC differs; still a
  valid finding, handled consistently. Related ≠ duplicate.
- API role scope: Company admin = all submissions; Program admin =
  all in program; Program member/editor = only submissions assigned
  to them; group member = only group submissions.

### Immunefi (support docs — user roles, processing reports)
- Project roles: **Admin** (all reports, full actions, only role that
  edits program settings / adds users / changes roles; cannot edit own
  role), **Triager** (same report access/actions as Admin, no settings,
  no user management), **Member** (limited: subscribed reports only,
  cannot see reports before subscription), **Finance** (payment role:
  subscribed/confirmed reports, participants/feedback, comments; no
  status/severity changes).
- Flow: automated spam filter → escalate → project self-triages;
  invalid = reply rationale + Closed; not enough info = ask questions;
  resolved = Closed (invalid) or Paid (bounty + fee paid, tx ids in
  dashboard). Duplicate of a fix bypass = valid, must be rewarded.
  Project decides validity; mediation is non-binding.

## Applied to SealedScope

SealedScope keeps four roles — the separation is stricter than the
platforms above because the payout decision itself is sealed:

| Capability | Project Owner | Triager | Hunter | Auditor | Public |
|---|---|---|---|---|---|
| Create/edit project, scope, caps, policy | own projects | – | – | – | view active |
| Deploy/fund vault (own wallet) | own projects | – | – | – | view vault |
| Add/approve/revoke Triagers | yes | – | – | – | – |
| Assign Triager to project | own projects | – | – | – | – |
| Read reports + chat | own projects | assigned projects | own only | – | – |
| Lifecycle: needs-info / duplicate-of / reject (written reason) | – | assigned only | reply (auto back to triaging) | – | – |
| Assign report to self / queue order | view workload | yes | – | – | – |
| Blind approve tier / reject on-chain | **denied** | assigned, wallet-bound | – | – | – |
| Request retest (fix note) | own projects | assigned | – | – | – |
| Confirm retest pass/fail | – | assigned | own report | – | – |
| Claim min(ask, cap) once | – | – | own, wallet-bound | – | – |
| Decrypt ask/severity | denied | denied | own | denied | denied |
| Decrypt entitlement/receipt | denied | denied | own | granted only | denied |
| Owner dashboard (SLA, workload, breach rate) | own projects | – | – | – | – |
| Leaderboard (points only) | view | view | view | view | view |

Design choices taken from the research:
1. **State vs money split** (HackerOne Report vs Reward; Bugcrowd
   Analyst vs Administrator; Immunefi Triager vs Admin/Finance):
   Triager moves lifecycle + approves blind; Owner controls program,
   users and funding but can never approve or decrypt. Nobody holds
   both keys.
2. **Assignment-scoped access** (Intigriti member/editor, Bugcrowd
   program roles, Immunefi Member subscription): a Triager sees only
   projects they are assigned to; unassigned = no report access,
   enforced by RLS, not just hidden UI.
3. **Lifecycle** (all four): submitted → triaging → needs_info
   (SLA clock pauses, Hunter reply returns it to triaging) →
   approved → retesting → resolved; duplicate/rejected are terminal
   with a mandatory written reason; duplicate must link an earlier
   same-project original that is not itself a duplicate.
4. **Duplicate fairness** (Bugcrowd/Immunefi/HackerOne): a bypass of
   a resolved fix is a new report, never a duplicate; duplicate
   earns 2 reputation points, valid (approved/claimed/retesting/
   resolved) earns 10 + 5/tier, and confirming a fix never erases
   points already earned.
5. **Queue discipline** (Bugcrowd blocked-by/presets, HackerOne
   response targets): queue sorts overdue SLA first, then due-soon,
   mine/unassigned, retests, waiting-on-Hunter, decided last;
   filters: all / mine / unassigned / overdue / waiting / retesting.
6. **Owner analytics without amounts** (HackerOne response
   efficiency, Bugcrowd program view): per-project lifecycle counts,
   SLA overdue/breach rate, average first-triage time, Triager
   workload — aggregates only, tier and amounts stay sealed.

Deliberately not copied: a separate read-only Viewer/Finance login
(Auditor is the read-only receipt role; payout is the vault, not a
finance desk), managed-triage staff accounts (Triager is per-project),
and platform mediation (second-reviewer dispute already covers it;
neutral platform mediation stays a known gap, see AUDIT.md).
