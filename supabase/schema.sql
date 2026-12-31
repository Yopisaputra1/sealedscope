-- SealedScope real app schema (Supabase / Postgres)
-- Roles: program = Program, admin = Admin, researcher = Researcher
-- Paste this whole file into Supabase Dashboard > SQL Editor > Run.
-- Security model: the ask amount is NEVER stored in plain text here.
-- Only a sealed reference/hash from the on-chain FHE flow may be stored.

create extension if not exists pgcrypto;

do $$ begin
  create type public.app_role as enum ('program', 'admin', 'researcher');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.report_status as enum
    ('submitted', 'triaging', 'approved', 'rejected', 'claimed');
exception when duplicate_object then null; end $$;

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  display_name text,
  role public.app_role not null default 'researcher',
  -- Role picked before sign-up. A request only: effective `role` stays
  -- 'researcher' until the owner approves Program/Admin (role_status).
  requested_role public.app_role not null default 'researcher',
  role_status text not null default 'approved'
    check (role_status in ('pending', 'approved')),
  role_requested_at timestamptz not null default now(),
  -- Who decided the last Program/Admin request (audit; see role_audit).
  role_decided_by uuid references public.profiles (id) on delete set null,
  role_decided_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  researcher_id uuid not null references public.profiles (id) on delete cascade,
  title text not null check (char_length(title) between 3 and 200),
  summary text not null default '' check (char_length(summary) <= 5000),
  -- Sealed on-chain reference only (ciphertext handle / tx hash). No plain ask.
  sealed_ask_ref text check (sealed_ask_ref is null or char_length(sealed_ask_ref) <= 512),
  status public.report_status not null default 'submitted',
  approved_tier smallint check (approved_tier is null or approved_tier between 0 and 4),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.reports (id) on delete cascade,
  sender_id uuid not null references public.profiles (id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 2000),
  created_at timestamptz not null default now()
);

create index if not exists reports_researcher_idx on public.reports (researcher_id, created_at desc);
create index if not exists messages_report_idx on public.messages (report_id, created_at);

-- New auth users pick a role before sign-up (signup metadata
-- requested_role, whitelist-validated here). Researcher is active at once.
-- Program/Admin are stored as a PENDING request only: effective role stays
-- 'researcher' until approved (Admin by an approved Program in the web UI,
-- Program by the owner in SQL; see SUPABASE-SETUP.md), so
-- nobody can self-promote to admin through signup metadata or the API.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  req public.app_role := 'researcher';
begin
  if new.raw_user_meta_data ->> 'requested_role' in ('program', 'admin', 'researcher') then
    req := (new.raw_user_meta_data ->> 'requested_role')::public.app_role;
  end if;
  insert into public.profiles (id, email, display_name, role, requested_role, role_status)
  values (new.id, new.email, split_part(new.email, '@', 1), 'researcher', req,
          case when req = 'researcher' then 'approved' else 'pending' end)
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Block role escalation through profile updates from the API.
create or replace function public.guard_profile_role()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  actor uuid := auth.uid();
  internal boolean := coalesce(current_setting('app.role_decision', true), '') = '1';
begin
  -- Project owner in SQL Editor / service role: unrestricted (still audited
  -- manually by the owner). API sessions run as authenticator/authenticated.
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  if internal then
    -- Only the exact Program-decides-Admin transitions, re-validated here
    -- so the flag alone can never widen scope: actor must be an approved
    -- Program, target must not be the actor, and the transition must be
    -- pending-Admin -> Admin (approve), pending-Admin -> Researcher
    -- (reject), or approved-Admin -> Researcher (revoke).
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
         (old.role = 'admin' and old.role_status = 'approved'
          and new.role = 'researcher' and new.requested_role = 'researcher'
          and new.role_status = 'approved')
       ) then
      raise exception 'invalid role decision transition';
    end if;
    return new;
  end if;
  -- Plain API users may only file/change their own role REQUEST.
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

drop trigger if exists guard_profile_role on public.profiles;
create trigger guard_profile_role
  before update on public.profiles
  for each row execute function public.guard_profile_role();

create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

drop trigger if exists reports_touch on public.reports;
create trigger reports_touch before update on public.reports
  for each row execute function public.touch_updated_at();

-- RLS helpers (security definer avoids recursive policy lookups).
create or replace function public.current_role()
returns public.app_role language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid()
$$;

create or replace function public.is_staff()
returns boolean language sql stable security definer set search_path = public as $$
  -- Staff = approved Program/Admin only. A pending request grants nothing.
  select coalesce(exists (
    select 1 from public.profiles
    where id = auth.uid() and role in ('program', 'admin')
      and role_status = 'approved'), false)
$$;

create or replace function public.can_access_report(rid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.reports r
    where r.id = rid
      and (r.researcher_id = auth.uid() or public.is_staff())
  )
$$;

alter table public.profiles enable row level security;
alter table public.reports enable row level security;
alter table public.messages enable row level security;

-- profiles: own row always; staff may see all (to know who they talk to).
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_staff());

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- reports: researcher sees/creates only own; program+admin see all.
drop policy if exists reports_select on public.reports;
create policy reports_select on public.reports for select to authenticated
  using (researcher_id = auth.uid() or public.is_staff());

drop policy if exists reports_insert on public.reports;
create policy reports_insert on public.reports for insert to authenticated
  with check (researcher_id = auth.uid() and public.current_role() = 'researcher');

-- Admin-only update status/tier (blind approve). The program reads and
-- chats but must NOT approve or set the tier; researchers cannot edit
-- status either. UI hiding is not security — this policy is.
drop policy if exists reports_update_staff on public.reports;
drop policy if exists reports_update_admin on public.reports;
create policy reports_update_admin on public.reports for update to authenticated
  using (public.current_role() = 'admin' and public.is_staff())
  with check (public.current_role() = 'admin' and public.is_staff());

-- messages: only people who can access the report; sender must be yourself.
-- No update/delete policies: chat history is append-only.
drop policy if exists messages_select on public.messages;
create policy messages_select on public.messages for select to authenticated
  using (public.can_access_report(report_id));

drop policy if exists messages_insert on public.messages;
create policy messages_insert on public.messages for insert to authenticated
  with check (sender_id = auth.uid() and public.can_access_report(report_id));

grant select, update on public.profiles to authenticated;
grant select, insert, update on public.reports to authenticated;
grant select, insert on public.messages to authenticated;

-- Program adds Admin: an APPROVED Program approves/rejects/revokes Admin
-- requests from the web UI. Scope is deliberately narrow: Program can only
-- decide requested_role='admin' pending requests (never Program requests,
-- never itself, never Researcher->Program). Program requests stay
-- owner-only in SQL. Every decision is written to role_audit.
-- Pending Admin requests expire after 14 days; an expired request must be
-- rejected (cleared) and re-requested. Revoking an Admin takes effect
-- immediately: is_staff()/current_role() read profiles on every query, so
-- an old session/JWT loses staff access at once even before it expires.
create or replace function public.is_approved_program()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'program'
      and role_status = 'approved'), false)
$$;

create table if not exists public.role_audit (
  id uuid primary key default gen_random_uuid(),
  target_id uuid not null references public.profiles (id) on delete cascade,
  requested_role public.app_role not null,
  decision text not null check (decision in ('approved', 'rejected', 'revoked')),
  decided_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists role_audit_target_idx
  on public.role_audit (target_id, created_at desc);
alter table public.role_audit enable row level security;
-- Audit is readable by approved Program only; nobody writes it directly
-- (the decision RPCs below insert as security definer).
drop policy if exists role_audit_select on public.role_audit;
create policy role_audit_select on public.role_audit for select to authenticated
  using (public.is_approved_program());
grant select on public.role_audit to authenticated;

-- Pending Admin requests for the Program UI (email + request time only).
create or replace function public.list_pending_admin_requests()
returns table (id uuid, email text, display_name text,
               role_requested_at timestamptz, expired boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_approved_program() then
    raise exception 'only an approved Program can list Admin requests';
  end if;
  return query
    select p.id, p.email, p.display_name, p.role_requested_at,
           p.role_requested_at < now() - interval '14 days'
    from public.profiles p
    where p.role = 'researcher' and p.requested_role = 'admin'
      and p.role_status = 'pending'
    order by p.role_requested_at asc;
end $$;

create or replace function public.list_admins()
returns table (id uuid, email text, display_name text,
               role_decided_by uuid, role_decided_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_approved_program() then
    raise exception 'only an approved Program can list Admins';
  end if;
  return query
    select p.id, p.email, p.display_name, p.role_decided_by, p.role_decided_at
    from public.profiles p
    where p.role = 'admin' and p.role_status = 'approved'
    order by p.email asc;
end $$;

-- Shared decision core. approve=true: pending Admin request -> Admin.
-- approve=false: request cleared back to plain Researcher.
create or replace function public.decide_admin_request(target uuid, approve boolean)
returns public.profiles
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := auth.uid();
  tgt public.profiles;
begin
  if actor is null or not public.is_approved_program() then
    raise exception 'only an approved Program can decide Admin requests';
  end if;
  if target = actor then
    raise exception 'Program cannot decide its own role request';
  end if;
  select * into tgt from public.profiles where id = target for update;
  if not found then raise exception 'profile not found'; end if;
  if tgt.role <> 'researcher' or tgt.requested_role <> 'admin'
     or tgt.role_status <> 'pending' then
    raise exception 'not a pending Admin request';
  end if;
  if approve and tgt.role_requested_at < now() - interval '14 days' then
    raise exception 'Admin request expired (14 days) — reject it and ask them to re-request';
  end if;
  perform set_config('app.role_decision', '1', true);
  update public.profiles set
    role = case when approve then 'admin'::public.app_role else 'researcher'::public.app_role end,
    requested_role = case when approve then 'admin'::public.app_role else 'researcher'::public.app_role end,
    role_status = 'approved',
    role_decided_by = actor,
    role_decided_at = now()
  where id = target
  returning * into tgt;
  insert into public.role_audit (target_id, requested_role, decision, decided_by)
  values (target, 'admin', case when approve then 'approved' else 'rejected' end, actor);
  return tgt;
end $$;

create or replace function public.approve_admin_request(target uuid)
returns public.profiles language sql security definer set search_path = public as $$
  select public.decide_admin_request(target, true)
$$;

create or replace function public.reject_admin_request(target uuid)
returns public.profiles language sql security definer set search_path = public as $$
  select public.decide_admin_request(target, false)
$$;

-- Revoke an approved Admin back to Researcher. Effective immediately for
-- every existing session because RLS reads profiles per query.
create or replace function public.revoke_admin(target uuid)
returns public.profiles
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := auth.uid();
  tgt public.profiles;
begin
  if actor is null or not public.is_approved_program() then
    raise exception 'only an approved Program can revoke an Admin';
  end if;
  if target = actor then
    raise exception 'Program cannot revoke itself';
  end if;
  select * into tgt from public.profiles where id = target for update;
  if not found then raise exception 'profile not found'; end if;
  if tgt.role <> 'admin' or tgt.role_status <> 'approved' then
    raise exception 'not an approved Admin';
  end if;
  perform set_config('app.role_decision', '1', true);
  update public.profiles set
    role = 'researcher', requested_role = 'researcher',
    role_status = 'approved', role_decided_by = actor, role_decided_at = now()
  where id = target
  returning * into tgt;
  insert into public.role_audit (target_id, requested_role, decision, decided_by)
  values (target, 'admin', 'revoked', actor);
  return tgt;
end $$;

revoke execute on function public.list_pending_admin_requests() from public, anon;
revoke execute on function public.list_admins() from public, anon;
revoke execute on function public.decide_admin_request(uuid, boolean) from public, anon, authenticated;
revoke execute on function public.approve_admin_request(uuid) from public, anon;
revoke execute on function public.reject_admin_request(uuid) from public, anon;
revoke execute on function public.revoke_admin(uuid) from public, anon;
grant execute on function public.list_pending_admin_requests() to authenticated;
grant execute on function public.list_admins() to authenticated;
grant execute on function public.approve_admin_request(uuid) to authenticated;
grant execute on function public.reject_admin_request(uuid) to authenticated;
grant execute on function public.revoke_admin(uuid) to authenticated;

-- Realtime chat: stream new messages (and report status changes) to clients.
-- RLS still applies to realtime delivery.
do $$ begin
  alter publication supabase_realtime add table public.messages;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.reports;
exception when duplicate_object then null; end $$;
