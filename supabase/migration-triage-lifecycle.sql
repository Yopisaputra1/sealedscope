-- SealedScope triage lifecycle (run once in the Supabase SQL Editor,
-- after migration-role-profiles.sql + migration-platform-gaps.sql).
--
-- Lifecycle: submitted -> triaging -> needs_info (SLA paused, waiting
-- on Hunter; their chat reply moves it back to triaging)
--   -> approved (blind tier, on-chain only) -> claimed
--   -> retesting (fix deployed) -> resolved (retest passed)
-- Terminal with written reason: duplicate (linked to the first
-- report of the same root cause) and rejected.
-- Transitions, duplicate-of validity, written reasons and Triager
-- assignment are enforced HERE (trigger + RPCs), not just in the UI.
-- Ask/severity/tier stay sealed: approved_tier keeps its revoked
-- column grant; nothing here returns it.
--
-- NOTE on enum values: they are added first and only ever compared
-- via status::text below, so this file is safe to run in one go.

alter type public.report_status add value if not exists 'needs_info';
alter type public.report_status add value if not exists 'duplicate';
alter type public.report_status add value if not exists 'retesting';
alter type public.report_status add value if not exists 'resolved';

alter table public.reports
  add column if not exists duplicate_of uuid
    references public.reports (id) on delete set null,
  add column if not exists assigned_to uuid
    references public.profiles (id) on delete set null,
  add column if not exists decision_category text
    check (decision_category is null or decision_category in
      ('valid','duplicate','not_applicable','needs_info','informative',
       'retest_requested','retest_passed','retest_failed')),
  add column if not exists status_reason text not null default ''
    check (char_length(status_reason) <= 1000),
  add column if not exists fix_note text not null default ''
    check (char_length(fix_note) <= 2000),
  add column if not exists pre_retest_status text
    check (pre_retest_status is null
           or pre_retest_status in ('approved','claimed')),
  add column if not exists retest_count int not null default 0
    check (retest_count >= 0),
  add column if not exists first_triaged_at timestamptz,
  add column if not exists decided_at timestamptz,
  add column if not exists retest_requested_at timestamptz,
  add column if not exists resolved_at timestamptz,
  add column if not exists status_changed_at timestamptz not null default now();

alter table public.reports
  drop constraint if exists reports_duplicate_not_self;
alter table public.reports
  add constraint reports_duplicate_not_self
  check (duplicate_of is null or duplicate_of <> id);

create index if not exists reports_queue_idx
  on public.reports (project_id, status, created_at);
create index if not exists reports_assigned_idx
  on public.reports (assigned_to, status);
create index if not exists reports_duplicate_of_idx
  on public.reports (duplicate_of);

-- Lifecycle columns are readable by report participants (RLS still
-- scopes rows); approved_tier stays revoked (migration-audit-fixes).
grant select (duplicate_of, assigned_to, decision_category, status_reason,
              fix_note, retest_count, first_triaged_at, decided_at,
              retest_requested_at, resolved_at, status_changed_at)
  on public.reports to authenticated;

-- Evidence is immutable through the API, now including the structured
-- fields. Only lifecycle fields may change, and only as below.
create or replace function public.guard_report_update()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  if new.researcher_id is distinct from old.researcher_id
     or new.project_id is distinct from old.project_id
     or new.title is distinct from old.title
     or new.summary is distinct from old.summary
     or new.sealed_ask_ref is distinct from old.sealed_ask_ref
     or new.created_at is distinct from old.created_at then
    raise exception 'report evidence is immutable; only lifecycle fields may change';
  end if;
  -- Structured fields exist after migration-platform-gaps; guard them
  -- only when present in the row type.
  begin
    if new.asset is distinct from old.asset
       or new.category is distinct from old.category
       or new.impact is distinct from old.impact
       or new.steps is distinct from old.steps then
      raise exception 'report evidence is immutable; only lifecycle fields may change';
    end if;
  exception when undefined_column then null;
  end;
  return new;
end $$;

-- Transition guard: the lifecycle map + invariants, for every writer
-- (direct API update, RPCs, claim sync). Owner/SQL bypass above.
create or replace function public.guard_report_lifecycle()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  allowed boolean;
  target public.reports;
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;

  if new.status::text is distinct from old.status::text then
    allowed := case old.status::text
      when 'submitted' then new.status::text in
        ('triaging','needs_info','duplicate','rejected','approved')
      when 'triaging' then new.status::text in
        ('submitted','needs_info','duplicate','rejected','approved')
      when 'needs_info' then new.status::text in
        ('triaging','duplicate','rejected','approved')
      when 'duplicate' then new.status::text in ('triaging')
      when 'rejected' then new.status::text in ('triaging')
      when 'approved' then new.status::text in
        ('claimed','retesting','triaging','rejected')
      when 'claimed' then new.status::text in ('retesting')
      when 'retesting' then new.status::text in
        ('resolved','approved','claimed')
      when 'resolved' then new.status::text in ('claimed','triaging')
      else false end;
    if not allowed then
      raise exception 'invalid lifecycle transition % -> %',
        old.status::text, new.status::text;
    end if;
    new.status_changed_at := now();
    if old.status::text = 'submitted' and new.first_triaged_at is null then
      new.first_triaged_at := now();
    end if;
    if new.status::text in ('approved','rejected','duplicate') then
      new.decided_at := now();
    end if;
    if new.status::text = 'resolved' then
      new.resolved_at := now();
    end if;
  end if;

  -- Tier hygiene: no tier outside a valid decision.
  if new.status::text in ('submitted','triaging','needs_info','duplicate') then
    new.approved_tier := null;
  elsif new.status::text = 'rejected' then
    new.approved_tier := 0;
  end if;

  -- Written reasons are mandatory where the Hunter loses or waits.
  if new.status::text in ('needs_info','duplicate','rejected')
     and char_length(btrim(coalesce(new.status_reason, ''))) < 3 then
    raise exception 'a written reason is required for %', new.status::text;
  end if;
  if new.status::text = 'retesting'
     and char_length(btrim(coalesce(new.fix_note, ''))) < 3 then
    raise exception 'a fix note is required to request a retest';
  end if;

  -- Duplicate-of: linked, same project, earlier, not itself a
  -- duplicate (first valid report wins; no chains, no cycles).
  if new.status::text = 'duplicate' then
    if new.duplicate_of is null then
      raise exception 'duplicate must link to the original report (duplicate_of)';
    end if;
    select * into target from public.reports where id = new.duplicate_of;
    if not found then raise exception 'duplicate target not found'; end if;
    if target.project_id is distinct from new.project_id then
      raise exception 'duplicate target must be in the same project';
    end if;
    if target.created_at >= new.created_at then
      raise exception 'duplicate target must be the earlier report (first wins)';
    end if;
    if target.status::text = 'duplicate' then
      raise exception 'duplicate target is itself a duplicate; link the original';
    end if;
  elsif new.duplicate_of is not null then
    raise exception 'duplicate_of is only set on duplicate reports';
  end if;

  -- Assignee must be a Triager assigned to this project.
  if new.assigned_to is not null
     and (new.project_id is null
          or not exists (select 1 from public.project_admins pa
                          where pa.project_id = new.project_id
                            and pa.admin_id = new.assigned_to)) then
    raise exception 'assignee must be a Triager assigned to this project';
  end if;
  return new;
end $$;
drop trigger if exists guard_report_lifecycle on public.reports;
create trigger guard_report_lifecycle before update on public.reports
  for each row execute function public.guard_report_lifecycle();

-- Decision history accepts the full lifecycle vocabulary.
alter table public.report_decisions
  drop constraint if exists report_decisions_decision_check;
alter table public.report_decisions
  add constraint report_decisions_decision_check check (decision in
    ('submitted','triaging','needs_info','approved','rejected',
     'duplicate','retesting','resolved','claimed'));

-- Hunter reply while needs_info moves the report back to triaging
-- (SLA clock resumes). Only the report's own Hunter triggers this.
create or replace function public.resume_on_hunter_reply()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.reports
     set status = 'triaging'::public.report_status
   where id = new.report_id
     and researcher_id = new.sender_id
     and status::text = 'needs_info';
  return new;
end $$;
drop trigger if exists resume_on_hunter_reply on public.messages;
create trigger resume_on_hunter_reply after insert on public.messages
  for each row execute function public.resume_on_hunter_reply();

-- Disputes also open after a duplicate decision.
drop policy if exists report_disputes_insert on public.report_disputes;
create policy report_disputes_insert on public.report_disputes
  for insert to authenticated
  with check (researcher_id = auth.uid()
    and exists (select 1 from public.reports r
                where r.id = report_id and r.researcher_id = auth.uid()
                  and r.status::text in ('approved','rejected','duplicate')));

-- Claim sync also works after retest/resolved (fix verified before
-- the Hunter collected): approved/retesting/resolved -> claimed.
-- IDEMPOTENT: the on-chain claim is exactly-once, so a retry after a
-- timeout / double-click / failed first sync must succeed as a no-op
-- when the report is already claimed by its owner, never strand the
-- web status at approved. The single UPDATE ... WHERE status IN (...)
-- is the CAS: concurrent retries serialize on the row lock and the
-- loser re-reads status='claimed' and returns cleanly.
create or replace function public.mark_report_claimed(p_report_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.reports
     set status = 'claimed'::public.report_status, updated_at = now()
   where id = p_report_id and researcher_id = auth.uid()
     and status::text in ('approved','retesting','resolved');
  if found then return; end if;
  if exists (select 1 from public.reports
              where id = p_report_id and researcher_id = auth.uid()
                and status::text = 'claimed') then
    return; -- already claimed: idempotent retry, nothing to do
  end if;
  raise exception 'only the report owner can mark an approved report claimed';
end $$;
revoke all on function public.mark_report_claimed(uuid) from public, anon;
grant execute on function public.mark_report_claimed(uuid) to authenticated;

-- Triage action (assigned Triager only). Approve/claim are NOT here:
-- they stay on-chain so web status can never diverge from the vault.
drop function if exists public.triage_report(uuid, text, text, uuid, text);
create or replace function public.triage_report(
  p_report_id uuid, p_status text, p_reason text default '',
  p_duplicate_of uuid default null, p_category text default null,
  p_expected_status text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  r public.reports;
begin
  if p_status not in ('submitted','triaging','needs_info','duplicate','rejected') then
    raise exception 'triage status must be submitted/triaging/needs_info/duplicate/rejected (approve/claim are on-chain)';
  end if;
  select * into r from public.reports where id = p_report_id for update;
  if not found then raise exception 'report not found'; end if;
  if r.project_id is null or not public.is_project_admin(r.project_id) then
    raise exception 'only a Triager assigned to this project can triage its reports';
  end if;
  -- CAS: the caller states the status it saw; under the row lock a
  -- mismatch means another Triager/Hunter moved first — fail stale
  -- instead of silently overwriting that decision.
  if p_expected_status is not null
     and r.status::text is distinct from p_expected_status then
    raise exception 'stale report: expected %, now % — refresh and retry',
      p_expected_status, r.status::text;
  end if;
  -- Reopen alignment with guard_report_lifecycle: only approved /
  -- resolved may reopen to triaging. Claimed (payout sent) and
  -- retesting (fix check running) must not be triaged over.
  if r.status::text in ('approved','claimed','retesting','resolved')
     and not (p_status = 'triaging'
              and r.status::text in ('approved','resolved')) then
    raise exception 'report is %; only approved/resolved can reopen to triaging', r.status::text;
  end if;
  update public.reports set
    status = p_status::public.report_status,
    status_reason = left(btrim(coalesce(p_reason, '')), 1000),
    decision_category = coalesce(p_category,
      case p_status when 'needs_info' then 'needs_info'
                    when 'duplicate' then 'duplicate' else decision_category end),
    duplicate_of = case when p_status = 'duplicate' then p_duplicate_of else null end,
    assigned_to = coalesce(assigned_to, auth.uid()),
    updated_at = now()
  where id = p_report_id;
  insert into public.report_decisions (report_id, decided_by, decision, tier, reason)
  values (p_report_id, auth.uid(), p_status, null,
          left(btrim(coalesce(p_reason, '')), 1000));
end $$;
revoke all on function public.triage_report(uuid, text, text, uuid, text, text)
  from public, anon;
grant execute on function public.triage_report(uuid, text, text, uuid, text, text)
  to authenticated;

-- Assign a report to a Triager of its project (queue ownership).
create or replace function public.assign_report(
  p_report_id uuid, p_assigned_to uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  r public.reports;
begin
  select * into r from public.reports where id = p_report_id for update;
  if not found then raise exception 'report not found'; end if;
  if r.project_id is null or not public.is_project_admin(r.project_id) then
    raise exception 'only a Triager assigned to this project can assign its reports';
  end if;
  if r.status::text not in ('submitted','triaging','needs_info','retesting') then
    raise exception 'report is %; assignment is for the open queue only', r.status::text;
  end if;
  update public.reports
     set assigned_to = p_assigned_to, updated_at = now()
   where id = p_report_id;
end $$;
revoke all on function public.assign_report(uuid, uuid) from public, anon;
grant execute on function public.assign_report(uuid, uuid) to authenticated;

-- Request retest: Project Owner or assigned Triager, fix note
-- required, only from approved/claimed. Remembers the pre-retest
-- state so a failed retest returns there (payout/reputation intact).
create or replace function public.request_retest(
  p_report_id uuid, p_fix_note text)
returns void language plpgsql security definer set search_path = public as $$
declare
  r public.reports;
begin
  if char_length(btrim(coalesce(p_fix_note, ''))) < 3 then
    raise exception 'a fix note is required to request a retest';
  end if;
  select * into r from public.reports where id = p_report_id for update;
  if not found then raise exception 'report not found'; end if;
  if r.project_id is null
     or not (public.owns_project(r.project_id)
             or public.is_project_admin(r.project_id)) then
    raise exception 'only the Project Owner or an assigned Triager can request a retest';
  end if;
  if r.status::text not in ('approved','claimed') then
    raise exception 'retest opens after blind approval (report is %)', r.status::text;
  end if;
  update public.reports set
    status = 'retesting'::public.report_status,
    pre_retest_status = r.status::text,
    fix_note = left(btrim(p_fix_note), 2000),
    decision_category = 'retest_requested',
    retest_count = retest_count + 1,
    retest_requested_at = now(),
    updated_at = now()
  where id = p_report_id;
  insert into public.report_decisions (report_id, decided_by, decision, tier, reason)
  values (p_report_id, auth.uid(), 'retesting', null,
          left(btrim(p_fix_note), 1000));
end $$;
revoke all on function public.request_retest(uuid, text) from public, anon;
grant execute on function public.request_retest(uuid, text) to authenticated;

-- Confirm retest: the Hunter who reported it, or an assigned
-- Triager. Pass -> resolved. Fail (reason required) -> back to the
-- pre-retest approved/claimed state; fix again and re-request.
create or replace function public.confirm_retest(
  p_report_id uuid, p_passed boolean, p_reason text default '')
returns void language plpgsql security definer set search_path = public as $$
declare
  r public.reports;
begin
  select * into r from public.reports where id = p_report_id for update;
  if not found then raise exception 'report not found'; end if;
  if not (r.researcher_id = auth.uid()
          or (r.project_id is not null
              and public.is_project_admin(r.project_id))) then
    raise exception 'only the Hunter or an assigned Triager can confirm a retest';
  end if;
  if r.status::text <> 'retesting' then
    raise exception 'report is not in retesting (it is %)', r.status::text;
  end if;
  if not p_passed and char_length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'a failed retest needs written evidence';
  end if;
  update public.reports set
    status = (case when p_passed then 'resolved'
                   else coalesce(pre_retest_status, 'approved') end)
             ::public.report_status,
    status_reason = left(btrim(coalesce(p_reason, '')), 1000),
    decision_category = case when p_passed then 'retest_passed'
                             else 'retest_failed' end,
    updated_at = now()
  where id = p_report_id;
  insert into public.report_decisions (report_id, decided_by, decision, tier, reason)
  values (p_report_id, auth.uid(),
          case when p_passed then 'resolved' else 'retesting' end, null,
          left(btrim(coalesce(p_reason, '')), 1000));
end $$;
revoke all on function public.confirm_retest(uuid, boolean, text)
  from public, anon;
grant execute on function public.confirm_retest(uuid, boolean, text)
  to authenticated;

-- Project Owner dashboard aggregates (server-side twin of the client
-- ownerSummary): lifecycle counts, SLA overdue/breach, first-triage
-- speed, Triager workload. No tier, no amounts, own projects only.
create or replace function public.owner_dashboard()
returns jsonb language plpgsql stable security definer
set search_path = public as $$
declare
  result jsonb;
begin
  if not public.is_approved_program() then
    raise exception 'only an approved Project Owner has an owner dashboard';
  end if;
  select jsonb_build_object(
    'projects', coalesce((
      select jsonb_agg(p order by p ->> 'name')
      from (
        select jsonb_build_object(
          'id', pr.id, 'name', pr.name, 'slug', pr.slug,
          'status', pr.status, 'sla_days', pr.sla_days,
          'vault_address', pr.vault_address,
          'reports', count(r.id),
          'open', count(r.id) filter (where r.status::text in
            ('submitted','triaging','needs_info','retesting')),
          'overdue', count(r.id) filter (where
            r.status::text in ('submitted','triaging')
            and r.created_at + (pr.sla_days || ' days')::interval < now()),
          'needs_info', count(r.id) filter (where r.status::text = 'needs_info'),
          'retesting', count(r.id) filter (where r.status::text = 'retesting'),
          'duplicate', count(r.id) filter (where r.status::text = 'duplicate'),
          'resolved', count(r.id) filter (where r.status::text = 'resolved'),
          'valid', count(r.id) filter (where r.status::text in
            ('approved','claimed','retesting','resolved')),
          'by_status', coalesce((
            select jsonb_object_agg(st, c) from (
              select r2.status::text as st, count(*) as c
              from public.reports r2 where r2.project_id = pr.id
              group by r2.status::text) s), '{}'::jsonb)
        ) as p
        from public.projects pr
        left join public.reports r on r.project_id = pr.id
        where pr.owner_id = auth.uid()
        group by pr.id
      ) s), '[]'::jsonb),
    'workload', coalesce((
      select jsonb_agg(w order by (w ->> 'overdue')::int desc, (w ->> 'open')::int desc)
      from (
        select jsonb_build_object(
          'assignee', r.assigned_to,
          'assignee_name', ap.display_name,
          'open', count(*),
          'overdue', count(*) filter (where
            r.status::text in ('submitted','triaging')
            and r.created_at + (pr.sla_days || ' days')::interval < now()),
          'needs_info', count(*) filter (where r.status::text = 'needs_info'),
          'retesting', count(*) filter (where r.status::text = 'retesting')
        ) as w
        from public.reports r
        join public.projects pr on pr.id = r.project_id
        left join public.profiles ap on ap.id = r.assigned_to
        where pr.owner_id = auth.uid()
          and r.status::text in ('submitted','triaging','needs_info','retesting')
        group by r.assigned_to, ap.display_name
      ) s), '[]'::jsonb),
    'avg_first_triage_hours', (
      select avg(extract(epoch from (r.first_triaged_at - r.created_at)) / 3600)
      from public.reports r
      join public.projects pr on pr.id = r.project_id
      where pr.owner_id = auth.uid() and r.first_triaged_at is not null),
    'sla_breach_rate', (
      select case when count(*) = 0 then null
        else count(*) filter (where r.decided_at is not null
          and r.decided_at > r.created_at + (pr.sla_days || ' days')::interval)
          ::numeric / count(*) end
      from public.reports r
      join public.projects pr on pr.id = r.project_id
      where pr.owner_id = auth.uid()
        and r.status::text in ('approved','claimed','rejected','duplicate','resolved'))
  ) into result;
  return result;
end $$;
revoke all on function public.owner_dashboard() from public, anon;
grant execute on function public.owner_dashboard() to authenticated;

-- Reputation refresh: valid = approved/claimed/retesting/resolved
-- (a confirmed fix must not erase points), duplicate earns 2.
create or replace function public.my_profile()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  me public.profiles;
  extra jsonb := '{}'::jsonb;
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;
  select * into me from public.profiles where id = auth.uid();
  if not found then raise exception 'profile not found'; end if;

  if me.role = 'researcher' then
    select jsonb_build_object(
      'reports_total', count(*),
      'reports_valid', count(*) filter (where status::text in ('approved', 'claimed', 'retesting', 'resolved')),
      'reports_duplicate', count(*) filter (where status::text = 'duplicate'),
      'reports_resolved', count(*) filter (where status::text = 'resolved'),
      'reports_rejected', count(*) filter (where status = 'rejected'),
      'reports_claimed', count(*) filter (where status = 'claimed'),
      'reports_open', count(*) filter (where status::text in ('submitted', 'triaging', 'needs_info', 'retesting')),
      'highest_tier', max(approved_tier) filter (where status::text in ('approved', 'claimed', 'retesting', 'resolved')),
      'accepted_ratio', case
        when count(*) filter (where status::text in ('approved', 'claimed', 'retesting', 'resolved', 'rejected')) = 0
        then null
        else round(count(*) filter (where status::text in ('approved', 'claimed', 'retesting', 'resolved'))::numeric
             / count(*) filter (where status::text in ('approved', 'claimed', 'retesting', 'resolved', 'rejected')), 3)
        end,
      -- Points, not money: 10 per valid report + 5 per tier level;
      -- a duplicate of a valid report still earns 2 (HackerOne-style),
      -- resolved/retesting keep their points (fix confirmed != lost).
      'reputation_points', coalesce(sum(
        case when status::text in ('approved', 'claimed', 'retesting', 'resolved')
             then 10 + 5 * coalesce(approved_tier, 0)
             when status::text = 'duplicate' then 2 else 0 end), 0)
    ) into extra
    from public.reports where researcher_id = me.id;

  elsif me.role = 'program' and me.role_status = 'approved' then
    select jsonb_build_object('projects', coalesce(jsonb_agg(p order by p ->> 'created_at' desc), '[]'::jsonb))
      into extra
    from (
      select jsonb_build_object(
        'id', pr.id, 'name', pr.name, 'slug', pr.slug, 'status', pr.status,
        'scope', pr.scope, 'tier_caps', pr.tier_caps,
        'vault_address', pr.vault_address,
        'program_wallet', pr.program_wallet,
        'triager_address', pr.triager_address,
        'auditor_address', pr.auditor_address,
        'auditor_disclosed', pr.auditor_address is not null,
        'created_at', pr.created_at,
        -- Fund amount stays encrypted on-chain; only the public fund
        -- events (count + last tx) are shown.
        'fund_events', (select count(*) from public.vault_events ve
                         where ve.project_id = pr.id and ve.action = 'fund'),
        'last_fund_tx', (select ve.tx_hash from public.vault_events ve
                          where ve.project_id = pr.id and ve.action = 'fund'
                          order by ve.created_at desc limit 1),
        'admins', coalesce((
          select jsonb_agg(jsonb_build_object(
                   'display_name', ap.display_name, 'email', ap.email)
                   order by ap.email)
          from public.project_admins pa
          join public.profiles ap on ap.id = pa.admin_id
          where pa.project_id = pr.id), '[]'::jsonb)
      ) as p
      from public.projects pr where pr.owner_id = me.id
    ) s;

  elsif me.role = 'admin' and me.role_status = 'approved' then
    select jsonb_build_object(
      'assigned_projects', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'name', pr.name, 'slug', pr.slug, 'status', pr.status)
                 order by pr.name)
        from public.project_admins pa
        join public.projects pr on pr.id = pa.project_id
        where pa.admin_id = me.id), '[]'::jsonb),
      'decisions', coalesce((
        select jsonb_agg(d order by d ->> 'created_at' desc)
        from (
          select jsonb_build_object(
            'report_title', r.title, 'project_name', pr.name,
            'decision', rd.decision, 'tier', rd.tier,
            'reason', rd.reason, 'created_at', rd.created_at) as d
          from public.report_decisions rd
          join public.reports r on r.id = rd.report_id
          left join public.projects pr on pr.id = r.project_id
          where rd.decided_by = me.id
          order by rd.created_at desc limit 50
        ) s), '[]'::jsonb),
      'disputes', coalesce((
        select jsonb_agg(x order by x ->> 'created_at' desc)
        from (
          select jsonb_build_object(
            'id', rd.id, 'report_title', r.title, 'project_name', pr.name,
            'researcher_pseudonym', rp.display_name,
            'reason', rd.reason, 'status', rd.status,
            'resolution_reason', rd.resolution_reason,
            'created_at', rd.created_at,
            'can_resolve', rd.status = 'open' and (
              select dec.decided_by from public.report_decisions dec
               where dec.report_id = rd.report_id
               order by dec.created_at desc limit 1) is distinct from me.id
          ) as x
          from public.report_disputes rd
          join public.reports r on r.id = rd.report_id
          join public.projects pr on pr.id = r.project_id
          join public.profiles rp on rp.id = rd.researcher_id
          where public.is_project_admin(r.project_id)
          order by rd.created_at desc limit 50
        ) s), '[]'::jsonb)
    ) into extra;
  end if;

  return jsonb_build_object(
    'id', me.id, 'email', me.email, 'display_name', me.display_name,
    'wallet_address', me.wallet_address, 'bio', me.bio,
    'role', me.role, 'requested_role', me.requested_role,
    'role_status', me.role_status, 'member_since', me.created_at
  ) || extra;
end $$;
revoke execute on function public.my_profile() from public, anon;
grant execute on function public.my_profile() to authenticated;

create or replace function public.hunter_leaderboard(p_limit int default 20)
returns table (
  pseudonym text,
  reputation_points bigint,
  reports_valid bigint,
  accepted_ratio numeric
)
language sql stable security definer set search_path = public as $$
  select
    nullif(btrim(p.display_name), '') as pseudonym,
    coalesce(sum(case when r.status::text in ('approved', 'claimed', 'retesting', 'resolved')
                      then 10 + 5 * coalesce(r.approved_tier, 0)
                      when r.status::text = 'duplicate' then 2 else 0 end), 0)
      as reputation_points,
    count(*) filter (where r.status::text in ('approved', 'claimed', 'retesting', 'resolved')) as reports_valid,
    case
      when count(*) filter (where r.status::text in ('approved', 'claimed', 'retesting', 'resolved', 'rejected')) = 0
      then null
      else round(count(*) filter (where r.status::text in ('approved', 'claimed', 'retesting', 'resolved'))::numeric
           / count(*) filter (where r.status::text in ('approved', 'claimed', 'retesting', 'resolved', 'rejected')), 3)
    end as accepted_ratio
  from public.profiles p
  join public.reports r on r.researcher_id = p.id
  where p.role = 'researcher'
  group by p.id, p.display_name
  having count(*) filter (where r.status::text in ('approved', 'claimed', 'retesting', 'resolved')) > 0
  order by reputation_points desc, reports_valid desc, pseudonym asc nulls last
  limit least(greatest(coalesce(p_limit, 20), 1), 100);
$$;
revoke execute on function public.hunter_leaderboard(int) from public;
grant execute on function public.hunter_leaderboard(int) to anon, authenticated;
