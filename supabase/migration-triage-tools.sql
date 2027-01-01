-- SealedScope triage tools: internal Triager notes, assignable-
-- Triager list for bulk assign, and Project Owner approval UI.
-- Run once in the Supabase SQL Editor (after migration-triage-
-- lifecycle.sql and migration-pause-private.sql). Safe to re-run.
--
-- Security model:
-- * Internal notes are a Triager-only lane. RLS (not UI hiding)
--   limits read/write to approved Triagers ASSIGNED to the
--   report's project. Hunter, Project Owner, Auditor (no account)
--   and anon get nothing. Edit/delete: own notes only, and only
--   while still assigned to that project.
-- * Bulk triage itself needs no new write path: the UI calls the
--   existing assign_report / triage_report RPCs per report (CAS +
--   written reason each), so partial failure is per item and
--   approve/reject/claim stay on-chain per report. The only new
--   read is list_assignable_triagers() for the target picker.
-- * Project Owner requests: an APPROVED Project Owner may approve
--   or reject a pending requested_role='program' request from the
--   web UI — never their own, never any other transition. The
--   profile guard trigger re-validates the exact transition, and
--   every decision lands in role_audit.

-- ---------- internal notes ----------
create or replace function public.is_report_triager(rid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(exists (
    select 1
    from public.reports r
    join public.project_admins pa
      on pa.project_id = r.project_id and pa.admin_id = auth.uid()
    where r.id = rid
  ) and public.is_approved_admin(), false)
$$;
revoke execute on function public.is_report_triager(uuid) from public, anon;
grant execute on function public.is_report_triager(uuid) to authenticated;

create table if not exists public.report_internal_notes (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.reports (id) on delete cascade,
  author_id uuid not null references public.profiles (id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists report_internal_notes_report_idx
  on public.report_internal_notes (report_id, created_at asc);

-- Author/report are immutable; only the body may change.
create or replace function public.guard_internal_note()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.report_id is distinct from old.report_id
     or new.author_id is distinct from old.author_id then
    raise exception 'internal note author/report cannot change';
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists guard_internal_note on public.report_internal_notes;
create trigger guard_internal_note before update on public.report_internal_notes
  for each row execute function public.guard_internal_note();

alter table public.report_internal_notes enable row level security;
drop policy if exists report_internal_notes_select on public.report_internal_notes;
create policy report_internal_notes_select on public.report_internal_notes
  for select to authenticated
  using (public.is_report_triager(report_id));
drop policy if exists report_internal_notes_insert on public.report_internal_notes;
create policy report_internal_notes_insert on public.report_internal_notes
  for insert to authenticated
  with check (author_id = auth.uid() and public.is_report_triager(report_id));
drop policy if exists report_internal_notes_update on public.report_internal_notes;
create policy report_internal_notes_update on public.report_internal_notes
  for update to authenticated
  using (author_id = auth.uid() and public.is_report_triager(report_id))
  with check (author_id = auth.uid() and public.is_report_triager(report_id));
drop policy if exists report_internal_notes_delete on public.report_internal_notes;
create policy report_internal_notes_delete on public.report_internal_notes
  for delete to authenticated
  using (author_id = auth.uid() and public.is_report_triager(report_id));
revoke all on public.report_internal_notes from public, anon;
grant select, insert, update, delete on public.report_internal_notes to authenticated;

-- ---------- bulk-assign target picker ----------
-- Triagers who share at least one assigned project with the caller
-- (plus the caller). Email/display name only; the per-report
-- assign_report RPC + lifecycle trigger still reject a target who
-- is not assigned to that report's project, item by item.
create or replace function public.list_assignable_triagers()
returns table (id uuid, email text, display_name text, project_ids uuid[])
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_approved_admin() then
    raise exception 'only an approved Triager can list assignable Triagers';
  end if;
  return query
    select p.id, p.email, p.display_name,
           array_agg(distinct pa.project_id)
    from public.project_admins mine
    join public.project_admins pa on pa.project_id = mine.project_id
    join public.profiles p on p.id = pa.admin_id
    where mine.admin_id = auth.uid()
      and p.role = 'admin' and p.role_status = 'approved'
    group by p.id, p.email, p.display_name
    order by p.email asc nulls last;
end $$;
revoke execute on function public.list_assignable_triagers() from public, anon;
grant execute on function public.list_assignable_triagers() to authenticated;

-- ---------- Project Owner approval ----------
-- Extend the profile guard: the internal role-decision flag now
-- also covers pending-Program -> Program (approve) and pending-
-- Program -> Researcher (reject), actor an approved Program who
-- is not the target. Everything else stays exactly as before.
create or replace function public.guard_profile_role()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  actor uuid := auth.uid();
  internal boolean := coalesce(current_setting('app.role_decision', true), '') = '1';
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  if internal then
    if actor is null or new.id = actor
       or not exists (select 1 from public.profiles
                      where id = actor and role = 'program'
                        and role_status = 'approved')
       or new.role_decided_by is distinct from actor
       or not (
         (old.role = 'researcher' and old.requested_role = 'admin'
          and old.role_status = 'pending'
          and ((new.role = 'admin' and new.requested_role = 'admin')
               or (new.role = 'researcher' and new.requested_role = 'researcher'))
          and new.role_status = 'approved')
         or
         (old.role = 'researcher' and old.requested_role = 'program'
          and old.role_status = 'pending'
          and ((new.role = 'program' and new.requested_role = 'program')
               or (new.role = 'researcher' and new.requested_role = 'researcher'))
          and new.role_status = 'approved')
         or
         (old.role = 'admin' and old.role_status = 'approved'
          and new.role = 'researcher' and new.requested_role = 'researcher'
          and new.role_status = 'approved')
       ) then
      raise exception 'invalid role decision transition';
    end if;
    return new;
  end if;
  if new.role is distinct from old.role then
    raise exception 'role can only be changed by the project owner or an approved Program (Admin requests only)';
  end if;
  if new.role_decided_by is distinct from old.role_decided_by
     or new.role_decided_at is distinct from old.role_decided_at then
    raise exception 'role decision audit fields are read-only';
  end if;
  if new.requested_role is distinct from old.requested_role
     or new.role_status is distinct from old.role_status then
    new.role_status := case when new.requested_role = old.role
                            then 'approved' else 'pending' end;
    if new.requested_role is distinct from old.requested_role then
      new.role_requested_at := now();
    end if;
  end if;
  return new;
end $$;

create or replace function public.list_pending_program_requests()
returns table (id uuid, email text, display_name text,
               role_requested_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_approved_program() then
    raise exception 'only an approved Project Owner can list Project Owner requests';
  end if;
  return query
    select p.id, p.email, p.display_name, p.role_requested_at
    from public.profiles p
    where p.role = 'researcher' and p.requested_role = 'program'
      and p.role_status = 'pending'
      and p.id <> auth.uid()
    order by p.role_requested_at asc;
end $$;

create or replace function public.decide_program_request(target uuid, approve boolean)
returns public.profiles
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := auth.uid();
  tgt public.profiles;
begin
  if actor is null or not public.is_approved_program() then
    raise exception 'only an approved Project Owner can decide Project Owner requests';
  end if;
  if target = actor then
    raise exception 'Project Owner cannot decide its own role request';
  end if;
  select * into tgt from public.profiles where id = target for update;
  if not found then raise exception 'profile not found'; end if;
  if tgt.role <> 'researcher' or tgt.requested_role <> 'program'
     or tgt.role_status <> 'pending' then
    raise exception 'not a pending Project Owner request';
  end if;
  perform set_config('app.role_decision', '1', true);
  update public.profiles set
    role = case when approve then 'program'::public.app_role else 'researcher'::public.app_role end,
    requested_role = case when approve then 'program'::public.app_role else 'researcher'::public.app_role end,
    role_status = 'approved',
    role_decided_by = actor,
    role_decided_at = now()
  where id = target
  returning * into tgt;
  insert into public.role_audit (target_id, requested_role, decision, decided_by)
  values (target, 'program', case when approve then 'approved' else 'rejected' end, actor);
  return tgt;
end $$;

create or replace function public.approve_program_request(target uuid)
returns public.profiles language sql security definer set search_path = public as $$
  select public.decide_program_request(target, true)
$$;

create or replace function public.reject_program_request(target uuid)
returns public.profiles language sql security definer set search_path = public as $$
  select public.decide_program_request(target, false)
$$;

revoke execute on function public.list_pending_program_requests() from public, anon;
revoke execute on function public.decide_program_request(uuid, boolean) from public, anon, authenticated;
revoke execute on function public.approve_program_request(uuid) from public, anon;
revoke execute on function public.reject_program_request(uuid) from public, anon;
grant execute on function public.list_pending_program_requests() to authenticated;
grant execute on function public.approve_program_request(uuid) to authenticated;
grant execute on function public.reject_program_request(uuid) to authenticated;
