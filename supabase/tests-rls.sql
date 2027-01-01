-- SealedScope RLS negative tests (run AFTER schema.sql, in SQL Editor).
-- Default posture: RLS enabled + no permissive policy = deny. Every check
-- below impersonates a role via JWT claims and must return the EXPECTED
-- result; anything else means stop and fix policies before going live.
-- Replace the three UUIDs with real profile ids (select id,email,role
-- from public.profiles) and the report id with a report owned by the
-- researcher. Wrapped in a transaction that rolls back.
--
-- Sensitive data rule: severity / ask / entitlement / payout must never be
-- plaintext columns or chat text. Schema stores only sealed_ask_ref.

begin;

-- 1) Other researcher cannot read someone else's report or chat.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true); -- OTHER researcher
select 'T1 other-researcher reads report' as test,
       count(*) as rows_visible, 'expect 0' as expected
from public.reports where id = '00000000-0000-0000-0000-0000000000aa';
select 'T2 other-researcher reads chat' as test,
       count(*) as rows_visible, 'expect 0' as expected
from public.messages where report_id = '00000000-0000-0000-0000-0000000000aa';

-- 3) Other researcher cannot insert chat into a report they cannot access.
--    EXPECT: ERROR (new row violates row-level security policy).
-- insert into public.messages (report_id, sender_id, body)
-- values ('00000000-0000-0000-0000-0000000000aa',
--         '00000000-0000-0000-0000-000000000001', 'intrusion attempt');

-- 4) Researcher cannot approve own report (staff-only update).
--    EXPECT: UPDATE 0 (no rows matched under RLS).
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000002', true); -- OWNER researcher
update public.reports set status = 'approved', approved_tier = 4
where id = '00000000-0000-0000-0000-0000000000aa';

-- 5) Researcher cannot self-promote to admin.
--    EXPECT: ERROR 'role can only be changed by the project owner'.
-- update public.profiles set role = 'admin'
-- where id = '00000000-0000-0000-0000-000000000002';

-- 6) Researcher cannot create a report as someone else.
--    EXPECT: ERROR (row-level security policy).
-- insert into public.reports (researcher_id, title)
-- values ('00000000-0000-0000-0000-000000000001', 'forged owner');

-- 7) Admin CAN read the report and update status/tier (blind approve),
--    and still has no column anywhere containing a plain ask amount.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000003', true); -- ADMIN
select 'T7 admin reads report' as test, count(*) as rows_visible, 'expect 1' as expected
from public.reports where id = '00000000-0000-0000-0000-0000000000aa';

-- 7b) Program CAN read/chat but cannot approve or set tier (admin-only).
--    EXPECT: UPDATE 0.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000004', true); -- PROGRAM
update public.reports set status = 'approved', approved_tier = 4
where id = '00000000-0000-0000-0000-0000000000aa';

-- 8) Anonymous (no login) sees nothing.
set local role anon;
select 'T8 anon reads reports' as test, count(*) as rows_visible, 'expect 0' as expected
from public.reports;
select 'T9 anon reads messages' as test, count(*) as rows_visible, 'expect 0' as expected
from public.messages;

-- 10) No plaintext sensitive columns exist.
reset role;
select 'T10 sensitive columns' as test, count(*) as found, 'expect 0' as expected
from information_schema.columns
where table_schema = 'public'
  and column_name ~* '(^|_)(ask|severity|entitlement|payout|amount)($|_)'
  and column_name <> 'sealed_ask_ref';

rollback;

-- 9) Pending Program/Admin request grants NOTHING: a user whose
--    requested_role='admin' but role='researcher', role_status='pending'
--    must read 0 of other people's reports/chat (same as any researcher).
--    EXPECT: rows_visible 0 for both. (Use that user's real UUID.)
-- select set_config('request.jwt.claim.sub', '<PENDING-ADMIN-UUID>', true);
-- select 'T9 pending-admin reads other report' as test, count(*) as rows_visible,
--        'expect 0' as expected
-- from public.reports where researcher_id <> '<PENDING-ADMIN-UUID>';
-- select 'T9b pending-admin reads other chat' as test, count(*) as rows_visible,
--        'expect 0' as expected
-- from public.messages m join public.reports r on r.id = m.report_id
-- where r.researcher_id <> '<PENDING-ADMIN-UUID>';
--
-- 10) Self-approval via API is forced back to pending by the trigger.
--     EXPECT: role_status stays 'pending', role stays 'researcher'.
-- update public.profiles set role_status = 'approved'
-- where id = '<PENDING-ADMIN-UUID>';
-- select role, requested_role, role_status from public.profiles
-- where id = '<PENDING-ADMIN-UUID>';
--
-- 11) Self-promotion via API still errors.
--     EXPECT: ERROR 'role can only be changed by the project owner'.
-- update public.profiles set role = 'admin' where id = '<PENDING-ADMIN-UUID>';

-- 12) Program adds Admin (migration-program-adds-admin.sql). Fixtures:
--     PROGRAM = approved program, ADMIN = approved admin,
--     PENDING-ADMIN = role researcher, requested admin, pending,
--     PENDING-PROGRAM = role researcher, requested program, pending.
--     Run each RPC impersonating that user (set request.jwt.claim.sub).
--
-- 12a) Approved Program approves pending Admin: EXPECT success, target
--      role='admin', role_status='approved', role_decided_by=PROGRAM,
--      one role_audit row (decision='approved', decided_by=PROGRAM).
-- select public.approve_admin_request('<PENDING-ADMIN-UUID>');
--
-- 12b) Admin / Researcher / pending user approving: EXPECT ERROR
--      'only an approved Program can decide Admin requests'.
-- select public.approve_admin_request('<PENDING-ADMIN-UUID>'); -- as ADMIN
-- select public.approve_admin_request('<PENDING-ADMIN-UUID>'); -- as RESEARCHER
-- select public.list_pending_admin_requests();                  -- as ADMIN
--
-- 12c) Program approving a pending PROGRAM request: EXPECT ERROR
--      'not a pending Admin request' (Program stays owner-only).
-- select public.approve_admin_request('<PENDING-PROGRAM-UUID>');
--
-- 12d) Program deciding itself / a plain Researcher: EXPECT ERROR
--      ('Program cannot decide its own role request' / 'not a pending
--      Admin request'). No Researcher->Program path exists in the RPC.
-- select public.approve_admin_request('<PROGRAM-UUID>');       -- as PROGRAM
-- select public.approve_admin_request('<RESEARCHER-UUID>');    -- as PROGRAM
--
-- 12e) Expired pending Admin (>14 days): approve EXPECT ERROR
--      'Admin request expired...'; reject EXPECT success, target back to
--      requested_role='researcher', role_status='approved', audit row
--      decision='rejected'.
-- select public.approve_admin_request('<EXPIRED-PENDING-ADMIN-UUID>');
-- select public.reject_admin_request('<EXPIRED-PENDING-ADMIN-UUID>');
--
-- 12f) Direct API role writes still blocked even for Program: EXPECT
--      ERROR on role change and on audit-field change.
-- update public.profiles set role='admin' where id='<RESEARCHER-UUID>';
-- update public.profiles set role_decided_by='<PROGRAM-UUID>'
--  where id='<RESEARCHER-UUID>';
--
-- 12g) Revoke: Program revokes approved Admin EXPECT success + audit
--      decision='revoked'. The revoked Admin's OLD session then reads
--      0 other people's reports/chat (is_staff false immediately):
-- select public.revoke_admin('<ADMIN-UUID>');                  -- as PROGRAM
-- select count(*) from public.reports
--  where researcher_id <> '<ADMIN-UUID>';  -- as ADMIN, expect 0
--      Admin/researcher calling revoke: EXPECT ERROR
--      'only an approved Program can revoke an Admin'.
--
-- 12h) Audit log: approved Program reads role_audit (rows above);
--      researcher/admin/anon EXPECT 0 rows / permission denied, and
--      direct insert into role_audit EXPECT ERROR for everyone via API.

-- 13) Multi-project (migration-multi-project.sql). Fixtures:
--     PROGRAM-A owns active Project A, PROGRAM-B owns active Project B,
--     ADMIN-A assigned only to A, ADMIN-B assigned only to B,
--     RESEARCHER report R-A bound to Project A.
--
-- 13a) Anon directory: SELECT projects WHERE status='active' EXPECT
--      A+B public rows (name/scope/tier_caps/status only);
--      SELECT reports/messages/profiles as anon EXPECT permission
--      denied / 0 rows. Draft/paused/closed projects EXPECT 0 for anon.
-- 13b) Cross-project read: ADMIN-B / PROGRAM-B reading R-A or its chat
--      EXPECT 0 rows; ADMIN-A / PROGRAM-A EXPECT 1. Direct API by id
--      must not widen this.
-- 13c) Cross-project triage: ADMIN-B UPDATE R-A status/tier EXPECT
--      UPDATE 0; ADMIN-A EXPECT UPDATE 1. ADMIN-A changing R-A
--      project_id/title/summary EXPECT ERROR guard_report_update.
-- 13d) Researcher insert: report with project_id=A (active) EXPECT ok;
--      project_id null, draft/paused/closed project, or another
--      researcher_id EXPECT RLS ERROR.
-- 13e) Program create/edit: PROGRAM-A insert own project EXPECT ok;
--      insert with owner_id=PROGRAM-B, edit Project B, or change
--      owner_id EXPECT RLS/trigger ERROR. Researcher/Admin/pending
--      Program creating a project EXPECT RLS ERROR.
-- 13f) Assignment: PROGRAM-A assign approved ADMIN-B to A EXPECT ok;
--      assign a researcher/pending admin, assign to Project B, or
--      ADMIN-A self-assigning EXPECT RLS ERROR. After delete of the
--      assignment, that Admin reads 0 reports of A immediately.

-- T14 auto-vault negative tests (impersonation scenarios, run manually):
-- 14a) PROGRAM-B (not owner) update vault_address/program_wallet on
--     Project A EXPECT RLS/trigger ERROR; anon update EXPECT ERROR.
-- 14b) Owner sets vault_address once EXPECT ok; owner then tries to swap
--     vault_address or program_wallet EXPECT trigger ERROR (locked).
-- 14c) Researcher/Admin/pending-Program insert vault_events with
--     actor_id <> auth.uid() EXPECT RLS ERROR (no forged audit rows).
-- 14d) PROGRAM-B / unassigned Admin / anon select vault_events of
--     Project A EXPECT 0 rows; owner + assigned Admin EXPECT rows.
-- 14e) Update/delete on vault_events EXPECT permission ERROR (append-only).

-- T15 role profiles (migration-role-profiles.sql). Fixtures as T13 plus
-- RESEARCHER report R-A decided by ADMIN-A, dispute filed by RESEARCHER.
--
-- 15a) Own profile only: RESEARCHER select profiles EXPECT own row only;
--      update own display_name/wallet_address/bio EXPECT ok; update own
--      email EXPECT trigger ERROR; pseudonym >60 chars EXPECT ERROR;
--      wallet '0x123' EXPECT check ERROR. Anon select profiles EXPECT
--      permission denied / 0 rows.
-- 15b) my_profile() as RESEARCHER EXPECT reputation aggregates only
--      (points/valid/highest_tier/accepted_ratio) and NO ask/claim/
--      amount key anywhere in the jsonb; as anon EXPECT ERROR.
--      my_profile() as PROGRAM-B EXPECT only B's projects (no Project A
--      scope/vault/admins); as ADMIN-B EXPECT no decisions/disputes of A.
-- 15c) Decisions: ADMIN-A insert decision for R-A EXPECT ok; ADMIN-B /
--      PROGRAM-A / RESEARCHER insert EXPECT RLS ERROR (decided_by must
--      be the assigned Admin themself); forged decided_by EXPECT ERROR.
--      Select: ADMIN-A + PROGRAM-A EXPECT rows; RESEARCHER, ADMIN-B,
--      PROGRAM-B, anon EXPECT 0 rows. Update/delete EXPECT ERROR.
-- 15d) Disputes: RESEARCHER insert appeal on R-A (approved/rejected)
--      EXPECT ok once; second insert same report EXPECT unique ERROR;
--      insert on submitted/claimed report, or with researcher_id of
--      someone else, EXPECT RLS ERROR. Select: researcher, PROGRAM-A,
--      ADMIN-A EXPECT 1; other researcher/ADMIN-B/anon EXPECT 0.
-- 15e) resolve_dispute: ADMIN-A (original decider) EXPECT ERROR
--      'second reviewer'; ADMIN-B (unassigned) / RESEARCHER / PROGRAM
--      EXPECT ERROR; a second assigned Admin EXPECT success, status
--      upheld/overturned + resolved_by + reason recorded; resolving
--      again EXPECT ERROR 'already resolved'; empty reason EXPECT ERROR.
-- 15f) auditor_profile(wallet) as anon EXPECT active projects that
--      disclosed that wallet only (name/slug/caps/vault), grant_scope
--      'receipt-only', acl_permanent true, and NO report/receipt/amount
--      data; invalid wallet EXPECT ERROR; draft/paused projects of
--      that auditor EXPECT absent.

-- T16 attachments + notifications (migration-attachments-notifications.sql).
-- Fixtures as T13: RESEARCHER report R-A on Project A (PROGRAM-A owner,
-- ADMIN-A assigned); outsiders RESEARCHER-B / PROGRAM-B / ADMIN-B.
--
-- 16a) RESEARCHER upload object 'R-A/<uuid>-poc.png' + metadata row
--      EXPECT ok; PROGRAM-A and ADMIN-A select metadata + storage object
--      EXPECT rows; RESEARCHER-B / PROGRAM-B / ADMIN-B / anon EXPECT
--      0 rows and signed-URL mint EXPECT denied.
-- 16b) Outsider insert metadata for R-A, or object under 'R-A/...',
--      EXPECT RLS ERROR; forged uploader_id <> auth.uid() EXPECT ERROR;
--      object path with non-uuid prefix EXPECT denied (helper false).
-- 16c) 11th attachment on R-A EXPECT ERROR 'attachment limit';
--      size_bytes > 10485760 or sha256 malformed EXPECT check ERROR;
--      bucket public=false, file_size_limit=10485760.
-- 16d) Delete: uploader deletes own metadata+object EXPECT ok;
--      PROGRAM-A/ADMIN-A delete researcher's EXPECT 0 rows affected.
-- 16e) Notifications are trigger-made only: RESEARCHER insert into
--      notifications EXPECT permission ERROR; report insert notifies
--      PROGRAM-A + ADMIN-A, NOT researcher; message from ADMIN-A
--      notifies researcher + PROGRAM-A, not ADMIN-A; status change
--      notifies researcher only; attachment notifies other participants;
--      dispute notifies PROGRAM-A + ADMIN-A.
-- 16f) Own rows only: each user select notifications EXPECT only own;
--      update is_read on own EXPECT ok; update title/body/user_id or
--      another user's row EXPECT permission/RLS ERROR; delete EXPECT
--      permission ERROR; anon EXPECT denied.

-- T17 public Hunter leaderboard (migration-leaderboard.sql).
-- 17a) hunter_leaderboard() as anon EXPECT rows only for Hunters with
--      >=1 valid (approved/claimed) report, ordered by points desc,
--      columns exactly pseudonym/reputation_points/reports_valid/
--      accepted_ratio — NO email/wallet/bio/report text/ask/claim/
--      highest_tier anywhere in the result.
-- 17b) Hunter with only submitted/rejected reports EXPECT absent;
--      Program/Admin profiles EXPECT absent even with reports.
-- 17c) p_limit 0 / 10000 EXPECT clamped to 1..100 rows max;
--      anon select profiles/reports directly EXPECT still denied
--      (the RPC does not widen table access).

-- T18 email / Google / wallet sign-in (migration-social-web3-auth.sql).
-- 18a) New auth user with email NULL (wallet/Web3) EXPECT profile row
--      created, role='researcher', requested_role from metadata
--      whitelist only, Triager/Project Owner picks EXPECT pending,
--      display_name from user_name/preferred_username or 'Hunter',
--      never a Google full_name.
-- 18b) Wallet/Google user updating own requested_role EXPECT pending
--      (guard trigger), updating own role EXPECT ERROR — social and
--      wallet sign-in grant no extra privilege.
-- 18c) profiles.email null EXPECT no unique/lookup breakage; anon
--      select profiles EXPECT still denied.

-- T19 triage lifecycle (migration-triage-lifecycle.sql).
-- Lifecycle: submitted -> triaging -> needs_info -> approved ->
-- retesting -> resolved; duplicate/rejected terminal with reason.
-- 19a) triage_report as ADMIN-A (assigned): submitted->needs_info
--      without reason EXPECT ERROR; with reason EXPECT ok +
--      decision log row; RESEARCHER message on needs_info report
--      EXPECT status back to triaging automatically.
-- 19b) Duplicate: triage_report duplicate without duplicate_of
--      EXPECT ERROR; duplicate_of = later report / other project /
--      itself / another duplicate EXPECT ERROR; valid earlier
--      same-project original EXPECT ok, approved_tier stays null.
-- 19c) Role split: RESEARCHER triage_report EXPECT ERROR; PROGRAM-A
--      (owner) triage_report EXPECT ERROR (owner never triages or
--      approves); ADMIN-B (unassigned) EXPECT ERROR; triage_report
--      to approved/claimed EXPECT ERROR (on-chain only).
-- 19d) Direct UPDATE bypass: ADMIN-A update status='duplicate'
--      without reason/duplicate_of EXPECT trigger ERROR; update
--      title/summary/asset EXPECT ERROR (evidence immutable).
-- 19e) Assign: assign_report as ADMIN-A EXPECT assigned_to=self;
--      assigning an unassigned Triager EXPECT ERROR.
-- 19f) Retest: request_retest on submitted EXPECT ERROR; on
--      approved without fix_note EXPECT ERROR; PROGRAM-A with fix
--      note EXPECT retesting + retest_count+1; confirm_retest pass
--      by RESEARCHER owner EXPECT resolved; fail without reason
--      EXPECT ERROR, with reason EXPECT back to pre-retest status;
--      outsider confirm EXPECT ERROR.
-- 19g) owner_dashboard as PROGRAM-A EXPECT own projects only,
--      lifecycle/SLA/workload aggregates, NO approved_tier/ask/
--      amount keys; as ADMIN-A/RESEARCHER/anon EXPECT ERROR.
-- 19h) Reputation: resolved report EXPECT still counts valid +
--      points in my_profile()/hunter_leaderboard(); duplicate
--      EXPECT +2 points, not counted valid, not in accepted ratio.

-- T20 CAS guard + claim idempotency (migration-triage-lifecycle.sql).
-- 20a) Stale triage: ADMIN-A triage_report(p_expected_status='submitted')
--      after ADMIN-B already moved it to needs_info EXPECT ERROR
--      'stale report'; with p_expected_status='needs_info' EXPECT ok.
-- 20b) Reopen alignment: triage_report to 'triaging' from claimed or
--      retesting EXPECT ERROR (payout sent / retest running); from
--      approved or resolved EXPECT ok.
-- 20c) assign_report on claimed/resolved/duplicate EXPECT ERROR
--      (open queue only); on submitted/triaging/needs_info EXPECT ok.
-- 20d) Claim idempotency: RESEARCHER owner mark_report_claimed on
--      approved EXPECT ok -> claimed; second and third calls EXPECT
--      ok no-op (still claimed, no error, no duplicate decision);
--      non-owner mark_report_claimed EXPECT ERROR even when claimed;
--      owner on submitted/triaging EXPECT ERROR.
-- 20e) Concurrent claim sync (two sessions, same owner): both calls
--      EXPECT ok, exactly one status change; on-chain second claim
--      EXPECT BadStatus revert (exactly-once payout), UI retry
--      EXPECT already-claimed success + web sync, no second tx.

-- T21 project chat + chat email (migration-project-chat-email.sql).
-- 21a) Anon select/insert project_messages EXPECT denied; authenticated
--      RESEARCHER/PROGRAM/ADMIN select+insert on ACTIVE Project A
--      EXPECT ok; forged sender_id <> auth.uid() EXPECT RLS ERROR;
--      sender_name/sender_role in the row EXPECT stamped from profile,
--      not client-supplied values.
-- 21b) Draft project chat: owner + assigned Triager EXPECT ok, other
--      authenticated users EXPECT 0 rows / insert RLS ERROR.
-- 21c) Rate limit: 11th message within a minute EXPECT ERROR
--      'rate limit'; body empty or >1000 chars EXPECT check ERROR.
-- 21d) Delete: sender own EXPECT ok; project owner and assigned
--      Triager delete others' EXPECT ok; unrelated Hunter delete
--      EXPECT 0 rows; update EXPECT permission ERROR.
-- 21e) Project message notifies owner + assigned Triagers + recent
--      participants, never sender; notification kind='project_message'
--      with project_id set.
-- 21f) Email outbox: report/project chat notification for a profile
--      with email + opt-in EXPECT exactly one pending email_outbox row
--      per user/thread/15-min bucket (second message same bucket: no
--      new row); opt-out or null email EXPECT no row; outbox contains
--      no body/title/amount columns; authenticated/anon select/insert
--      email_outbox and execute claim_email_outbox EXPECT denied.
-- 21g) Backdated created_at / forged id insert EXPECT row stamped
--      now() with server id (rate limit cannot be bypassed); parallel
--      inserts EXPECT advisory lock keeps 10/minute cap.
-- 21h) Delete by unassigned Triager EXPECT 0 rows returned (UI must
--      keep the message); realtime DELETE payload EXPECT project_id
--      present (replica identity full).
-- 21i) claim_email_outbox reclaims status='sending' claimed >10 min
--      ago; fresh sending EXPECT not reclaimed.

-- T22 duplicate intelligence + submit limits
-- (migration-duplicate-intel.sql).
-- 22a) Quota: RESEARCHER 4th report same project within 1h EXPECT
--      ERROR '3 reports per project per hour'; 11th in a day EXPECT
--      ERROR; 21st open EXPECT ERROR; parallel inserts EXPECT
--      advisory lock keeps the cap; backdated created_at / forged id
--      / status='approved' insert EXPECT server-stamped submitted.
-- 22b) Fingerprint: renamed title, same asset/category/root cause
--      EXPECT same normalized_asset and high possible-duplicate
--      score; unrelated asset/category EXPECT below threshold.
-- 22c) Privacy: RESEARCHER (even report owner) calling
--      possible_duplicate_reports EXPECT ERROR; unassigned Triager
--      and other Project Owner EXPECT ERROR; assigned Triager and
--      owning Project Owner EXPECT candidates with score/reasons
--      and NO summary/chat/ask/amount fields; anon EXPECT denied.
-- 22d) Evidence: update root_cause/cwe_id/fingerprint EXPECT ERROR.
-- 22e) Decisions: report_decisions approved/rejected/duplicate/
--      needs_info with empty reason EXPECT ERROR; with reason ok.
-- 22f) Projects: 4th project same owner within a day EXPECT ERROR.

-- T23 QC hardening (same migration-duplicate-intel.sql).
-- 23a) Presets: RESEARCHER insert with status='approved',
--      approved_tier=4, duplicate_of/assigned_to/decided_at set
--      EXPECT server-stamped submitted, tier null, lifecycle null.
-- 23b) Direct bypass: assigned Triager UPDATE reports set
--      status='approved', approved_tier=4 EXPECT permission ERROR;
--      INSERT report_decisions EXPECT permission ERROR.
-- 23c) sync_report_decision: unassigned Triager/Owner/Hunter EXPECT
--      ERROR; assigned Triager wrong expected status EXPECT stale
--      ERROR; empty reason EXPECT ERROR; tier 0/5 approve EXPECT
--      ERROR; valid approve/reject EXPECT status+tier+reason moved
--      and exactly one report_decisions row in same transaction.
-- 23d) Project lock: insert status='active' with vault preset EXPECT
--      draft + vault null; after vault bound, update tier_caps /
--      triager_address / auditor_address EXPECT ERROR.
-- 23e) Dispute preset status='overturned'/resolved_by EXPECT open.
-- 23f) vault_events duplicate (tx_hash, action) EXPECT unique ERROR.
-- 23g) Report chat: 21st message in a minute EXPECT rate-limit ERROR.
-- 23h) Leaderboard: duplicate of rejected/submitted original earns
--      0; 4th duplicate of one valid original earns 0.
-- 23i) Email routing: report insert EXPECT email_outbox
--      report_submitted for Owner + assigned Triagers (not Hunter);
--      status change EXPECT status_changed for Hunter; opt-out/no
--      email EXPECT no row; 7th alert/hour and 21st/day per
--      recipient EXPECT suppressed; outbox has no body/title/amount.
