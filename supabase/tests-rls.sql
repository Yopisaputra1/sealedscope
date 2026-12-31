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
