-- Audit fixes 2026-12-31 (run once in Supabase SQL Editor).
-- 1) Approved tier must not be readable in plaintext via the API.
--    It was selectable by researcher/program/admin through reports RLS,
--    contradicting the sealed-tier claim. Column privileges: authenticated
--    may select every report column EXCEPT approved_tier. my_profile()
--    (security definer) still aggregates reputation server-side.
revoke select on public.reports from authenticated;
grant select (id, researcher_id, title, summary, sealed_ask_ref, status,
              created_at, updated_at, project_id)
  on public.reports to authenticated;
-- 2) Researcher claim sync: only the report owner, only approved->claimed.
create or replace function public.mark_report_claimed(p_report_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.reports set status = 'claimed', updated_at = now()
   where id = p_report_id and researcher_id = auth.uid() and status = 'approved';
  if not found then
    raise exception 'only the report owner can mark an approved report claimed';
  end if;
end $$;
revoke all on function public.mark_report_claimed(uuid) from public, anon;
grant execute on function public.mark_report_claimed(uuid) to authenticated;

-- ============================================================
-- Audit fixes round 2 (2027-01-01, trio audit). Run AFTER all
-- prior migrations. Idempotent: safe to re-run.
-- ============================================================

-- 1) Reopen guard: approved/resolved -> triaging is a decision
-- reversal. Allowed ONLY when a dispute was overturned, or a
-- SECOND assigned Triager (different from the latest decider)
-- reopens with a written reason. Same-decider silent reopen and
-- direct approved->rejected are closed.
create or replace function public.guard_report_lifecycle()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  allowed boolean;
  target public.reports;
  last_decider uuid;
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
        ('claimed','retesting','triaging')
      when 'claimed' then new.status::text in ('retesting')
      when 'retesting' then new.status::text in
        ('resolved','approved','claimed')
      when 'resolved' then new.status::text in ('claimed','triaging')
      else false end;
    if not allowed then
      raise exception 'invalid lifecycle transition % -> %',
        old.status::text, new.status::text;
    end if;
    if old.status::text in ('approved','resolved')
       and new.status::text = 'triaging' then
      if char_length(btrim(coalesce(new.status_reason, ''))) < 3 then
        raise exception 'reopening an approved/resolved report needs a written reason';
      end if;
      select decided_by into last_decider from public.report_decisions
       where report_id = old.id order by created_at desc limit 1;
      if not exists (select 1 from public.report_disputes d
                      where d.report_id = old.id and d.status = 'overturned')
         and not (old.project_id is not null
                  and public.is_project_admin(old.project_id)
                  and last_decider is not null
                  and auth.uid() is distinct from last_decider) then
        raise exception 'reopen needs an overturned dispute or a second Triager different from the decider';
      end if;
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

  if new.status::text in ('submitted','triaging','needs_info','duplicate') then
    new.approved_tier := null;
  elsif new.status::text = 'rejected' then
    new.approved_tier := 0;
  end if;

  if new.status::text in ('needs_info','duplicate','rejected')
     and char_length(btrim(coalesce(new.status_reason, ''))) < 3 then
    raise exception 'a written reason is required for %', new.status::text;
  end if;
  if new.status::text = 'retesting'
     and char_length(btrim(coalesce(new.fix_note, ''))) < 3 then
    raise exception 'a fix note is required to request a retest';
  end if;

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

-- triage_report: same reopen rule at the RPC layer (clear error
-- before the trigger), CAS + assignment rules unchanged.
drop function if exists public.triage_report(uuid, text, text, uuid, text);
create or replace function public.triage_report(
  p_report_id uuid, p_status text, p_reason text default '',
  p_duplicate_of uuid default null, p_category text default null,
  p_expected_status text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  r public.reports;
  last_decider uuid;
begin
  if p_status not in ('submitted','triaging','needs_info','duplicate','rejected') then
    raise exception 'triage status must be submitted/triaging/needs_info/duplicate/rejected (approve/claim are on-chain)';
  end if;
  select * into r from public.reports where id = p_report_id for update;
  if not found then raise exception 'report not found'; end if;
  if r.project_id is null or not public.is_project_admin(r.project_id) then
    raise exception 'only a Triager assigned to this project can triage its reports';
  end if;
  if p_expected_status is not null
     and r.status::text is distinct from p_expected_status then
    raise exception 'stale report: expected %, now % — refresh and retry',
      p_expected_status, r.status::text;
  end if;
  if r.status::text in ('approved','claimed','retesting','resolved')
     and not (p_status = 'triaging'
              and r.status::text in ('approved','resolved')) then
    raise exception 'report is %; only approved/resolved can reopen to triaging', r.status::text;
  end if;
  if r.status::text in ('approved','resolved') and p_status = 'triaging' then
    if char_length(btrim(coalesce(p_reason, ''))) < 3 then
      raise exception 'reopening an approved/resolved report needs a written reason';
    end if;
    select decided_by into last_decider from public.report_decisions
     where report_id = p_report_id order by created_at desc limit 1;
    if not exists (select 1 from public.report_disputes d
                    where d.report_id = p_report_id and d.status = 'overturned')
       and not (last_decider is not null
                and auth.uid() is distinct from last_decider) then
      raise exception 'reopen needs an overturned dispute or a second Triager different from the decider';
    end if;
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

-- 2) Retest pass is a staff verdict (Owner or assigned Triager).
-- The Hunter may only FAIL a retest (with evidence): the party
-- who profits from "resolved" cannot self-certify the fix.
create or replace function public.confirm_retest(
  p_report_id uuid, p_passed boolean, p_reason text default '')
returns void language plpgsql security definer set search_path = public as $$
declare
  r public.reports;
  is_staff_here boolean;
begin
  select * into r from public.reports where id = p_report_id for update;
  if not found then raise exception 'report not found'; end if;
  is_staff_here := r.project_id is not null
    and (public.owns_project(r.project_id)
         or public.is_project_admin(r.project_id));
  if p_passed and not is_staff_here then
    raise exception 'only the Project Owner or an assigned Triager can pass a retest';
  end if;
  if not p_passed
     and not (r.researcher_id = auth.uid() or is_staff_here) then
    raise exception 'only the Hunter or project staff can fail a retest';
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

-- 3) Project terms lock once the first report exists: Hunters
-- submitted under these scope/safe-harbor/disclosure/SLA terms;
-- the Owner cannot move the goalposts afterwards.
alter table public.projects
  add column if not exists out_of_scope text not null default '',
  add column if not exists safe_harbor text not null default '',
  add column if not exists disclosure_policy text not null default '',
  add column if not exists sla_days int not null default 7
    check (sla_days between 1 and 90);
create or replace function public.guard_project_terms()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  if (new.scope is distinct from old.scope
      or new.out_of_scope is distinct from old.out_of_scope
      or new.safe_harbor is distinct from old.safe_harbor
      or new.disclosure_policy is distinct from old.disclosure_policy
      or new.sla_days is distinct from old.sla_days)
     and exists (select 1 from public.reports r where r.project_id = old.id) then
    raise exception 'project scope/terms are locked after the first report';
  end if;
  return new;
end $$;
drop trigger if exists guard_project_terms on public.projects;
create trigger guard_project_terms before update on public.projects
  for each row execute function public.guard_project_terms();

-- 4) Attachment metadata must point inside its own report folder,
-- and the 10-file cap is serialized per report (parallel inserts
-- could previously all pass the count check).
create or replace function public.guard_attachment_count()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.storage_path not like new.report_id::text || '/%'
     or new.storage_path like '%..%' then
    raise exception 'storage_path must start with the report id folder';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(new.report_id::text, 23));
  if (select count(*) from public.report_attachments
       where report_id = new.report_id) >= 10 then
    raise exception 'attachment limit reached for this report (10 files)';
  end if;
  return new;
end $$;
drop trigger if exists guard_attachment_count on public.report_attachments;
create trigger guard_attachment_count before insert on public.report_attachments
  for each row execute function public.guard_attachment_count();

-- 5) Project-chat EMAIL only to Owner + assigned Triagers.
-- Recent participants still get the in-app notification, but a
-- chatty public project must not email-bomb every past speaker.
create or replace function public.enqueue_chat_email()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  p public.profiles%rowtype;
  thread_key text := coalesce(new.report_id::text, new.project_id::text, 'none');
  proj_id uuid := new.project_id;
  n_hour int; n_day int;
begin
  if new.kind not in ('message','project_message','report_submitted',
                      'status_changed','dispute_filed','attachment_added') then
    return new;
  end if;
  if new.kind = 'project_message' then
    if new.project_id is null or not exists (
      select 1 from public.projects pr
       where pr.id = new.project_id and pr.owner_id = new.user_id
      union
      select 1 from public.project_admins pa
       where pa.project_id = new.project_id and pa.admin_id = new.user_id
    ) then
      return new;
    end if;
  end if;
  select * into p from public.profiles where id = new.user_id;
  if not found or p.email is null or btrim(p.email) = ''
     or p.email_chat_notifications is not true then
    return new;
  end if;
  if proj_id is null and new.report_id is not null then
    select project_id into proj_id from public.reports where id = new.report_id;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 17));
  select count(*) into n_hour from public.email_outbox
   where user_id = new.user_id and created_at > now() - interval '1 hour';
  if n_hour >= 6 then return new; end if;
  select count(*) into n_day from public.email_outbox
   where user_id = new.user_id and created_at > now() - interval '1 day';
  if n_day >= 20 then return new; end if;
  if exists (
    select 1 from public.email_outbox
     where user_id = new.user_id and kind = new.kind
       and coalesce(report_id::text, project_id::text, 'none') = thread_key
       and created_at > now() - interval '15 minutes') then
    return new;
  end if;
  insert into public.email_outbox
    (user_id, kind, project_id, report_id, dedupe_key)
  values (new.user_id, new.kind, proj_id, new.report_id, new.id::text)
  on conflict (dedupe_key) do nothing;
  return new;
end $$;
revoke all on function public.enqueue_chat_email() from public, anon, authenticated;
drop trigger if exists enqueue_chat_email on public.notifications;
create trigger enqueue_chat_email after insert on public.notifications
  for each row execute function public.enqueue_chat_email();

-- 6) Leaderboard points are FLAT: 10 per valid report, 2 per
-- duplicate of a valid original (max 3 per original). Tier no
-- longer multiplies points, so inflating a tier cannot farm rank
-- (and the sealed tier leaks nothing through score deltas).
create or replace function public.hunter_leaderboard(p_limit int default 20)
returns table (
  pseudonym text,
  reputation_points bigint,
  reports_valid bigint,
  accepted_ratio numeric
) language sql stable security definer set search_path = public as $$
  with dup_ranked as (
    select r.*,
      row_number() over (partition by r.duplicate_of order by r.created_at) as dup_rank,
      exists (select 1 from public.reports o
               where o.id = r.duplicate_of
                 and o.status::text in ('approved','claimed','retesting','resolved')) as original_valid
    from public.reports r where r.status::text = 'duplicate'
  ), scored as (
    select r.researcher_id,
      case when r.status::text in ('approved','claimed','retesting','resolved')
           then 10 else 0 end as pts,
      (r.status::text in ('approved','claimed','retesting','resolved')) as is_valid,
      (r.status::text = 'rejected') as is_rejected
    from public.reports r where r.status::text <> 'duplicate'
    union all
    select researcher_id,
      case when original_valid and dup_rank <= 3 then 2 else 0 end,
      false, false
    from dup_ranked
  )
  select nullif(btrim(p.display_name), ''),
    coalesce(sum(s.pts),0)::bigint,
    count(*) filter (where s.is_valid)::bigint,
    case when count(*) filter (where s.is_valid or s.is_rejected) = 0 then null
         else round(count(*) filter (where s.is_valid)::numeric
              / count(*) filter (where s.is_valid or s.is_rejected), 3) end
  from public.profiles p join scored s on s.researcher_id = p.id
  where p.role = 'researcher'
  group by p.id, p.display_name
  having count(*) filter (where s.is_valid) > 0
  order by 2 desc, 3 desc, 1 asc nulls last
  limit least(greatest(coalesce(p_limit, 20), 1), 100);
$$;
revoke execute on function public.hunter_leaderboard(int) from public;
grant execute on function public.hunter_leaderboard(int) to anon, authenticated;

-- 7) Profiles: column-level UPDATE grant. Authenticated users may
-- edit only their public profile fields + file a role request;
-- role/role_status/email/audit columns are not writable at all
-- (defense in depth behind the guard triggers). Role decisions
-- run through security-definer RPCs as the function owner.
alter table public.profiles
  add column if not exists wallet_address text
    check (wallet_address is null or wallet_address ~ '^0x[0-9a-fA-F]{40}$'),
  add column if not exists bio text
    check (bio is null or char_length(bio) <= 280),
  add column if not exists email_chat_notifications boolean not null default true;
revoke update on public.profiles from authenticated;
grant update (display_name, wallet_address, bio,
              email_chat_notifications, requested_role)
  on public.profiles to authenticated;

-- 8) Reports SELECT grant repair. The 2026-12-31 block at the top of
-- this file revokes table SELECT and re-grants only the 9 columns that
-- existed then; re-running this file after the platform-gaps,
-- triage-lifecycle and duplicate-intel migrations therefore strips
-- their column grants (asset/category/impact/steps, lifecycle and
-- root-cause columns) and the API returns 403 for them. Re-grant the
-- full union here so a whole-file re-run ends in the correct state.
-- approved_tier deliberately stays ungranted (sealed).
grant select (id, researcher_id, title, summary, sealed_ask_ref, status,
              created_at, updated_at, project_id,
              asset, category, impact, steps,
              duplicate_of, assigned_to, decision_category, status_reason,
              fix_note, retest_count, first_triaged_at, decided_at,
              retest_requested_at, resolved_at, status_changed_at,
              root_cause, cwe_id, normalized_asset, report_fingerprint)
  on public.reports to authenticated;
