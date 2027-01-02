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
    ('submitted', 'triaging', 'needs_info', 'approved', 'rejected',
     'duplicate', 'retesting', 'resolved', 'claimed');
exception when duplicate_object then null; end $$;

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  -- Null for wallet (Web3) accounts, which have no email address.
  email text,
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
alter table public.profiles alter column email drop not null;

-- Email / Google / wallet (Web3) sign-up: wallet accounts have no
-- email; display_name comes from provider handles or the email
-- prefix, never a Google full name (leaderboard pseudonym privacy).
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  req public.app_role := 'researcher';
  disp text;
begin
  if new.raw_user_meta_data ->> 'requested_role' in ('program', 'admin', 'researcher') then
    req := (new.raw_user_meta_data ->> 'requested_role')::public.app_role;
  end if;
  disp := coalesce(
    nullif(new.raw_user_meta_data ->> 'user_name', ''),
    nullif(new.raw_user_meta_data ->> 'preferred_username', ''),
    nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
    'Hunter');
  insert into public.profiles (id, email, display_name, role, requested_role, role_status)
  values (new.id, nullif(new.email, ''), left(disp, 60), 'researcher', req,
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
-- Edge Function (service_role) profile lookup for activity email routing.
grant select on public.profiles to service_role;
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

-- Multi-project (same as migration-multi-project.sql)
-- Multi-project: many Programs/projects (Project A, Project B, ...).
-- Public directory exposes ONLY name/description/scope/tier caps/status
-- of ACTIVE projects. Reports, chat and the sealed ask stay private and
-- are bound to one project; cross-project access is denied by RLS.
-- NOTE: creating a project row does NOT deploy a vault. vault_address is
-- recorded manually after a real deploy; there is no auto-deploy.

do $$ begin
  create type public.project_status as enum ('draft', 'active', 'paused', 'closed');
exception when duplicate_object then null; end $$;

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name text not null check (char_length(name) between 3 and 120),
  description text not null default '' check (char_length(description) <= 2000),
  scope text not null default '' check (char_length(scope) <= 5000),
  -- Public tier caps [reject, low, medium, high, critical].
  tier_caps bigint[] not null default array[0,100,500,2000,10000]::bigint[]
    check (cardinality(tier_caps) = 5
       and tier_caps[1] >= 0 and tier_caps[2] >= tier_caps[1]
       and tier_caps[3] >= tier_caps[2] and tier_caps[4] >= tier_caps[3]
       and tier_caps[5] >= tier_caps[4]),
  status public.project_status not null default 'draft',
  -- Manually recorded after a real vault deploy; never auto-deployed.
  vault_address text check (vault_address is null
    or vault_address ~ '^0x[0-9a-fA-F]{40}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists projects_owner_idx on public.projects (owner_id, created_at desc);
create index if not exists projects_status_idx on public.projects (status, created_at desc);

create table if not exists public.project_admins (
  project_id uuid not null references public.projects (id) on delete cascade,
  admin_id uuid not null references public.profiles (id) on delete cascade,
  assigned_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (project_id, admin_id)
);
create index if not exists project_admins_admin_idx on public.project_admins (admin_id);

-- Reports are bound to exactly one project. Legacy rows may keep
-- project_id null; only their researcher can still read those.
alter table public.reports
  add column if not exists project_id uuid references public.projects (id) on delete restrict;
create index if not exists reports_project_idx on public.reports (project_id, created_at desc);

drop trigger if exists projects_touch on public.projects;
create trigger projects_touch before update on public.projects
  for each row execute function public.touch_updated_at();

-- Owner is immutable through the API; only owner/SQL may change it.
create or replace function public.guard_project_owner()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  if new.owner_id is distinct from old.owner_id then
    raise exception 'project owner cannot be changed through the API';
  end if;
  return new;
end $$;
drop trigger if exists guard_project_owner on public.projects;
create trigger guard_project_owner before update on public.projects
  for each row execute function public.guard_project_owner();

-- Admins may only change status/tier of a report, never its project,
-- researcher, title or summary (blind triage, no rewriting evidence).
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
     or new.sealed_ask_ref is distinct from old.sealed_ask_ref then
    raise exception 'only status and approved_tier may be updated';
  end if;
  return new;
end $$;
drop trigger if exists guard_report_update on public.reports;
create trigger guard_report_update before update on public.reports
  for each row execute function public.guard_report_update();

create or replace function public.is_approved_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin' and role_status = 'approved'), false)
$$;

create or replace function public.is_approved_admin_id(aid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(exists (
    select 1 from public.profiles
    where id = aid and role = 'admin' and role_status = 'approved'), false)
$$;

create or replace function public.owns_project(pid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(exists (
    select 1 from public.projects
    where id = pid and owner_id = auth.uid())
    and public.is_approved_program(), false)
$$;

create or replace function public.is_project_admin(pid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(exists (
    select 1 from public.project_admins
    where project_id = pid and admin_id = auth.uid())
    and public.is_approved_admin(), false)
$$;

-- Cross-project guard: a report is visible only to its researcher, the
-- Program that owns its project, and Admins assigned to that project.
create or replace function public.can_access_report(rid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.reports r
    where r.id = rid
      and (r.researcher_id = auth.uid()
           or (r.project_id is not null and public.owns_project(r.project_id))
           or (r.project_id is not null and public.is_project_admin(r.project_id)))
  )
$$;

alter table public.projects enable row level security;
alter table public.project_admins enable row level security;

-- Directory: anon/authenticated see ACTIVE projects only (public fields).
-- Owner sees own projects in any status; assigned Admin sees theirs.
drop policy if exists projects_select on public.projects;
create policy projects_select on public.projects for select to anon, authenticated
  using (status = 'active'
         or owner_id = auth.uid()
         or public.is_project_admin(id));

drop policy if exists projects_insert on public.projects;
create policy projects_insert on public.projects for insert to authenticated
  with check (owner_id = auth.uid() and public.is_approved_program());

drop policy if exists projects_update on public.projects;
create policy projects_update on public.projects for update to authenticated
  using (owner_id = auth.uid() and public.is_approved_program())
  with check (owner_id = auth.uid() and public.is_approved_program());

-- Assignments: project owner manages; assigned Admin can see own rows.
drop policy if exists project_admins_select on public.project_admins;
create policy project_admins_select on public.project_admins for select to authenticated
  using (admin_id = auth.uid() or public.owns_project(project_id));

drop policy if exists project_admins_insert on public.project_admins;
create policy project_admins_insert on public.project_admins for insert to authenticated
  with check (assigned_by = auth.uid() and public.owns_project(project_id)
    and public.is_approved_admin_id(admin_id));

drop policy if exists project_admins_delete on public.project_admins;
create policy project_admins_delete on public.project_admins for delete to authenticated
  using (public.owns_project(project_id));

-- Reports: bound to an ACTIVE project at insert; read/update per project.
drop policy if exists reports_select on public.reports;
create policy reports_select on public.reports for select to authenticated
  using (researcher_id = auth.uid() or public.can_access_report(id));

drop policy if exists reports_insert on public.reports;
create policy reports_insert on public.reports for insert to authenticated
  with check (researcher_id = auth.uid()
    and public.current_role() = 'researcher'
    and project_id is not null
    and exists (select 1 from public.projects p
                where p.id = project_id and p.status = 'active'));

drop policy if exists reports_update_staff on public.reports;
drop policy if exists reports_update_admin on public.reports;
create policy reports_update_admin on public.reports for update to authenticated
  using (project_id is not null and public.is_project_admin(project_id))
  with check (project_id is not null and public.is_project_admin(project_id));

-- Profiles: own row only via API (Admin lists go through the RPCs).
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid());

grant select on public.projects to anon, authenticated;
grant insert, update on public.projects to authenticated;
grant select, insert, delete on public.project_admins to authenticated;
-- No anon grant on reports/messages/profiles: directory is public,
-- report/chat/ask are not. RLS above is the guard, UI hiding is not.

-- Auto-vault (same as migration-auto-vault.sql)
-- Auto-vault (BSC testnet): an approved Program deploys the locked
-- SealedScopeVault template from their OWN wallet in the web app; the app
-- then records vault_address + deploy tx on their project row. No server
-- key ever signs. Only the project owner (approved Program) can write
-- these fields (existing projects_update RLS), and once a vault is set it
-- cannot be swapped through the API — changing caps/vault means a new
-- project version, announced first. Every deploy/fund/approve/claim the
-- UI performs is audit-logged in vault_events.
-- Run once in the Supabase SQL Editor. Safe to re-run.

alter table public.projects
  add column if not exists program_wallet text
    check (program_wallet is null or program_wallet ~ '^0x[0-9a-fA-F]{40}$'),
  add column if not exists triager_address text
    check (triager_address is null or triager_address ~ '^0x[0-9a-fA-F]{40}$'),
  add column if not exists auditor_address text
    check (auditor_address is null or auditor_address ~ '^0x[0-9a-fA-F]{40}$'),
  add column if not exists vault_deploy_tx text
    check (vault_deploy_tx is null or vault_deploy_tx ~ '^0x[0-9a-fA-F]{64}$');

create or replace function public.guard_project_vault()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  -- Owner binding: only the approved Program who owns the project.
  if not public.owns_project(old.id) then
    raise exception 'only the approved Program who owns this project may change it';
  end if;
  -- Locked template binding: a set vault cannot be swapped via the API.
  if old.vault_address is not null
     and new.vault_address is distinct from old.vault_address then
    raise exception 'vault_address is locked once set; create a new project version';
  end if;
  if old.program_wallet is not null
     and new.program_wallet is distinct from old.program_wallet then
    raise exception 'program_wallet is locked once set';
  end if;
  return new;
end $$;
drop trigger if exists guard_project_vault on public.projects;
create trigger guard_project_vault before update on public.projects
  for each row execute function public.guard_project_vault();

-- Audit log: who did which on-chain step for which project (tx hashes are
-- public testnet data; amounts/asks are never stored here).
create table if not exists public.vault_events (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  actor_id uuid not null references public.profiles (id) on delete cascade,
  action text not null check (action in
    ('deploy', 'fund', 'submit', 'approve', 'reject', 'claim')),
  tx_hash text check (tx_hash is null or tx_hash ~ '^0x[0-9a-fA-F]{64}$'),
  wallet text check (wallet is null or wallet ~ '^0x[0-9a-fA-F]{40}$'),
  created_at timestamptz not null default now()
);
create index if not exists vault_events_project_idx
  on public.vault_events (project_id, created_at desc);
alter table public.vault_events enable row level security;

-- Read: project owner + assigned Admins only. No anon, no other Program.
drop policy if exists vault_events_select on public.vault_events;
create policy vault_events_select on public.vault_events for select to authenticated
  using (public.owns_project(project_id) or public.is_project_admin(project_id));

-- Write: the actor themself, and only for a project they own, are assigned
-- to, or (researcher submit/claim) an active project. Cross-user forgery
-- (actor_id <> auth.uid()) is denied.
drop policy if exists vault_events_insert on public.vault_events;
create policy vault_events_insert on public.vault_events for insert to authenticated
  with check (actor_id = auth.uid()
    and (public.owns_project(project_id)
         or public.is_project_admin(project_id)
         or exists (select 1 from public.projects p
                    where p.id = project_id and p.status = 'active')));

grant select, insert on public.vault_events to authenticated;
-- No update/delete grant: the audit log is append-only through the API.

-- Role profiles (same as migration-role-profiles.sql)
--
-- Researcher: pseudonym, self-declared wallet, reputation from valid
--   reports / highest tier / accepted ratio. Reputation is points, never
--   money: ask and claim amounts are not stored anywhere in this schema
--   and are never returned by these functions, publicly or otherwise.
-- Program: own projects with scope, tier caps, vault, fund events,
--   assigned Admins and auditor disclosure.
-- Admin: own decision history (report_decisions, append-only) and
--   disputes (one appeal per report; a second reviewer resolves).
-- Auditor: public, receipt-only grant profile by wallet. FHE ACL grants
--   are permanent; the auditor is disclosed before anyone submits, so
--   submitting is consent to that auditor decrypting the receipt only.
--
-- Privacy rule: profiles stay own-row-only through the API. Cross-role
-- views go through the narrow security-definer RPCs below, which return
-- aggregates and public project fields only — never report summaries,
-- chat, sealed refs, ask or claim amounts.

-- Pseudonym is display_name. Wallet is self-declared (not signature-
-- verified yet), so it is deliberately NOT unique: nobody can squat or
-- block another person's wallet by claiming it first.
alter table public.profiles
  add column if not exists wallet_address text
    check (wallet_address is null or wallet_address ~ '^0x[0-9a-fA-F]{40}$'),
  add column if not exists bio text
    check (bio is null or char_length(bio) <= 280);

-- Profile field guard: email is immutable through the API, pseudonym is
-- length-bounded. Role fields keep their own guard (guard_profile_role).
create or replace function public.guard_profile_fields()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  if new.email is distinct from old.email then
    raise exception 'email cannot be changed through the API';
  end if;
  if new.display_name is not null
     and char_length(btrim(new.display_name)) not between 1 and 60 then
    raise exception 'pseudonym must be 1-60 characters';
  end if;
  return new;
end $$;
drop trigger if exists guard_profile_fields on public.profiles;
create trigger guard_profile_fields before update on public.profiles
  for each row execute function public.guard_profile_fields();

-- Admin decision history: append-only. Written by the assigned Admin
-- when they apply a status/tier (web or on-chain). Readable by that
-- Admin and the project-owning Program only — not by the researcher
-- (tier stays sealed from them; the written reason reaches them in the
-- report chat) and never by anon or other projects.
create table if not exists public.report_decisions (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.reports (id) on delete cascade,
  decided_by uuid not null references public.profiles (id) on delete cascade,
  decision text not null check (decision in ('approved', 'rejected', 'triaging')),
  tier smallint check (tier is null or tier between 0 and 4),
  reason text not null default '' check (char_length(reason) <= 1000),
  created_at timestamptz not null default now()
);
create index if not exists report_decisions_report_idx
  on public.report_decisions (report_id, created_at desc);
create index if not exists report_decisions_admin_idx
  on public.report_decisions (decided_by, created_at desc);
alter table public.report_decisions enable row level security;

drop policy if exists report_decisions_select on public.report_decisions;
create policy report_decisions_select on public.report_decisions
  for select to authenticated
  using (decided_by = auth.uid()
         or exists (select 1 from public.reports r
                    where r.id = report_id
                      and (r.researcher_id = auth.uid()
                           or (r.project_id is not null
                               and (public.owns_project(r.project_id)
                                    or public.is_project_admin(r.project_id))))));

drop policy if exists report_decisions_insert on public.report_decisions;
create policy report_decisions_insert on public.report_decisions
  for insert to authenticated
  with check (decided_by = auth.uid()
    and exists (select 1 from public.reports r
                where r.id = report_id and r.project_id is not null
                  and public.is_project_admin(r.project_id)));

grant select, insert on public.report_decisions to authenticated;
-- No update/delete grant: decision history is append-only through the API.

-- Disputes: the researcher may appeal once per report, with new
-- evidence, after an approve/reject decision. A second reviewer (an
-- assigned Admin who did not make the original decision) resolves it.
-- Overturned means that reviewer then re-decides via the normal
-- status/tier tools, which logs a fresh decision row.
create table if not exists public.report_disputes (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null unique references public.reports (id) on delete cascade,
  researcher_id uuid not null references public.profiles (id) on delete cascade,
  reason text not null check (char_length(btrim(reason)) between 10 and 2000),
  status text not null default 'open'
    check (status in ('open', 'upheld', 'overturned')),
  resolved_by uuid references public.profiles (id) on delete set null,
  resolution_reason text check (resolution_reason is null
    or char_length(resolution_reason) <= 1000),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists report_disputes_status_idx
  on public.report_disputes (status, created_at desc);
alter table public.report_disputes enable row level security;

-- Visible to exactly the people who can access the report: its
-- researcher, the owning Program, assigned Admins. Nobody else.
drop policy if exists report_disputes_select on public.report_disputes;
create policy report_disputes_select on public.report_disputes
  for select to authenticated
  using (public.can_access_report(report_id));

-- Only the report's own researcher, only after a decision, once
-- (unique report_id). Forging researcher_id is denied.
drop policy if exists report_disputes_insert on public.report_disputes;
create policy report_disputes_insert on public.report_disputes
  for insert to authenticated
  with check (researcher_id = auth.uid()
    and exists (select 1 from public.reports r
                where r.id = report_id and r.researcher_id = auth.uid()
                  and r.status in ('approved', 'rejected')));

grant select, insert on public.report_disputes to authenticated;
-- No direct update grant: resolution goes through resolve_dispute().

create or replace function public.resolve_dispute(
  p_dispute uuid, p_outcome text, p_reason text)
returns public.report_disputes
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := auth.uid();
  d public.report_disputes;
  pid uuid;
  original_decider uuid;
begin
  if actor is null or not public.is_approved_admin() then
    raise exception 'only an approved Admin can resolve disputes';
  end if;
  if p_outcome not in ('upheld', 'overturned') then
    raise exception 'outcome must be upheld or overturned';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'a written resolution reason is required';
  end if;
  select * into d from public.report_disputes where id = p_dispute for update;
  if not found then raise exception 'dispute not found'; end if;
  if d.status <> 'open' then raise exception 'dispute is already resolved'; end if;
  select project_id into pid from public.reports where id = d.report_id;
  if pid is null or not public.is_project_admin(pid) then
    raise exception 'only an Admin assigned to this project can resolve its disputes';
  end if;
  select decided_by into original_decider from public.report_decisions
   where report_id = d.report_id order by created_at desc limit 1;
  if original_decider is not null and original_decider = actor then
    raise exception 'the original decider cannot review their own decision — a second reviewer must resolve';
  end if;
  update public.report_disputes
     set status = p_outcome, resolved_by = actor,
         resolution_reason = btrim(p_reason), resolved_at = now()
   where id = p_dispute
   returning * into d;
  return d;
end $$;
revoke execute on function public.resolve_dispute(uuid, text, text) from public, anon;
grant execute on function public.resolve_dispute(uuid, text, text) to authenticated;

-- Own profile, shaped by role. Aggregates and public project fields
-- only. There is no ask/claim amount anywhere to return.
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

-- Auditor grant profile by wallet: public disclosure data only (active
-- projects, same fields as the public directory). No reports, no
-- receipts, no amounts — decrypting a receipt still needs the granted
-- auditor wallet itself on-chain.
create or replace function public.auditor_profile(p_wallet text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if p_wallet is null or p_wallet !~ '^0x[0-9a-fA-F]{40}$' then
    raise exception 'enter a valid wallet address (0x…)';
  end if;
  return jsonb_build_object(
    'wallet', p_wallet,
    'grant_scope', 'receipt-only',
    'acl_permanent', true,
    'consent', 'This auditor was disclosed on each project before anyone submitted. Submitting is consent to this wallet decrypting the entitlement/receipt only — never severity, ask or tier. FHE ACL grants are permanent and cannot be revoked.',
    'projects', coalesce((
      select jsonb_agg(jsonb_build_object(
               'name', pr.name, 'slug', pr.slug, 'status', pr.status,
               'tier_caps', pr.tier_caps, 'vault_address', pr.vault_address)
               order by pr.name)
      from public.projects pr
      where pr.status = 'active'
        and lower(pr.auditor_address) = lower(p_wallet)), '[]'::jsonb)
  );
end $$;
revoke execute on function public.auditor_profile(text) from public;
grant execute on function public.auditor_profile(text) to anon, authenticated;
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
-- Platform gaps vs HackerOne/Bugcrowd/Immunefi (run once in SQL Editor).
alter table public.projects
  add column if not exists out_of_scope text not null default '',
  add column if not exists safe_harbor text not null default '',
  add column if not exists disclosure_policy text not null default '',
  add column if not exists sla_days int not null default 7
    check (sla_days between 1 and 90);
alter table public.reports
  add column if not exists asset text not null default '',
  add column if not exists category text not null default '',
  add column if not exists impact text not null default '',
  add column if not exists steps text not null default '';
grant select (asset, category, impact, steps) on public.reports to authenticated;

-- Attachments + notifications (same as migration-attachments-notifications.sql)
-- SealedScope attachments + in-app notifications (run once in the
-- Supabase SQL Editor, after migration-multi-project.sql).
--
-- Attachments: PoC files live in a PRIVATE storage bucket. The object
-- path is "<report_id>/<uuid>-<filename>", and both the metadata table
-- and storage.objects policies reuse can_access_report(), so exactly
-- the report's Researcher, its Program owner and its assigned Admins
-- can upload/read — nobody else, not even via direct API/storage calls.
-- Downloads use short-lived signed URLs minted by the client.
--
-- Notifications: rows are created ONLY by security-definer triggers on
-- reports/messages/report_disputes/report_attachments. Clients get no
-- INSERT grant, so a notification cannot be forged. Each user reads and
-- marks-read only their own rows. No email is sent (no SMTP configured);
-- this is in-app + realtime only, and the UI says so.

-- ---------- participants helper ----------
-- Everyone who may see a report: its researcher, the Program that owns
-- its project, and Admins assigned to that project.
create or replace function public.report_participants(rid uuid)
returns setof uuid language sql stable security definer set search_path = public as $$
  select r.researcher_id from public.reports r where r.id = rid
  union
  select p.owner_id from public.reports r
    join public.projects p on p.id = r.project_id where r.id = rid
  union
  select pa.admin_id from public.reports r
    join public.project_admins pa on pa.project_id = r.project_id
   where r.id = rid
$$;
revoke all on function public.report_participants(uuid) from public, anon, authenticated;

-- ---------- attachments ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'report-attachments', 'report-attachments', false, 10485760,
  array['image/png','image/jpeg','image/gif','image/webp',
        'application/pdf','text/plain','text/markdown',
        'application/json','application/zip','text/x-log']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create table if not exists public.report_attachments (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.reports (id) on delete cascade,
  uploader_id uuid not null references public.profiles (id) on delete cascade,
  storage_path text not null unique
    check (char_length(storage_path) between 40 and 512),
  file_name text not null check (char_length(file_name) between 1 and 200),
  mime_type text not null default 'application/octet-stream'
    check (char_length(mime_type) <= 100),
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 10485760),
  -- SHA-256 of the file, computed in the uploader's browser. Evidence
  -- integrity fingerprint only; it does not prove the file is truthful.
  sha256 text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);
create index if not exists report_attachments_report_idx
  on public.report_attachments (report_id, created_at);

alter table public.report_attachments enable row level security;

drop policy if exists report_attachments_select on public.report_attachments;
create policy report_attachments_select on public.report_attachments
  for select to authenticated
  using (public.can_access_report(report_id));

drop policy if exists report_attachments_insert on public.report_attachments;
create policy report_attachments_insert on public.report_attachments
  for insert to authenticated
  with check (uploader_id = auth.uid() and public.can_access_report(report_id));

-- Uploader may remove their own attachment; nobody can edit metadata.
drop policy if exists report_attachments_delete on public.report_attachments;
create policy report_attachments_delete on public.report_attachments
  for delete to authenticated
  using (uploader_id = auth.uid() and public.can_access_report(report_id));

grant select, insert, delete on public.report_attachments to authenticated;

-- Cap: at most 10 attachments per report (spam/storage guard).
create or replace function public.guard_attachment_count()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.report_attachments
       where report_id = new.report_id) >= 10 then
    raise exception 'attachment limit reached for this report (10 files)';
  end if;
  return new;
end $$;
drop trigger if exists guard_attachment_count on public.report_attachments;
create trigger guard_attachment_count before insert on public.report_attachments
  for each row execute function public.guard_attachment_count();

-- Storage objects: path prefix is the report id. The helper parses it
-- safely (a malformed path simply grants nothing).
create or replace function public.can_access_attachment_object(object_name text)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare
  rid uuid;
begin
  if object_name !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/.+' then
    return false;
  end if;
  rid := split_part(object_name, '/', 1)::uuid;
  return public.can_access_report(rid);
end $$;
revoke all on function public.can_access_attachment_object(text) from public, anon;
grant execute on function public.can_access_attachment_object(text) to authenticated;

drop policy if exists report_attachments_obj_select on storage.objects;
create policy report_attachments_obj_select on storage.objects
  for select to authenticated
  using (bucket_id = 'report-attachments'
         and public.can_access_attachment_object(name));

drop policy if exists report_attachments_obj_insert on storage.objects;
create policy report_attachments_obj_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'report-attachments'
              and public.can_access_attachment_object(name));

drop policy if exists report_attachments_obj_delete on storage.objects;
create policy report_attachments_obj_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'report-attachments'
         and owner = auth.uid()
         and public.can_access_attachment_object(name));

-- ---------- notifications ----------
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  report_id uuid references public.reports (id) on delete cascade,
  kind text not null check (kind in
    ('report_submitted','message','status_changed','dispute_filed','attachment_added')),
  title text not null check (char_length(title) between 1 and 200),
  body text not null default '' check (char_length(body) <= 500),
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists notifications_user_idx
  on public.notifications (user_id, is_read, created_at desc);

alter table public.notifications enable row level security;

drop policy if exists notifications_select on public.notifications;
create policy notifications_select on public.notifications
  for select to authenticated
  using (user_id = auth.uid());

drop policy if exists notifications_update on public.notifications;
create policy notifications_update on public.notifications
  for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Read + mark-read only. No INSERT/DELETE grant: triggers create rows.
grant select on public.notifications to authenticated;
grant update (is_read) on public.notifications to authenticated;

create or replace function public.notify_participants(
  rid uuid, exclude_user uuid, p_kind text, p_title text, p_body text)
returns void language sql security definer set search_path = public as $$
  insert into public.notifications (user_id, report_id, kind, title, body)
  select participant, rid, p_kind, left(p_title, 200), left(p_body, 500)
    from public.report_participants(rid) as participant
   where participant is distinct from exclude_user
$$;
revoke all on function public.notify_participants(uuid, uuid, text, text, text)
  from public, anon, authenticated;

-- New report -> Program owner + assigned Admins (not the researcher).
create or replace function public.notify_report_submitted()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.notify_participants(
    new.id, new.researcher_id, 'report_submitted',
    'New report submitted', new.title);
  return new;
end $$;
drop trigger if exists notify_report_submitted on public.reports;
create trigger notify_report_submitted after insert on public.reports
  for each row execute function public.notify_report_submitted();

-- Status change -> researcher (approve/reject/claim/triaging).
create or replace function public.notify_report_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status then
    insert into public.notifications (user_id, report_id, kind, title, body)
    values (new.researcher_id, new.id, 'status_changed',
            'Report status: ' || new.status, new.title);
  end if;
  return new;
end $$;
drop trigger if exists notify_report_status on public.reports;
create trigger notify_report_status after update of status on public.reports
  for each row execute function public.notify_report_status();

-- Chat message -> every other participant.
create or replace function public.notify_message()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  rtitle text;
begin
  select title into rtitle from public.reports where id = new.report_id;
  perform public.notify_participants(
    new.report_id, new.sender_id, 'message',
    'New message on a report', coalesce(rtitle, ''));
  return new;
end $$;
drop trigger if exists notify_message on public.messages;
create trigger notify_message after insert on public.messages
  for each row execute function public.notify_message();

-- Attachment -> every other participant.
create or replace function public.notify_attachment()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.notify_participants(
    new.report_id, new.uploader_id, 'attachment_added',
    'Attachment added', new.file_name);
  return new;
end $$;
drop trigger if exists notify_attachment on public.report_attachments;
create trigger notify_attachment after insert on public.report_attachments
  for each row execute function public.notify_attachment();

-- Dispute filed -> Program owner + assigned Admins (table comes from
-- migration-role-profiles.sql; skip cleanly if it has not run yet).
do $$ begin
  if to_regclass('public.report_disputes') is not null then
    execute $fn$
      create or replace function public.notify_dispute()
      returns trigger language plpgsql security definer set search_path = public as $body$
      begin
        perform public.notify_participants(
          new.report_id, new.researcher_id, 'dispute_filed',
          'Dispute filed on a report', left(new.reason, 500));
        return new;
      end $body$;
    $fn$;
    execute 'drop trigger if exists notify_dispute on public.report_disputes';
    execute 'create trigger notify_dispute after insert on public.report_disputes
             for each row execute function public.notify_dispute()';
  end if;
end $$;

-- Realtime for the notification bell (guarded: adding twice errors).
do $$ begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public' and tablename = 'notifications') then
    alter publication supabase_realtime add table public.notifications;
  end if;
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public' and tablename = 'report_attachments') then
    alter publication supabase_realtime add table public.report_attachments;
  end if;
end $$;
-- Public Hunter leaderboard (run once in Supabase SQL Editor).
-- Before login, Home shows reputation points only. This narrow
-- security-definer RPC returns pseudonym + aggregates for Hunters
-- with at least one valid (approved/claimed/retesting/resolved) report — never email,
-- wallet, bio, report text, sealed refs, ask or claim amounts.
-- Points mirror my_profile(): 10 per valid report + 5 per tier level,
-- 2 per duplicate.
-- Highest tier is deliberately NOT returned publicly.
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

-- ===== migration-triage-lifecycle.sql (appended; same file run live) =====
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


-- Project chat + chat email notifications (same as migration-project-chat-email.sql)
-- SealedScope project chat (login only) + chat email notifications.
-- Run once in the Supabase SQL Editor AFTER
-- migration-attachments-notifications.sql (notifications table) and
-- migration-multi-project.sql (projects/project_admins). Safe to re-run.
--
-- Project chat is a scope/rules Q&A inside each project page. It is
-- visible only to authenticated users, never anon. It is NOT the place
-- for report details, proof, ask amounts or secrets: those stay in the
-- private per-report chat. RLS below is the guard, UI hiding is not.
--
-- Email: chat triggers enqueue rows in email_outbox (no message body,
-- no report title, no amounts). The chat-email-notifications Edge
-- Function claims the outbox server-side and sends via Brevo. Nothing
-- is emailed until the owner deploys that function with its secrets;
-- see SUPABASE-SETUP.md. One email per user per thread per 15 minutes.

alter table public.profiles
  add column if not exists email_chat_notifications boolean not null default true;

-- ---------- project chat ----------
create table if not exists public.project_messages (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  sender_id uuid not null references public.profiles (id) on delete cascade,
  -- Snapshot stamped by trigger from the sender profile; client values
  -- are overwritten, so a sender cannot impersonate another role/name.
  sender_name text not null default 'Member'
    check (char_length(sender_name) between 1 and 60),
  sender_role public.app_role not null default 'researcher',
  body text not null check (char_length(btrim(body)) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists project_messages_project_idx
  on public.project_messages (project_id, created_at desc);
create index if not exists project_messages_sender_idx
  on public.project_messages (sender_id, created_at desc);

alter table public.project_messages enable row level security;
-- Full replica identity so realtime DELETE payloads carry project_id
-- and the per-project delete subscription filter can match.
alter table public.project_messages replica identity full;

create or replace function public.can_read_project_chat(pid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from public.projects p
     where p.id = pid
       and (p.status = 'active'
            or public.owns_project(pid)
            or public.is_project_admin(pid)))
$$;
revoke all on function public.can_read_project_chat(uuid) from public, anon;
grant execute on function public.can_read_project_chat(uuid) to authenticated;

drop policy if exists project_messages_select on public.project_messages;
create policy project_messages_select on public.project_messages
  for select to authenticated
  using (public.can_read_project_chat(project_id));

drop policy if exists project_messages_insert on public.project_messages;
create policy project_messages_insert on public.project_messages
  for insert to authenticated
  with check (sender_id = auth.uid()
              and public.can_read_project_chat(project_id));

-- Moderation: sender may delete own; project owner and assigned
-- Triagers may delete any message in their project. No update policy:
-- chat history cannot be rewritten, only removed.
drop policy if exists project_messages_delete on public.project_messages;
create policy project_messages_delete on public.project_messages
  for delete to authenticated
  using (sender_id = auth.uid()
         or public.owns_project(project_id)
         or public.is_project_admin(project_id));

grant select, insert, delete on public.project_messages to authenticated;

-- Stamp sender identity + rate limit (10/minute, 100/day per user).
create or replace function public.guard_project_message()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  p public.profiles%rowtype;
begin
  select * into p from public.profiles where id = new.sender_id;
  if not found then
    raise exception 'sender profile not found';
  end if;
  new.sender_name := left(coalesce(nullif(btrim(p.display_name), ''), 'Member'), 60);
  new.sender_role := p.role;
  -- Server-stamped identity/time: a client-supplied id/created_at must
  -- not bypass the rate limit below (backdated rows never counted).
  new.id := gen_random_uuid();
  new.created_at := now();
  perform pg_advisory_xact_lock(hashtext(new.sender_id::text));
  if (select count(*) from public.project_messages
       where sender_id = new.sender_id
         and created_at > now() - interval '1 minute') >= 10 then
    raise exception 'project chat rate limit: wait a minute';
  end if;
  if (select count(*) from public.project_messages
       where sender_id = new.sender_id
         and created_at > now() - interval '1 day') >= 100 then
    raise exception 'project chat daily limit reached';
  end if;
  return new;
end $$;
drop trigger if exists guard_project_message on public.project_messages;
create trigger guard_project_message before insert on public.project_messages
  for each row execute function public.guard_project_message();

-- ---------- notifications: project_message kind ----------
alter table public.notifications
  add column if not exists project_id uuid references public.projects (id) on delete cascade;
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('report_submitted','message','project_message',
                  'status_changed','dispute_filed','attachment_added'));

-- Project chat -> project owner + assigned Triagers + recent chat
-- participants (30 days, capped), never the sender.
create or replace function public.notify_project_message()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  pname text;
begin
  select name into pname from public.projects where id = new.project_id;
  insert into public.notifications (user_id, project_id, kind, title, body)
  select recipient, new.project_id, 'project_message',
         'New message in project chat', left(coalesce(pname, ''), 500)
    from (
      select p.owner_id as recipient from public.projects p
       where p.id = new.project_id
      union
      select pa.admin_id from public.project_admins pa
       where pa.project_id = new.project_id
      union
      select recent.sender_id from (
        select distinct sender_id from public.project_messages
         where project_id = new.project_id
           and created_at > now() - interval '30 days'
         limit 50) recent
    ) recipients
   where recipient is distinct from new.sender_id;
  return new;
end $$;
drop trigger if exists notify_project_message on public.project_messages;
create trigger notify_project_message after insert on public.project_messages
  for each row execute function public.notify_project_message();

-- ---------- email outbox (server-side only) ----------
create table if not exists public.email_outbox (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('message','project_message')),
  project_id uuid references public.projects (id) on delete cascade,
  report_id uuid references public.reports (id) on delete cascade,
  -- Throttle bucket: one queued email per user/thread/15 minutes.
  dedupe_key text not null unique,
  status text not null default 'pending'
    check (status in ('pending','sending','sent','failed','skipped')),
  attempts int not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  last_error text check (last_error is null or char_length(last_error) <= 500),
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  sent_at timestamptz
);
alter table public.email_outbox
  add column if not exists claimed_at timestamptz;
create index if not exists email_outbox_due_idx
  on public.email_outbox (status, next_attempt_at, created_at);

alter table public.email_outbox enable row level security;
-- No client policies/grants: only triggers + service role touch this.
revoke all on public.email_outbox from public, anon, authenticated;

create or replace function public.enqueue_chat_email()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  p public.profiles%rowtype;
  thread_key text := coalesce(new.report_id::text, new.project_id::text, 'none');
begin
  if new.kind not in ('message','project_message') then
    return new;
  end if;
  select * into p from public.profiles where id = new.user_id;
  if not found or p.email is null or btrim(p.email) = ''
     or p.email_chat_notifications is not true then
    return new;
  end if;
  -- Rolling 15-minute window (not a fixed bucket): at most one queued
  -- alert per user/thread in any 15 minutes. Lock serializes races.
  perform pg_advisory_xact_lock(hashtext(
    new.user_id::text || ':' || new.kind || ':' || thread_key));
  if exists (
    select 1 from public.email_outbox
     where user_id = new.user_id and kind = new.kind
       and coalesce(report_id::text, project_id::text, 'none') = thread_key
       and created_at > now() - interval '15 minutes') then
    return new;
  end if;
  insert into public.email_outbox
    (user_id, kind, project_id, report_id, dedupe_key)
  values (
    new.user_id, new.kind, new.project_id, new.report_id,
    new.id::text)
  on conflict (dedupe_key) do nothing;
  return new;
end $$;
revoke all on function public.enqueue_chat_email() from public, anon, authenticated;
drop trigger if exists enqueue_chat_email on public.notifications;
create trigger enqueue_chat_email after insert on public.notifications
  for each row execute function public.enqueue_chat_email();

-- Edge Function claim/complete RPCs. Service role only: authenticated
-- and anon get no execute grant, so clients cannot drain the outbox.
create or replace function public.claim_email_outbox(p_limit int default 20)
returns setof public.email_outbox
language plpgsql security definer set search_path = public as $$
begin
  -- Terminal: died on the final claim; never reclaimable again.
  update public.email_outbox
     set status = 'failed',
         last_error = coalesce(last_error, 'claim expired on final attempt')
   where status = 'sending' and attempts >= 5
     and (claimed_at is null
          or claimed_at < now() - interval '10 minutes');
  return query
  update public.email_outbox o
     set status = 'sending', attempts = o.attempts + 1,
         claimed_at = now()
   where o.id in (
     select id from public.email_outbox
      where ((status in ('pending','failed') and next_attempt_at <= now())
             -- Reclaim a stale claim: function died after claiming.
             or (status = 'sending'
                 and (claimed_at is null
                      or claimed_at < now() - interval '10 minutes')))
        and attempts < 5
      order by created_at
      limit greatest(1, least(coalesce(p_limit, 20), 50))
      for update skip locked)
  returning o.*;
end $$;
revoke all on function public.claim_email_outbox(int) from public, anon, authenticated;
grant execute on function public.claim_email_outbox(int) to service_role;

create or replace function public.complete_email_outbox(
  p_id uuid, p_sent boolean, p_error text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_sent then
    update public.email_outbox
       set status = 'sent', sent_at = now(), last_error = null
     where id = p_id;
  else
    update public.email_outbox
       set status = case when attempts >= 5 then 'failed' else 'pending' end,
           next_attempt_at = now() + (interval '5 minutes' * greatest(attempts, 1)),
           last_error = left(coalesce(p_error, 'send failed'), 500)
     where id = p_id;
  end if;
end $$;
revoke all on function public.complete_email_outbox(uuid, boolean, text)
  from public, anon, authenticated;
grant execute on function public.complete_email_outbox(uuid, boolean, text)
  to service_role;

-- Realtime project chat (guarded: adding twice errors).
do $$ begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public' and tablename = 'project_messages') then
    alter publication supabase_realtime add table public.project_messages;
  end if;
end $$;

-- Duplicate intelligence + submit limits (same as migration-duplicate-intel.sql)
-- Duplicate intelligence + submit limits (run once in SQL Editor,
-- after migration-platform-gaps.sql and migration-triage-lifecycle.sql).
-- Safe to re-run. Anon receives nothing here.
--
-- Why: renaming a title/description must not hide a duplicate, and
-- spam must be stopped server-side (UI warnings are not enforcement).
-- Similarity is a Triager aid only — the first valid report of the
-- same root cause wins, decided by a human comparing asset, broken
-- invariant, proof and fix. Ask/severity/amounts are never inputs.

alter table public.reports
  add column if not exists root_cause text not null default ''
    check (char_length(root_cause) <= 2000),
  add column if not exists cwe_id text not null default ''
    check (cwe_id = '' or cwe_id ~* '^cwe-[0-9]{1,5}$'),
  add column if not exists normalized_asset text not null default '',
  add column if not exists report_fingerprint text not null default '';

grant select (root_cause, cwe_id, normalized_asset, report_fingerprint)
  on public.reports to authenticated;

create or replace function public.normalize_asset(v text)
returns text language sql immutable as $$
  select regexp_replace(
           regexp_replace(
             regexp_replace(lower(btrim(coalesce(v, ''))),
               '^https?://(www\.)?', ''),
             '\s+', '', 'g'),
           '\([^)]*\)/?$', '')
$$;

create or replace function public.report_tokens(v text)
returns text[] language sql immutable as $$
  select coalesce(array_agg(distinct w), array[]::text[])
  from unnest(regexp_split_to_array(
         regexp_replace(lower(coalesce(v, '')), 'cwe[- ]?([0-9]+)', 'cwe\1', 'g'),
         '[^a-z0-9]+')) as w
  where length(w) >= 3
    and w not in ('the','and','for','with','without','when','then','this','that',
                  'user','users','attacker','report','bug','issue','allows',
                  'allow','possible','able','using','used','from','into')
$$;

-- Stamp server identity/time, compute fingerprint, enforce quotas.
-- Advisory lock per Hunter makes parallel inserts count honestly.
create or replace function public.guard_report_insert()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  n_hour int; n_day int; n_open int;
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    new.normalized_asset := public.normalize_asset(new.asset);
    new.report_fingerprint := md5(new.normalized_asset || '|' ||
      lower(coalesce(new.category, '')) || '|' || lower(coalesce(new.cwe_id, '')) || '|' ||
      array_to_string(public.report_tokens(new.root_cause || ' ' || new.impact), '.'));
    return new;
  end if;

  new.id := gen_random_uuid();
  new.created_at := now();
  new.updated_at := now();
  new.status := 'submitted';
  new.approved_tier := null;
  new.normalized_asset := public.normalize_asset(new.asset);
  new.report_fingerprint := md5(new.normalized_asset || '|' ||
    lower(coalesce(new.category, '')) || '|' || lower(coalesce(new.cwe_id, '')) || '|' ||
    array_to_string(public.report_tokens(new.root_cause || ' ' || new.impact), '.'));

  perform pg_advisory_xact_lock(hashtextextended(new.researcher_id::text, 7));

  select count(*) into n_hour from public.reports
   where researcher_id = new.researcher_id and project_id = new.project_id
     and created_at > now() - interval '1 hour';
  if n_hour >= 3 then
    raise exception 'submit limit: 3 reports per project per hour — wait, then submit';
  end if;
  select count(*) into n_day from public.reports
   where researcher_id = new.researcher_id
     and created_at > now() - interval '1 day';
  if n_day >= 10 then
    raise exception 'submit limit: 10 reports per day — wait, then submit';
  end if;
  select count(*) into n_open from public.reports
   where researcher_id = new.researcher_id
     and status::text in ('submitted','triaging','needs_info','approved','retesting');
  if n_open >= 20 then
    raise exception 'submit limit: 20 open reports — resolve some first';
  end if;
  return new;
end $$;
drop trigger if exists guard_report_insert on public.reports;
create trigger guard_report_insert before insert on public.reports
  for each row execute function public.guard_report_insert();

-- Backfill fingerprints for existing rows (owner/SQL path).
update public.reports set
  normalized_asset = public.normalize_asset(asset),
  report_fingerprint = md5(public.normalize_asset(asset) || '|' ||
    lower(coalesce(category, '')) || '|' || lower(coalesce(cwe_id, '')) || '|' ||
    array_to_string(public.report_tokens(root_cause || ' ' || impact), '.'))
where normalized_asset = '' or report_fingerprint = '';

create index if not exists reports_fingerprint_idx
  on public.reports (project_id, report_fingerprint);
create index if not exists reports_normalized_asset_idx
  on public.reports (project_id, normalized_asset);
create index if not exists reports_hunter_created_idx
  on public.reports (researcher_id, created_at desc);

-- Evidence immutability now covers root_cause/cwe_id/fingerprint:
-- nobody rewrites the signals after seeing a duplicate verdict.
create or replace function public.guard_report_evidence_intel()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  if new.root_cause is distinct from old.root_cause
     or new.cwe_id is distinct from old.cwe_id
     or new.normalized_asset is distinct from old.normalized_asset
     or new.report_fingerprint is distinct from old.report_fingerprint then
    raise exception 'report evidence is immutable; only lifecycle fields may change';
  end if;
  return new;
end $$;
drop trigger if exists guard_report_evidence_intel on public.reports;
create trigger guard_report_evidence_intel before update on public.reports
  for each row execute function public.guard_report_evidence_intel();

-- Every money-moving / terminal decision needs a written reason,
-- including approve: tier without reason is manipulation surface.
create or replace function public.guard_decision_reason()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.decision in ('approved','rejected','duplicate','needs_info')
     and char_length(btrim(coalesce(new.reason, ''))) < 3 then
    raise exception 'a written decision reason is required for %', new.decision;
  end if;
  return new;
end $$;
drop trigger if exists guard_decision_reason on public.report_decisions;
create trigger guard_decision_reason before insert on public.report_decisions
  for each row execute function public.guard_decision_reason();

-- Project creation spam limit for Project Owners (3/day).
create or replace function public.guard_project_insert()
returns trigger language plpgsql security definer set search_path = public as $$
declare n_day int;
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  new.created_at := now();
  perform pg_advisory_xact_lock(hashtextextended(new.owner_id::text, 11));
  select count(*) into n_day from public.projects
   where owner_id = new.owner_id and created_at > now() - interval '1 day';
  if n_day >= 3 then
    raise exception 'project limit: 3 new projects per day';
  end if;
  return new;
end $$;
drop trigger if exists guard_project_insert on public.projects;
create trigger guard_project_insert before insert on public.projects
  for each row execute function public.guard_project_insert();

-- Possible duplicates for staff only. Hunters never learn that another
-- report exists; Owner/assigned Triager get score + reasons, no ask.
create or replace function public.possible_duplicate_reports(p_report_id uuid)
returns table (
  report_id uuid, title text, status text, created_at timestamptz,
  score int, reasons text[], resolved_original boolean
) language plpgsql stable security definer set search_path = public as $$
declare r public.reports;
begin
  select * into r from public.reports where id = p_report_id;
  if not found then raise exception 'report not found'; end if;
  if r.project_id is null
     or not (public.owns_project(r.project_id)
             or public.is_project_admin(r.project_id)) then
    raise exception 'only the Project Owner or an assigned Triager can see duplicate candidates';
  end if;
  return query
  with cand as (
    select c.*,
      (case when c.normalized_asset <> '' and c.normalized_asset = r.normalized_asset
            then 34 else 0 end
       + case when lower(c.category) = lower(r.category) and c.category <> ''
            then 14 else 0 end
       + case when lower(c.cwe_id) = lower(r.cwe_id) and c.cwe_id <> ''
            then 12 else 0 end
       + case when c.report_fingerprint = r.report_fingerprint
                   and c.report_fingerprint <> '' then 32 else 0 end
       + least(20, 4 * coalesce((
           select count(*) from unnest(public.report_tokens(c.root_cause || ' ' || c.impact)) w
           where w = any(public.report_tokens(r.root_cause || ' ' || r.impact))
         ), 0)::int)
      ) as raw_score
    from public.reports c
    where c.project_id = r.project_id
      and c.id <> r.id
      and c.created_at <= r.created_at
  )
  select c.id, c.title, c.status::text, c.created_at,
         least(100, c.raw_score)::int,
         array_remove(array[
           case when c.normalized_asset = r.normalized_asset and c.normalized_asset <> ''
                then 'same affected asset' end,
           case when lower(c.category) = lower(r.category) and c.category <> ''
                then 'same category' end,
           case when lower(c.cwe_id) = lower(r.cwe_id) and c.cwe_id <> ''
                then 'same ' || upper(c.cwe_id) end,
           case when c.report_fingerprint = r.report_fingerprint and c.report_fingerprint <> ''
                then 'identical structured fingerprint' end
         ], null),
         c.status::text = 'resolved'
  from cand c
  where c.raw_score >= 45
  order by c.raw_score desc, c.created_at asc
  limit 5;
end $$;
revoke all on function public.possible_duplicate_reports(uuid) from public;
grant execute on function public.possible_duplicate_reports(uuid) to authenticated;


-- ---- QC hardening (same migration, run after lifecycle) ----
-- Closes direct-API preset/bypass paths found in QC audit:
-- preset approved reports, direct Triager UPDATE without audit,
-- caps bait-and-switch after vault set, preset disputes/projects,
-- duplicate-point farming, report-chat spam, email flooding, and
-- missing email alerts for submitted/status/dispute/attachment events.

-- 1) Insert guard also clears every lifecycle preset.
create or replace function public.guard_report_insert()
returns trigger language plpgsql security definer set search_path = public as $$
declare n_hour int; n_day int; n_open int;
begin
  new.normalized_asset := public.normalize_asset(new.asset);
  new.report_fingerprint := md5(new.normalized_asset || '|' ||
    lower(coalesce(new.category, '')) || '|' || lower(coalesce(new.cwe_id, '')) || '|' ||
    array_to_string(public.report_tokens(new.root_cause || ' ' || new.impact), '.'));
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  new.id := gen_random_uuid();
  new.created_at := now(); new.updated_at := now();
  new.status := 'submitted'; new.approved_tier := null;
  new.duplicate_of := null; new.assigned_to := null;
  new.decision_category := null; new.status_reason := '';
  new.fix_note := ''; new.pre_retest_status := null; new.retest_count := 0;
  new.first_triaged_at := null; new.decided_at := null;
  new.retest_requested_at := null; new.resolved_at := null;
  new.status_changed_at := now();
  perform pg_advisory_xact_lock(hashtextextended(new.researcher_id::text, 7));
  select count(*) into n_hour from public.reports
   where researcher_id = new.researcher_id and project_id = new.project_id
     and created_at > now() - interval '1 hour';
  if n_hour >= 3 then
    raise exception 'submit limit: 3 reports per project per hour — wait, then submit';
  end if;
  select count(*) into n_day from public.reports
   where researcher_id = new.researcher_id and created_at > now() - interval '1 day';
  if n_day >= 10 then
    raise exception 'submit limit: 10 reports per day — wait, then submit';
  end if;
  select count(*) into n_open from public.reports
   where researcher_id = new.researcher_id
     and status::text in ('submitted','triaging','needs_info','approved','retesting');
  if n_open >= 20 then
    raise exception 'submit limit: 20 open reports — resolve some first';
  end if;
  return new;
end $$;

-- 2) Approve/reject sync RPC: assigned Triager only, CAS, reason
-- required, decision log in the same transaction. Then direct
-- UPDATE on reports is revoked from authenticated entirely.
create or replace function public.sync_report_decision(
  p_report_id uuid, p_status text, p_tier int, p_reason text,
  p_expected_status text default null)
returns void language plpgsql security definer set search_path = public as $$
declare r public.reports;
begin
  if p_status not in ('approved','rejected') then
    raise exception 'sync status must be approved/rejected';
  end if;
  if char_length(btrim(coalesce(p_reason,''))) < 3 then
    raise exception 'a written decision reason is required';
  end if;
  if p_status = 'approved' and (p_tier is null or p_tier not between 1 and 4) then
    raise exception 'approved tier must be 1..4';
  end if;
  select * into r from public.reports where id = p_report_id for update;
  if not found then raise exception 'report not found'; end if;
  if r.project_id is null or not public.is_project_admin(r.project_id) then
    raise exception 'only a Triager assigned to this project can decide its reports';
  end if;
  if p_expected_status is not null and r.status::text <> p_expected_status then
    raise exception 'stale report: status moved to %', r.status;
  end if;
  if r.status::text not in ('submitted','triaging','needs_info') then
    raise exception 'report is not open for a decision (status %)', r.status;
  end if;
  update public.reports
     set status = p_status::public.report_status,
         approved_tier = case when p_status='approved' then p_tier else 0 end,
         decision_category = case when p_status='approved' then 'valid' else 'not_applicable' end,
         status_reason = left(btrim(p_reason), 1000),
         assigned_to = coalesce(assigned_to, auth.uid()),
         decided_at = now(), status_changed_at = now(), updated_at = now()
   where id = p_report_id;
  insert into public.report_decisions (report_id, decided_by, decision, tier, reason)
  values (p_report_id, auth.uid(), p_status,
          case when p_status='approved' then p_tier else 0 end,
          left(btrim(p_reason), 1000));
end $$;
revoke all on function public.sync_report_decision(uuid,text,int,text,text) from public;
grant execute on function public.sync_report_decision(uuid,text,int,text,text) to authenticated;
drop policy if exists reports_update_admin on public.reports;
revoke update on public.reports from authenticated;
-- Decision log is RPC-written only from now on.
revoke insert on public.report_decisions from authenticated;

-- 3) Caps/triager/auditor lock once a vault is bound; new projects
-- start draft with no vault (deploy flow sets it via update).
create or replace function public.guard_project_policy_lock()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.id := gen_random_uuid();
    new.created_at := now(); new.updated_at := now();
    new.status := 'draft';
    new.vault_address := null; new.vault_deploy_tx := null;
    new.program_wallet := null;
    return new;
  end if;
  if old.vault_address is not null and (
       new.tier_caps is distinct from old.tier_caps
       or new.triager_address is distinct from old.triager_address
       or new.auditor_address is distinct from old.auditor_address) then
    raise exception 'caps/triager/auditor are locked once a vault is bound; create a new project version';
  end if;
  return new;
end $$;
drop trigger if exists guard_project_policy_lock on public.projects;
create trigger guard_project_policy_lock before insert or update on public.projects
  for each row execute function public.guard_project_policy_lock();

-- 4) Dispute insert cannot preset its outcome.
create or replace function public.guard_dispute_insert()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  new.id := gen_random_uuid(); new.created_at := now();
  new.status := 'open'; new.resolved_by := null;
  new.resolution_reason := null; new.resolved_at := null;
  return new;
end $$;
drop trigger if exists guard_dispute_insert on public.report_disputes;
create trigger guard_dispute_insert before insert on public.report_disputes
  for each row execute function public.guard_dispute_insert();

-- 5) Vault audit events: one row per tx+action. These remain
-- unverified client claims until an indexer verifies them on-chain.
create unique index if not exists vault_events_tx_action_uidx
  on public.vault_events (tx_hash, action) where tx_hash is not null;

-- 6) Report chat rate limit (20/minute, 200/day per sender).
create or replace function public.guard_message_insert()
returns trigger language plpgsql security definer set search_path = public as $$
declare n_min int; n_day int;
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  new.id := gen_random_uuid(); new.created_at := now();
  perform pg_advisory_xact_lock(hashtextextended(new.sender_id::text, 13));
  select count(*) into n_min from public.messages
   where sender_id = new.sender_id and created_at > now() - interval '1 minute';
  if n_min >= 20 then raise exception 'chat rate limit: wait a minute'; end if;
  select count(*) into n_day from public.messages
   where sender_id = new.sender_id and created_at > now() - interval '1 day';
  if n_day >= 200 then raise exception 'chat daily limit reached'; end if;
  return new;
end $$;
drop trigger if exists guard_message_insert on public.messages;
create trigger guard_message_insert before insert on public.messages
  for each row execute function public.guard_message_insert();

-- 7) Duplicate points only when the original is valid, capped at
-- 3 point-earning duplicates per original (anti-farming). Return
-- shape is unchanged from migration-leaderboard.sql.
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
           then 10 + 5 * coalesce(r.approved_tier, 0) else 0 end as pts,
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

-- 8) Email alerts for every notification kind, not chat only:
-- report_submitted reaches Project Owner + assigned Triagers,
-- status_changed reaches the Hunter, dispute/attachment reach
-- participants (all via the existing notification triggers).
-- Email carries no report title/body/amount; Edge Function links
-- back to the role page/project. Global recipient caps stop a
-- many-thread flood from burning the Brevo trial quota.
alter table public.email_outbox
  drop constraint if exists email_outbox_kind_check;
alter table public.email_outbox
  add constraint email_outbox_kind_check check (kind in
    ('message','project_message','report_submitted','status_changed',
     'dispute_filed','attachment_added'));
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
  select * into p from public.profiles where id = new.user_id;
  if not found or p.email is null or btrim(p.email) = ''
     or p.email_chat_notifications is not true then
    return new;
  end if;
  if proj_id is null and new.report_id is not null then
    select project_id into proj_id from public.reports where id = new.report_id;
  end if;
  -- Serialize per recipient so global caps count honestly in parallel.
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 17));
  select count(*) into n_hour from public.email_outbox
   where user_id = new.user_id and created_at > now() - interval '1 hour';
  if n_hour >= 6 then return new; end if;
  select count(*) into n_day from public.email_outbox
   where user_id = new.user_id and created_at > now() - interval '1 day';
  if n_day >= 20 then return new; end if;
  -- Rolling 15-minute window: at most one queued alert per
  -- user/kind/thread in any 15 minutes.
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

-- Pause-submissions + private/invite-only programs (same as
-- migration-pause-private.sql). Safe to re-run.
-- SealedScope: pause-submissions switch + private/invite-only programs
-- (Immunefi/Cantina parity). Run once in the Supabase SQL Editor.
-- Idempotent: safe to re-run.
--
-- Model:
-- * projects.submissions_open — one-click pause. The project stays
--   visible (scope/caps/rules readable, chat open) but the server
--   rejects new reports: RLS insert policy AND a BEFORE INSERT
--   trigger both check it, so hiding the button is never the guard.
--   Existing reports keep triaging; pausing never touches them.
-- * projects.visibility 'public' | 'private' — a private program is
--   absent from the public directory and unreadable (project row,
--   chat) except to its Project Owner, assigned Triagers, and
--   Hunters the owner invited via public.project_hunters. Only an
--   invited Hunter can submit to it. Invites are account-bound
--   (no shareable link/token to leak) and revocable by the owner;
--   revoking stops future viewing/submitting, existing reports and
--   their threads stay accessible to their Hunter.
-- * Legacy status='paused' rows get submissions_open=false so the
--   two signals never disagree; status itself is left untouched.

alter table public.projects
  add column if not exists submissions_open boolean not null default true,
  add column if not exists visibility text not null default 'public'
    check (visibility in ('public', 'private'));

update public.projects
   set submissions_open = false
 where status = 'paused' and submissions_open;

-- Invited Hunters for private programs (also usable to pre-invite
-- before flipping a public program private).
create table if not exists public.project_hunters (
  project_id uuid not null references public.projects (id) on delete cascade,
  hunter_id uuid not null references public.profiles (id) on delete cascade,
  invited_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (project_id, hunter_id)
);
create index if not exists project_hunters_hunter_idx
  on public.project_hunters (hunter_id);

create or replace function public.is_invited_hunter(pid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and coalesce(exists (
    select 1 from public.project_hunters
    where project_id = pid and hunter_id = auth.uid()), false)
$$;
revoke all on function public.is_invited_hunter(uuid) from public, anon;
grant execute on function public.is_invited_hunter(uuid) to authenticated;
-- Anon needs execute too: the public projects SELECT policy calls this
-- function, and without the grant anon directory reads fail with
-- "permission denied for function is_invited_hunter". Safe: the function
-- returns false when auth.uid() is null.
grant execute on function public.is_invited_hunter(uuid) to anon;

create or replace function public.is_researcher_id(uid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(exists (
    select 1 from public.profiles
    where id = uid and role = 'researcher'), false)
$$;
revoke all on function public.is_researcher_id(uuid) from public, anon;
grant execute on function public.is_researcher_id(uuid) to authenticated;

alter table public.project_hunters enable row level security;

-- Owner manages invites; an invited Hunter sees (and may leave) their
-- own invite; assigned Triagers can see who is invited to their
-- project. Nobody else can enumerate invitees.
drop policy if exists project_hunters_select on public.project_hunters;
create policy project_hunters_select on public.project_hunters
  for select to authenticated
  using (hunter_id = auth.uid()
         or public.owns_project(project_id)
         or public.is_project_admin(project_id));

drop policy if exists project_hunters_insert on public.project_hunters;
create policy project_hunters_insert on public.project_hunters
  for insert to authenticated
  with check (invited_by = auth.uid()
              and public.owns_project(project_id)
              and public.is_researcher_id(hunter_id));

drop policy if exists project_hunters_delete on public.project_hunters;
create policy project_hunters_delete on public.project_hunters
  for delete to authenticated
  using (hunter_id = auth.uid() or public.owns_project(project_id));

grant select, insert, delete on public.project_hunters to authenticated;

-- Directory/detail visibility: public+active for everyone; private
-- only owner / assigned Triager / invited Hunter (invited Hunters do
-- not see drafts). Owner still sees own projects in any status.
drop policy if exists projects_select on public.projects;
create policy projects_select on public.projects for select to anon, authenticated
  using ((status = 'active' and visibility = 'public')
         or owner_id = auth.uid()
         or public.is_project_admin(id)
         or (status in ('active', 'paused', 'closed')
             and public.is_invited_hunter(id)));

-- Submit gate in RLS: active + submissions open + (public or invited).
drop policy if exists reports_insert on public.reports;
create policy reports_insert on public.reports for insert to authenticated
  with check (researcher_id = auth.uid()
    and public.current_role() = 'researcher'
    and project_id is not null
    and exists (select 1 from public.projects p
                where p.id = project_id
                  and p.status = 'active'
                  and p.submissions_open
                  and (p.visibility = 'public'
                       or public.is_invited_hunter(p.id))));

-- Second, independent gate with a human-readable reason (RLS denials
-- are opaque). Runs even if a future policy edit loosens the above.
create or replace function public.guard_report_project_open()
returns trigger language plpgsql security definer set search_path = public as $$
declare p public.projects;
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  select * into p from public.projects where id = new.project_id;
  if not found then
    raise exception 'project not found';
  end if;
  if p.status <> 'active' then
    raise exception 'this program is not accepting reports (status %)', p.status;
  end if;
  if not p.submissions_open then
    raise exception 'submissions are paused by the Project Owner — existing reports keep triaging, new reports are not accepted right now';
  end if;
  if p.visibility = 'private' and not exists (
       select 1 from public.project_hunters
       where project_id = p.id and hunter_id = new.researcher_id) then
    raise exception 'this is a private, invite-only program — you need an invite from the Project Owner to submit';
  end if;
  return new;
end $$;
revoke all on function public.guard_report_project_open() from public, anon, authenticated;
drop trigger if exists guard_report_project_open on public.reports;
create trigger guard_report_project_open before insert on public.reports
  for each row execute function public.guard_report_project_open();

-- Project chat follows the same visibility: a private program's chat
-- is owner / assigned Triager / invited Hunter only. Public active
-- programs keep the existing any-signed-in-user chat.
create or replace function public.can_read_project_chat(pid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from public.projects p
     where p.id = pid
       and (public.owns_project(pid)
            or public.is_project_admin(pid)
            or (p.visibility = 'public' and p.status = 'active')
            or (p.visibility = 'private'
                and p.status in ('active', 'paused', 'closed')
                and public.is_invited_hunter(pid))))
$$;
revoke all on function public.can_read_project_chat(uuid) from public, anon;
grant execute on function public.can_read_project_chat(uuid) to authenticated;

-- One-click pause/resume with a clear server-side owner check.
-- (Direct UPDATE is already owner-only via projects_update RLS; the
-- RPC gives an explicit error and a single auditable entry point.)
create or replace function public.set_project_submissions(
  p_project_id uuid, p_open boolean)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not public.owns_project(p_project_id) then
    raise exception 'only the approved Project Owner of this project can pause or resume submissions';
  end if;
  update public.projects
     set submissions_open = coalesce(p_open, true)
   where id = p_project_id;
  return coalesce(p_open, true);
end $$;
revoke all on function public.set_project_submissions(uuid, boolean) from public, anon;
grant execute on function public.set_project_submissions(uuid, boolean) to authenticated;

-- Hunter picker for invites: approved Project Owners only, same
-- pattern as list_admins(). Emails go to owners who could already
-- list Triagers; Hunters never see this list.
create or replace function public.list_hunters()
returns table (id uuid, email text, display_name text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_approved_program() then
    raise exception 'only an approved Project Owner can list Hunters';
  end if;
  return query
    select p.id, p.email, p.display_name
    from public.profiles p
    where p.role = 'researcher'
    order by p.email asc;
end $$;
revoke all on function public.list_hunters() from public, anon;
grant execute on function public.list_hunters() to authenticated;
    order by p.email asc;
end $$;
revoke all on function public.list_hunters() from public, anon;
grant execute on function public.list_hunters() to authenticated;

-- auditor_profile() is anon-callable: it must never name a private
-- program. Same shape as before, public projects only.
create or replace function public.auditor_profile(p_wallet text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if p_wallet is null or p_wallet !~ '^0x[0-9a-fA-F]{40}$' then
    raise exception 'enter a valid wallet address (0x…)';
  end if;
  return jsonb_build_object(
    'wallet', p_wallet,
    'grant_scope', 'receipt-only',
    'acl_permanent', true,
    'consent', 'This auditor was disclosed on each project before anyone submitted. Submitting is consent to this wallet decrypting the entitlement/receipt only — never severity, ask or tier. FHE ACL grants are permanent and cannot be revoked.',
    'projects', coalesce((
      select jsonb_agg(jsonb_build_object(
               'name', pr.name, 'slug', pr.slug, 'status', pr.status,
               'tier_caps', pr.tier_caps, 'vault_address', pr.vault_address)
               order by pr.name)
      from public.projects pr
      where pr.status = 'active'
        and pr.visibility = 'public'
        and lower(pr.auditor_address) = lower(p_wallet)), '[]'::jsonb)
  );
end $$;
revoke execute on function public.auditor_profile(text) from public;
grant execute on function public.auditor_profile(text) to anon, authenticated;

-- Server-side tx verification (same as migration-tx-verification.sql).
-- SealedScope: server-side on-chain verification for approve/reject/claim
-- web sync (BSC testnet chain 97). Run AFTER all prior migrations and
-- deploy supabase/functions/verify-vault-transition before shipping the
-- matching frontend. Idempotent: safe to re-run.
--
-- Trust boundary:
-- * The browser may ASK for a sync, but it can no longer move a report to
--   approved/claimed or mint reputation by calling an RPC.
-- * The Edge Function verifies the canonical receipt/event, project vault,
--   on-chain report id/hash/researcher, actor, token/caps/roles and the
--   locked vault template bytecode, then calls
--   apply_verified_vault_transition() with the service role.
-- * Only rows in chain_tx_verifications count as valid for reputation.
--   A web-only status (legacy row, triage reject, retest) earns no points.
-- * The encrypted approved tier is deliberately NOT stored: the chain
--   event does not reveal it and a UI-supplied tier is unverifiable.

create table if not exists public.chain_tx_verifications (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.reports (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  action text not null check (action in ('approve', 'reject', 'claim')),
  chain_id int not null check (chain_id = 97),
  vault_address text not null
    check (vault_address ~ '^0x[0-9a-f]{40}$'),
  onchain_report_id bigint not null check (onchain_report_id >= 0),
  tx_hash text not null check (tx_hash ~ '^0x[0-9a-f]{64}$'),
  block_number bigint not null check (block_number >= 0),
  block_hash text not null check (block_hash ~ '^0x[0-9a-f]{64}$'),
  log_index int not null check (log_index >= 0),
  actor_wallet text not null check (actor_wallet ~ '^0x[0-9a-f]{40}$'),
  researcher_wallet text not null
    check (researcher_wallet ~ '^0x[0-9a-f]{40}$'),
  report_hash text not null check (report_hash ~ '^0x[0-9a-f]{64}$'),
  template_sha256 text not null
    check (template_sha256 ~ '^[0-9a-f]{64}$'),
  verified_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (tx_hash, action),
  unique (report_id, action)
);
create index if not exists chain_tx_verifications_report_idx
  on public.chain_tx_verifications (report_id, action);
alter table public.chain_tx_verifications enable row level security;

-- Participants may read the proof for their own report. Nobody writes
-- through the API: inserts happen only in the service-role apply RPC.
drop policy if exists chain_tx_verifications_select
  on public.chain_tx_verifications;
create policy chain_tx_verifications_select
  on public.chain_tx_verifications for select to authenticated
  using (public.can_access_report(report_id));
revoke insert, update, delete on public.chain_tx_verifications
  from public, anon, authenticated;
grant select on public.chain_tx_verifications to authenticated;

-- A report's sealed reference must name its own project's vault. This
-- stops a Hunter binding a web report to an unrelated vault/report id
-- and later replaying that vault's approve/claim event here.
create or replace function public.guard_sealed_ref_binding()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  m text[];
  vault text;
begin
  if new.sealed_ask_ref is null then return new; end if;
  m := regexp_match(new.sealed_ask_ref,
    '^vault:(0x[0-9a-fA-F]{40}):id:([0-9]+):tx:(0x[0-9a-fA-F]{64})$');
  if m is null then
    raise exception 'sealed_ask_ref must be vault:<address>:id:<n>:tx:<hash>';
  end if;
  if new.project_id is null then
    raise exception 'a sealed on-chain report must belong to a project';
  end if;
  select lower(vault_address) into vault
    from public.projects where id = new.project_id;
  if vault is null or lower(m[1]) <> vault then
    raise exception 'sealed_ask_ref vault does not match the project vault';
  end if;
  return new;
end $$;
revoke all on function public.guard_sealed_ref_binding()
  from public, anon, authenticated;
drop trigger if exists guard_sealed_ref_binding on public.reports;
create trigger guard_sealed_ref_binding
  before insert or update of sealed_ask_ref, project_id on public.reports
  for each row execute function public.guard_sealed_ref_binding();

create or replace function public.report_has_verified_action(
  p_report_id uuid, p_actions text[])
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.chain_tx_verifications v
     where v.report_id = p_report_id and v.action = any(p_actions))
$$;
revoke all on function public.report_has_verified_action(uuid, text[])
  from public, anon, authenticated;

-- Retest/resolved keeps reputation only for a verified-valid report.
create or replace function public.request_retest(
  p_report_id uuid, p_fix_note text)
returns void language plpgsql security definer set search_path = public as $$
declare r public.reports;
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
  if r.status::text not in ('approved', 'claimed') then
    raise exception 'retest opens after blind approval (report is %)', r.status::text;
  end if;
  if not public.report_has_verified_action(p_report_id, array['approve','claim']) then
    raise exception 'retest opens only after the approve/claim tx is verified on-chain';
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

-- Vault audit rows become proof only when the verifier stamps them.
alter table public.vault_events
  add column if not exists verified_at timestamptz;
create unique index if not exists vault_events_tx_action_uidx
  on public.vault_events (tx_hash, action) where tx_hash is not null;

-- The one writer for verified approve/reject/claim transitions.
-- Callable only with the service role (Edge Function). It re-checks the
-- database relationships even though the Edge Function already did, so a
-- verifier bug cannot cross reports/projects/actors silently.
create or replace function public.apply_verified_vault_transition(
  p_report_id uuid,
  p_actor_id uuid,
  p_action text,
  p_tx_hash text,
  p_block_number bigint,
  p_block_hash text,
  p_log_index int,
  p_vault_address text,
  p_onchain_report_id bigint,
  p_actor_wallet text,
  p_researcher_wallet text,
  p_report_hash text,
  p_template_sha256 text,
  p_reason text default '',
  p_expected_status text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r public.reports;
  pr public.projects;
  m text[];
  existing public.chain_tx_verifications;
  already boolean := false;
  moved boolean := false;
  target_status text;
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role'
     and session_user not in ('postgres', 'service_role', 'supabase_admin') then
    raise exception 'only the vault tx verifier can apply a verified transition';
  end if;
  if p_action not in ('approve', 'reject', 'claim') then
    raise exception 'verified action must be approve/reject/claim';
  end if;
  if p_action in ('approve', 'reject')
     and char_length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'a written decision reason is required';
  end if;

  select * into r from public.reports where id = p_report_id for update;
  if not found then raise exception 'report not found'; end if;
  select * into pr from public.projects where id = r.project_id;
  if not found then raise exception 'project not found'; end if;

  if p_action in ('approve', 'reject') then
    if not exists (select 1 from public.project_admins pa
                    where pa.project_id = r.project_id
                      and pa.admin_id = p_actor_id) then
      raise exception 'only a Triager assigned to this project can sync its decision';
    end if;
  elsif r.researcher_id is distinct from p_actor_id then
    raise exception 'only the report owner can sync its claim';
  end if;

  m := regexp_match(coalesce(r.sealed_ask_ref, ''),
    '^vault:(0x[0-9a-fA-F]{40}):id:([0-9]+):tx:(0x[0-9a-fA-F]{64})$');
  if m is null
     or lower(m[1]) <> lower(p_vault_address)
     or lower(pr.vault_address) <> lower(p_vault_address)
     or m[2]::bigint <> p_onchain_report_id then
    raise exception 'verified tx does not match the report sealed reference/project vault';
  end if;

  select * into existing from public.chain_tx_verifications
   where tx_hash = lower(p_tx_hash) and action = p_action;
  if found then
    if existing.report_id <> p_report_id
       or existing.vault_address <> lower(p_vault_address)
       or existing.onchain_report_id <> p_onchain_report_id then
      raise exception 'tx already verified for a different report/action';
    end if;
    already := true;
  else
    select * into existing from public.chain_tx_verifications
     where report_id = p_report_id and action = p_action;
    if found then
      raise exception 'a different tx already verified this report/action';
    end if;
    insert into public.chain_tx_verifications (
      report_id, project_id, action, chain_id, vault_address,
      onchain_report_id, tx_hash, block_number, block_hash, log_index,
      actor_wallet, researcher_wallet, report_hash, template_sha256,
      verified_by)
    values (
      p_report_id, r.project_id, p_action, 97, lower(p_vault_address),
      p_onchain_report_id, lower(p_tx_hash), p_block_number,
      lower(p_block_hash), p_log_index, lower(p_actor_wallet),
      lower(p_researcher_wallet), lower(p_report_hash),
      lower(p_template_sha256), p_actor_id);
  end if;

  target_status := case p_action
    when 'approve' then 'approved'
    when 'reject' then 'rejected'
    else 'claimed' end;

  -- Idempotent retries: the same verified tx may be presented again
  -- after a timeout, or approve may sync after claim already landed.
  if (p_action = 'approve'
        and r.status::text in ('approved','claimed','retesting','resolved'))
     or (p_action = 'reject' and r.status::text = 'rejected')
     or (p_action = 'claim' and r.status::text = 'claimed') then
    moved := false;
  else
    if p_expected_status is not null
       and r.status::text is distinct from p_expected_status then
      raise exception 'stale report: expected %, now % — refresh and retry',
        p_expected_status, r.status::text;
    end if;
    if p_action in ('approve', 'reject')
       and r.status::text not in ('submitted','triaging','needs_info') then
      raise exception 'report is not open for a decision (status %)', r.status;
    end if;
    if p_action = 'claim'
       and r.status::text not in
         ('submitted','triaging','needs_info','approved','retesting','resolved') then
      raise exception 'report cannot sync a claim from status %', r.status;
    end if;
    update public.reports set
      status = target_status::public.report_status,
      approved_tier = null,
      decision_category = case p_action
        when 'approve' then 'valid'
        when 'reject' then 'not_applicable'
        else decision_category end,
      status_reason = case when p_action in ('approve','reject')
        then left(btrim(p_reason), 1000) else status_reason end,
      assigned_to = case when p_action in ('approve','reject')
        then coalesce(assigned_to, p_actor_id) else assigned_to end,
      decided_at = case when p_action in ('approve','reject')
        then coalesce(decided_at, now()) else decided_at end,
      status_changed_at = now(),
      updated_at = now()
    where id = p_report_id;
    moved := true;
  end if;

  if p_action in ('approve', 'reject')
     and not exists (select 1 from public.report_decisions d
                      where d.report_id = p_report_id
                        and d.decision = target_status) then
    insert into public.report_decisions
      (report_id, decided_by, decision, tier, reason)
    values (p_report_id, p_actor_id, target_status, null,
            left(btrim(p_reason), 1000));
  end if;

  insert into public.vault_events
    (project_id, actor_id, action, tx_hash, wallet, verified_at)
  values (r.project_id, p_actor_id, p_action, lower(p_tx_hash),
          lower(p_actor_wallet), now())
  on conflict (tx_hash, action) where tx_hash is not null
  do update set verified_at = coalesce(public.vault_events.verified_at, now())
    where public.vault_events.project_id = excluded.project_id;

  return jsonb_build_object(
    'ok', true,
    'already_verified', already,
    'moved', moved,
    'status', (select status::text from public.reports where id = p_report_id),
    'tx_hash', lower(p_tx_hash));
end $$;
revoke all on function public.apply_verified_vault_transition(
  uuid, uuid, text, text, bigint, text, int, text, bigint, text, text,
  text, text, text, text) from public, anon, authenticated;
grant execute on function public.apply_verified_vault_transition(
  uuid, uuid, text, text, bigint, text, int, text, bigint, text, text,
  text, text, text, text) to service_role;

-- Close the old client-trusted sync paths. Keep the functions as
-- explicit fail-closed stubs so stale clients get a clear error
-- instead of silently minting approved/claimed status or points.
create or replace function public.sync_report_decision(
  p_report_id uuid, p_status text, p_tier int, p_reason text,
  p_expected_status text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  raise exception 'approve/reject sync requires server-side tx verification';
end $$;
revoke all on function public.sync_report_decision(uuid,text,int,text,text)
  from public, anon, authenticated;

create or replace function public.mark_report_claimed(p_report_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  raise exception 'claim sync requires server-side tx verification';
end $$;
revoke all on function public.mark_report_claimed(uuid)
  from public, anon, authenticated;

-- Reputation: flat points only for chain-verified valid reports.
-- Duplicate points only when the original is chain-verified valid,
-- capped at 3 point-earning duplicates per original.
create or replace function public.hunter_leaderboard(p_limit int default 20)
returns table (
  pseudonym text,
  reputation_points bigint,
  reports_valid bigint,
  accepted_ratio numeric
) language sql stable security definer set search_path = public as $$
  with verified as (
    select distinct report_id from public.chain_tx_verifications
     where action in ('approve', 'claim')
  ), verified_reject as (
    select distinct report_id from public.chain_tx_verifications
     where action = 'reject'
  ), dup_ranked as (
    select r.*,
      row_number() over (partition by r.duplicate_of order by r.created_at) as dup_rank,
      exists (select 1 from verified v where v.report_id = r.duplicate_of)
        as original_valid
    from public.reports r where r.status::text = 'duplicate'
  ), scored as (
    select r.researcher_id,
      case when v.report_id is not null then 10 else 0 end as pts,
      (v.report_id is not null) as is_valid,
      (vr.report_id is not null) as is_rejected
    from public.reports r
    left join verified v on v.report_id = r.id
    left join verified_reject vr on vr.report_id = r.id
    where r.status::text <> 'duplicate'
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

-- my_profile reputation: chain-verified valid only, flat points.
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
      'reports_valid', count(*) filter (where verified_valid),
      'reports_duplicate', count(*) filter (where status::text = 'duplicate'),
      'reports_resolved', count(*) filter (where status::text = 'resolved' and verified_valid),
      'reports_rejected', count(*) filter (where status = 'rejected'),
      'reports_claimed', count(*) filter (where status::text = 'claimed' and verified_claim),
      'reports_open', count(*) filter (where status::text in ('submitted', 'triaging', 'needs_info', 'retesting')),
      -- Approved tier is encrypted on-chain and never verified/stored
      -- from the UI, so there is no honest highest-tier aggregate.
      'highest_tier', null,
      'accepted_ratio', case
        when count(*) filter (where verified_valid or verified_reject) = 0 then null
        else round(count(*) filter (where verified_valid)::numeric
             / count(*) filter (where verified_valid or verified_reject), 3)
        end,
      -- Flat, chain-verified only: 10 per verified valid report;
      -- duplicate of a verified original earns 2 (max 3 per original,
      -- enforced in hunter_leaderboard; profile mirrors the cap below).
      'reputation_points', coalesce(sum(
        case when verified_valid then 10
             when status::text = 'duplicate' and duplicate_points then 2
             else 0 end), 0)
    ) into extra
    from (
      select r.*,
        exists (select 1 from public.chain_tx_verifications v
                 where v.report_id = r.id and v.action in ('approve','claim'))
          as verified_valid,
        exists (select 1 from public.chain_tx_verifications v
                 where v.report_id = r.id and v.action = 'claim')
          as verified_claim,
        exists (select 1 from public.chain_tx_verifications v
                 where v.report_id = r.id and v.action = 'reject')
          as verified_reject,
        (r.status::text = 'duplicate'
         and exists (select 1 from public.chain_tx_verifications v
                      where v.report_id = r.duplicate_of
                        and v.action in ('approve','claim'))
         and (select count(*) from public.reports d
               where d.duplicate_of = r.duplicate_of
                 and d.status::text = 'duplicate'
                 and d.created_at <= r.created_at) <= 3)
          as duplicate_points
      from public.reports r where r.researcher_id = me.id
    ) mine;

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


-- Triage tools (same as migration-triage-tools.sql): internal
-- Triager notes, bulk-assign picker, Project Owner approval UI.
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

-- Platform completion batch (same as migration-platform-completion.sql).
-- Platform completion batch (run once in Supabase SQL Editor, after
-- migration-triage-tools.sql and migration-tx-verification.sql).
-- Idempotent: safe to re-run. Also appended to schema.sql.
--
-- Contents:
--   1. project_watchlist — server-side bookmarks, own-row RLS only.
--   2. Public Hunter profile opt-in (bio/skills) + hall_of_fame() +
--      hunter_public_profile(pseudonym). Aggregates are chain-verified
--      only (same scoring as hunter_leaderboard); no email, wallet,
--      amount, tier or report title ever leaves these RPCs.
--   3. Program (Project Owner) global-power tightening — see audit
--      notes in section 3. Owner power is scoped to projects where
--      owner_id = auth.uid(); assigned-Triager and Hunter-own paths
--      are untouched.
--   4. Attachment storage quotas enforced server-side (declared bytes
--      cross-checked against the real storage object when present).
--   5. email_outbox dead-letter + fail RPC + capped exponential
--      backoff; optional pg_cron/pg_net scheduling, guarded.
--   6. Read-only API keys (SHA-256 hash only, plaintext shown once)
--      and project webhooks (secret server-only, HMAC delivery by
--      the platform-api Edge Function).
--   7. 2FA: no backend table needed — Supabase Auth MFA (TOTP) is a
--      frontend enroll/challenge flow; see SUPABASE-SETUP.md.
--
-- Nothing here is live until this file is run in the SQL Editor and
-- the platform-api Edge Function is deployed.

create extension if not exists pgcrypto;

-- ============================================================
-- 1) project_watchlist: own-row only, visible projects only
-- ============================================================
-- A user may watch a project they can already see: public+active,
-- their own project (any status), a project they triage (assigned
-- Triager), or a private project they were invited to. Watching a
-- private project you cannot see is rejected by RLS, so the
-- watchlist cannot be used to probe private program existence
-- (insert fails the same way for missing and invisible projects).
create table if not exists public.project_watchlist (
  user_id uuid not null references public.profiles (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, project_id)
);
create index if not exists project_watchlist_user_idx
  on public.project_watchlist (user_id, created_at desc);

create or replace function public.can_watch_project(pid uuid)
returns boolean language sql stable security definer
set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from public.projects p
     where p.id = pid
       and ((p.status = 'active' and p.visibility = 'public')
            or p.owner_id = auth.uid()
            or public.is_project_admin(pid)
            or (p.status in ('active', 'paused', 'closed')
                and public.is_invited_hunter(pid))))
$$;
revoke all on function public.can_watch_project(uuid) from public, anon;
grant execute on function public.can_watch_project(uuid) to authenticated;

-- Spam guard: at most 200 watched projects per user, serialized per
-- user so parallel inserts cannot all pass the count check.
create or replace function public.guard_watchlist_cap()
returns trigger language plpgsql security definer
set search_path = public as $$
begin
  perform pg_advisory_xact_lock(
    hashtextextended('watchlist:' || new.user_id::text, 31));
  if (select count(*) from public.project_watchlist
       where user_id = new.user_id) >= 200 then
    raise exception 'watchlist limit reached (200 projects)';
  end if;
  new.created_at := now();
  return new;
end $$;
revoke all on function public.guard_watchlist_cap()
  from public, anon, authenticated;
drop trigger if exists guard_watchlist_cap on public.project_watchlist;
create trigger guard_watchlist_cap before insert
  on public.project_watchlist
  for each row execute function public.guard_watchlist_cap();

alter table public.project_watchlist enable row level security;
drop policy if exists project_watchlist_select on public.project_watchlist;
create policy project_watchlist_select on public.project_watchlist
  for select to authenticated
  using (user_id = auth.uid());
drop policy if exists project_watchlist_insert on public.project_watchlist;
create policy project_watchlist_insert on public.project_watchlist
  for insert to authenticated
  with check (user_id = auth.uid()
              and public.can_watch_project(project_id));
drop policy if exists project_watchlist_delete on public.project_watchlist;
create policy project_watchlist_delete on public.project_watchlist
  for delete to authenticated
  using (user_id = auth.uid());
-- No UPDATE policy: a watch row is immutable, unwatch = delete.
revoke all on public.project_watchlist from public, anon;
grant select, insert, delete on public.project_watchlist to authenticated;

-- ============================================================
-- 2) Public Hunter profile (opt-in) + hall of fame
-- ============================================================
-- bio already exists (<= 280). Add skills (<= 10 items, each
-- 1..32 chars) and public_profile opt-in, default FALSE: nobody is
-- publicly profiled until they explicitly turn it on.
alter table public.profiles
  add column if not exists bio text
    check (bio is null or char_length(bio) <= 280),
  add column if not exists skills text[] not null default '{}',
  add column if not exists public_profile boolean not null default false;

create or replace function public.valid_skills(v text[])
returns boolean language sql immutable as $$
  select v is not null
     and coalesce(cardinality(v), 0) <= 10
     and not exists (
       select 1 from unnest(v) s
        where char_length(btrim(s)) not between 1 and 32)
$$;
-- authenticated KEEPS execute: profiles_skills_check is evaluated
-- as the invoking role, so revoking it made every legitimate
-- profile UPDATE (even display_name only) fail 403. Safe to grant:
-- immutable pure validator of its argument, no table access.
revoke all on function public.valid_skills(text[])
  from public, anon;
grant execute on function public.valid_skills(text[])
  to authenticated;

do $$ begin
  alter table public.profiles
    add constraint profiles_skills_check
    check (public.valid_skills(skills));
exception when duplicate_object then null; end $$;

-- Sanitizer shared by the trigger (direct UPDATE path) and the RPC:
-- strip control characters and angle brackets, collapse whitespace.
-- Length/count limits are REJECTED, never silently truncated, so the
-- user sees an honest error instead of a mangled profile.
create or replace function public.sanitize_public_text(v text)
returns text language sql immutable as $$
  select nullif(btrim(regexp_replace(
    regexp_replace(coalesce(v, ''), '[[:cntrl:]<>]', ' ', 'g'),
    '\s+', ' ', 'g')), '')
$$;
revoke all on function public.sanitize_public_text(text)
  from public, anon, authenticated;

create or replace function public.guard_public_profile_fields()
returns trigger language plpgsql security definer
set search_path = public as $$
declare
  cleaned text[];
begin
  new.bio := public.sanitize_public_text(new.bio);
  if new.bio is not null and char_length(new.bio) > 280 then
    raise exception 'bio must be at most 280 characters';
  end if;
  select coalesce(array_agg(s order by ord), '{}')
    into cleaned
    from (
      select distinct on (lower(s)) s, ord
        from (
          select public.sanitize_public_text(x) as s, ord
            from unnest(coalesce(new.skills, '{}'))
              with ordinality as t(x, ord)
           where public.sanitize_public_text(x) is not null
        ) raw
       order by lower(s), ord
    ) dedup;
  if coalesce(cardinality(cleaned), 0) > 10 then
    raise exception 'at most 10 skills';
  end if;
  if exists (select 1 from unnest(cleaned) s
              where char_length(s) > 32) then
    raise exception 'each skill must be at most 32 characters';
  end if;
  new.skills := cleaned;
  new.public_profile := coalesce(new.public_profile, false);
  return new;
end $$;
revoke all on function public.guard_public_profile_fields()
  from public, anon, authenticated;
drop trigger if exists guard_public_profile_fields on public.profiles;
create trigger guard_public_profile_fields
  before insert or update of bio, skills, public_profile
  on public.profiles
  for each row execute function public.guard_public_profile_fields();

-- Own-row column grants: the profile owner may edit these directly
-- (RLS profiles_select/update_own + the guard trigger still apply),
-- or use the RPC below for one validated round-trip.
grant update (skills, public_profile) on public.profiles to authenticated;

create or replace function public.update_my_public_profile(
  p_bio text, p_skills text[], p_public_profile boolean)
returns table (bio text, skills text[], public_profile boolean)
language plpgsql security definer set search_path = public as $$
declare
  row public.profiles;
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;
  update public.profiles p
     set bio = p_bio,
         skills = coalesce(p_skills, '{}'),
         public_profile = coalesce(p_public_profile, false)
   where p.id = auth.uid()
  returning p.* into row;
  if not found then raise exception 'profile not found'; end if;
  return query select row.bio, row.skills, row.public_profile;
end $$;
revoke all on function public.update_my_public_profile(text, text[], boolean)
  from public, anon;
grant execute on function public.update_my_public_profile(text, text[], boolean)
  to authenticated;

-- Hall of fame = the existing chain-verified leaderboard, wider cap.
-- hunter_leaderboard() already counts ONLY chain_tx_verifications
-- approve/claim rows (flat 10 pts, duplicate-of-verified 2 pts,
-- capped 3 per original) and returns pseudonym + aggregates only.
create or replace function public.hall_of_fame(p_limit int default 50)
returns table (
  pseudonym text,
  reputation_points bigint,
  reports_valid bigint,
  accepted_ratio numeric
) language sql stable security definer set search_path = public as $$
  select * from public.hunter_leaderboard(
    least(greatest(coalesce(p_limit, 50), 1), 100))
$$;
revoke all on function public.hall_of_fame(int) from public;
grant execute on function public.hall_of_fame(int) to anon, authenticated;

-- One Hunter's public profile by pseudonym. bio/skills are returned
-- ONLY when that Hunter opted in (public_profile = true); a Hunter
-- who did not opt in is indistinguishable from a missing pseudonym.
-- Pseudonyms are not unique, so this returns one row per matching
-- opted-in Hunter. Stats use the same chain-verified scoring as
-- hunter_leaderboard(), computed for the matched profile(s) so a
-- Hunter ranked below the leaderboard cap still resolves.
create or replace function public.hunter_public_profile(p_pseudonym text)
returns table (
  pseudonym text,
  bio text,
  skills text[],
  reputation_points bigint,
  reports_valid bigint,
  accepted_ratio numeric
) language sql stable security definer set search_path = public as $$
  with matched as (
    select p.id, nullif(btrim(p.display_name), '') as pseudonym,
           p.bio, p.skills
      from public.profiles p
     where p.role = 'researcher'
       and p.public_profile is true
       and p_pseudonym is not null
       and lower(btrim(p.display_name)) = lower(btrim(p_pseudonym))
  ), scored as (
    select r.researcher_id,
      case
        when exists (select 1 from public.chain_tx_verifications v
                      where v.report_id = r.id
                        and v.action in ('approve', 'claim')) then 10
        when r.status::text = 'duplicate'
             and exists (select 1 from public.chain_tx_verifications v
                          where v.report_id = r.duplicate_of
                            and v.action in ('approve', 'claim'))
             and (select count(*) from public.reports d
                   where d.duplicate_of = r.duplicate_of
                     and d.status::text = 'duplicate'
                     and d.created_at <= r.created_at) <= 3 then 2
        else 0 end as pts,
      exists (select 1 from public.chain_tx_verifications v
               where v.report_id = r.id
                 and v.action in ('approve', 'claim')) as is_valid,
      exists (select 1 from public.chain_tx_verifications v
               where v.report_id = r.id
                 and v.action = 'reject') as is_rejected
      from public.reports r
      join matched m on m.id = r.researcher_id
  )
  select m.pseudonym, m.bio, m.skills,
    coalesce(sum(s.pts), 0)::bigint,
    count(*) filter (where s.is_valid)::bigint,
    case when count(*) filter (where s.is_valid or s.is_rejected) = 0
         then null
         else round(count(*) filter (where s.is_valid)::numeric
              / count(*) filter (where s.is_valid or s.is_rejected), 3)
    end
    from matched m
    left join scored s on s.researcher_id = m.id
   group by m.id, m.pseudonym, m.bio, m.skills
   order by 4 desc, 5 desc
   limit 10
$$;
revoke all on function public.hunter_public_profile(text) from public;
grant execute on function public.hunter_public_profile(text)
  to anon, authenticated;

-- ============================================================
-- 3) Program (Project Owner) global-power audit + tightening
-- ============================================================
-- AUDIT (schema.sql before this migration):
-- Already project-scoped, left untouched:
--   * projects_insert/update: owner_id = auth.uid() + approved.
--   * reports_select via can_access_report: researcher, project
--     owner (owns_project), or assigned Triager only.
--   * project_admins / project_hunters manage: owns_project only.
--   * owner_dashboard() / my_profile() Program branch: every query
--     filters pr.owner_id = auth.uid().
--   * set_project_submissions(), possible_duplicate_reports():
--     owns_project / assigned Triager only.
-- Global (any approved Program, even with no project, over ALL
-- users/projects) — tightened below:
--   a. list_hunters() returned EVERY Hunter's email to any Owner.
--      Now: only Hunters already connected to the caller's OWN
--      projects (invited or submitted there). Inviting a brand-new
--      Hunter no longer needs email enumeration:
--      invite_hunter_to_project(project, pseudonym) resolves an
--      exact pseudonym server-side for the project owner only.
--   b. list_admins() returned EVERY Triager's email. Now: only
--      Triagers assigned to the caller's OWN projects. The assign
--      picker uses list_assignable_triagers_for_project(project),
--      which returns id + pseudonym only (no email) and requires
--      owns_project.
--   c. role_audit_select let any Owner read every role decision.
--      Now: only decisions the caller made or that target them.
--   d. Role decisions (approve/reject/revoke Triager, approve/
--      reject Owner) are platform governance, not project data;
--      they stay available to approved Owners (product design:
--      Owners vet Triagers/Owners, first Owner bootstrapped in
--      SQL) BUT now require the caller to actually own at least
--      one project, and the pending-request lists no longer expose
--      requester emails (pseudonym + request time only; the email
--      column is kept for response-shape compatibility and is
--      always null). Assigned-Triager powers and Hunter-own paths
--      do not depend on any of these RPCs and are unchanged.

create or replace function public.owns_any_project()
returns boolean language sql stable security definer
set search_path = public as $$
  select public.is_approved_program() and exists (
    select 1 from public.projects where owner_id = auth.uid())
$$;
revoke all on function public.owns_any_project() from public, anon;
grant execute on function public.owns_any_project() to authenticated;

-- (a) Hunters connected to my own projects only.
create or replace function public.list_hunters()
returns table (id uuid, email text, display_name text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_approved_program() then
    raise exception 'only an approved Project Owner can list Hunters';
  end if;
  return query
    select p.id, p.email, p.display_name
      from public.profiles p
     where p.role = 'researcher'
       and (exists (select 1 from public.project_hunters ph
                     join public.projects pr on pr.id = ph.project_id
                    where ph.hunter_id = p.id
                      and pr.owner_id = auth.uid())
            or exists (select 1 from public.reports r
                        join public.projects pr on pr.id = r.project_id
                       where r.researcher_id = p.id
                         and pr.owner_id = auth.uid()))
     order by p.email asc nulls last;
end $$;
revoke all on function public.list_hunters() from public, anon;
grant execute on function public.list_hunters() to authenticated;

-- Invite by exact pseudonym: owner-only, no email enumeration.
-- Ambiguous pseudonym (two Hunters, same name) fails closed.
create or replace function public.invite_hunter_to_project(
  p_project_id uuid, p_pseudonym text)
returns uuid language plpgsql security definer
set search_path = public as $$
declare
  matches uuid[];
begin
  if not public.owns_project(p_project_id) then
    raise exception 'only the Project Owner of this project can invite Hunters';
  end if;
  select array_agg(p.id) into matches
    from public.profiles p
   where p.role = 'researcher'
     and lower(btrim(p.display_name)) = lower(btrim(coalesce(p_pseudonym, '')));
  if matches is null or cardinality(matches) = 0 then
    raise exception 'no Hunter with that pseudonym';
  end if;
  if cardinality(matches) > 1 then
    raise exception 'pseudonym is ambiguous — ask the Hunter to pick a unique pseudonym';
  end if;
  insert into public.project_hunters (project_id, hunter_id, invited_by)
  values (p_project_id, matches[1], auth.uid())
  on conflict (project_id, hunter_id) do nothing;
  return matches[1];
end $$;
revoke all on function public.invite_hunter_to_project(uuid, text)
  from public, anon;
grant execute on function public.invite_hunter_to_project(uuid, text)
  to authenticated;

-- (b) Triagers assigned to my own projects only.
create or replace function public.list_admins()
returns table (id uuid, email text, display_name text,
               role_decided_by uuid, role_decided_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_approved_program() then
    raise exception 'only an approved Program can list Admins';
  end if;
  return query
    select p.id, p.email, p.display_name,
           p.role_decided_by, p.role_decided_at
      from public.profiles p
     where p.role = 'admin' and p.role_status = 'approved'
       and exists (select 1 from public.project_admins pa
                    join public.projects pr on pr.id = pa.project_id
                   where pa.admin_id = p.id
                     and pr.owner_id = auth.uid())
     order by p.email asc nulls last;
end $$;
revoke all on function public.list_admins() from public, anon;
grant execute on function public.list_admins() to authenticated;

-- Assign picker for ONE of my projects: pseudonyms only, no email.
create or replace function public.list_assignable_triagers_for_project(
  p_project_id uuid)
returns table (id uuid, display_name text, assigned boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.owns_project(p_project_id) then
    raise exception 'only the Project Owner of this project can list assignable Triagers';
  end if;
  return query
    select p.id, p.display_name,
           exists (select 1 from public.project_admins pa
                    where pa.project_id = p_project_id
                      and pa.admin_id = p.id)
      from public.profiles p
     where p.role = 'admin' and p.role_status = 'approved'
     order by p.display_name asc nulls last;
end $$;
revoke all on function public.list_assignable_triagers_for_project(uuid)
  from public, anon;
grant execute on function public.list_assignable_triagers_for_project(uuid)
  to authenticated;

-- (c) Role audit: own decisions / decisions about me only.
drop policy if exists role_audit_select on public.role_audit;
create policy role_audit_select on public.role_audit
  for select to authenticated
  using (decided_by = auth.uid() or target_id = auth.uid());

-- (d) Pending lists: no requester emails; caller must own a project.
create or replace function public.list_pending_admin_requests()
returns table (id uuid, email text, display_name text,
               role_requested_at timestamptz, expired boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.owns_any_project() then
    raise exception 'only an approved Project Owner with a project can list Admin requests';
  end if;
  return query
    select p.id, null::text, p.display_name, p.role_requested_at,
           p.role_requested_at < now() - interval '14 days'
      from public.profiles p
     where p.role = 'researcher' and p.requested_role = 'admin'
       and p.role_status = 'pending'
     order by p.role_requested_at asc;
end $$;
revoke all on function public.list_pending_admin_requests() from public, anon;
grant execute on function public.list_pending_admin_requests() to authenticated;

create or replace function public.list_pending_program_requests()
returns table (id uuid, email text, display_name text,
               role_requested_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.owns_any_project() then
    raise exception 'only an approved Project Owner with a project can list Project Owner requests';
  end if;
  return query
    select p.id, null::text, p.display_name, p.role_requested_at
      from public.profiles p
     where p.role = 'researcher' and p.requested_role = 'program'
       and p.role_status = 'pending'
       and p.id <> auth.uid()
     order by p.role_requested_at asc;
end $$;
revoke all on function public.list_pending_program_requests() from public, anon;
grant execute on function public.list_pending_program_requests() to authenticated;

-- Role decisions additionally require owning a project. Transition
-- rules, self-decision ban, expiry and role_audit logging are
-- unchanged from migration-program-adds-admin / triage-tools.
create or replace function public.decide_admin_request(
  target uuid, approve boolean)
returns public.profiles
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := auth.uid();
  tgt public.profiles;
begin
  if actor is null or not public.owns_any_project() then
    raise exception 'only an approved Project Owner with a project can decide Admin requests';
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
    role = case when approve then 'admin'::public.app_role
                else 'researcher'::public.app_role end,
    requested_role = case when approve then 'admin'::public.app_role
                          else 'researcher'::public.app_role end,
    role_status = 'approved',
    role_decided_by = actor,
    role_decided_at = now()
  where id = target
  returning * into tgt;
  insert into public.role_audit
    (target_id, requested_role, decision, decided_by)
  values (target, 'admin',
          case when approve then 'approved' else 'rejected' end, actor);
  return tgt;
end $$;
revoke all on function public.decide_admin_request(uuid, boolean)
  from public, anon, authenticated;

create or replace function public.revoke_admin(target uuid)
returns public.profiles
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := auth.uid();
  tgt public.profiles;
begin
  if actor is null or not public.owns_any_project() then
    raise exception 'only an approved Project Owner with a project can revoke an Admin';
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
    role_status = 'approved', role_decided_by = actor,
    role_decided_at = now()
  where id = target
  returning * into tgt;
  insert into public.role_audit
    (target_id, requested_role, decision, decided_by)
  values (target, 'admin', 'revoked', actor);
  return tgt;
end $$;
revoke all on function public.revoke_admin(uuid) from public, anon;
grant execute on function public.revoke_admin(uuid) to authenticated;

create or replace function public.decide_program_request(
  target uuid, approve boolean)
returns public.profiles
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := auth.uid();
  tgt public.profiles;
begin
  if actor is null or not public.owns_any_project() then
    raise exception 'only an approved Project Owner with a project can decide Project Owner requests';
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
    role = case when approve then 'program'::public.app_role
                else 'researcher'::public.app_role end,
    requested_role = case when approve then 'program'::public.app_role
                          else 'researcher'::public.app_role end,
    role_status = 'approved',
    role_decided_by = actor,
    role_decided_at = now()
  where id = target
  returning * into tgt;
  insert into public.role_audit
    (target_id, requested_role, decision, decided_by)
  values (target, 'program',
          case when approve then 'approved' else 'rejected' end, actor);
  return tgt;
end $$;
revoke all on function public.decide_program_request(uuid, boolean)
  from public, anon, authenticated;

-- ============================================================
-- 4) Attachment storage quotas (server-side)
-- ============================================================
-- Caps (bytes): per file 10 MiB (bucket file_size_limit already
-- enforces this in Storage), per report 10 files AND 50 MiB total,
-- per project 500 MiB total, per uploader 250 MiB total. The
-- metadata row is inserted after the object upload, so when the
-- storage object exists its real size wins over the client-declared
-- size_bytes (a client cannot under-declare to dodge the quota).
-- Advisory locks are always taken report -> project -> uploader,
-- so concurrent inserts serialize without deadlock ordering risk.
create index if not exists report_attachments_uploader_idx
  on public.report_attachments (uploader_id);

create or replace function public.guard_attachment_count()
returns trigger language plpgsql security definer
set search_path = public as $$
declare
  pid uuid;
  actual_bytes bigint;
  report_files bigint;
  report_bytes bigint;
  project_bytes bigint;
  uploader_bytes bigint;
begin
  if new.storage_path not like new.report_id::text || '/%'
     or new.storage_path like '%..%' then
    raise exception 'storage_path must start with the report id folder';
  end if;
  if new.size_bytes is null or new.size_bytes <= 0
     or new.size_bytes > 10485760 then
    raise exception 'attachment must be between 1 byte and 10 MB';
  end if;
  select project_id into pid from public.reports where id = new.report_id;
  -- Real object size, when the upload already landed in Storage.
  select nullif(o.metadata ->> 'size', '')::bigint into actual_bytes
    from storage.objects o
   where o.bucket_id = 'report-attachments'
     and o.name = new.storage_path
   limit 1;
  if actual_bytes is not null then
    if actual_bytes <= 0 or actual_bytes > 10485760 then
      raise exception 'attachment must be between 1 byte and 10 MB';
    end if;
    new.size_bytes := actual_bytes;
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended(new.report_id::text, 23));
  if pid is not null then
    perform pg_advisory_xact_lock(
      hashtextextended('attach-project:' || pid::text, 23));
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('attach-uploader:' || new.uploader_id::text, 23));
  select count(*), coalesce(sum(size_bytes), 0)
    into report_files, report_bytes
    from public.report_attachments where report_id = new.report_id;
  if report_files >= 10 then
    raise exception 'attachment limit reached for this report (10 files)';
  end if;
  if report_bytes + new.size_bytes > 52428800 then
    raise exception 'attachment storage limit reached for this report (50 MB total)';
  end if;
  if pid is not null then
    select coalesce(sum(a.size_bytes), 0) into project_bytes
      from public.report_attachments a
      join public.reports r on r.id = a.report_id
     where r.project_id = pid;
    if project_bytes + new.size_bytes > 524288000 then
      raise exception 'attachment storage limit reached for this project (500 MB total)';
    end if;
  end if;
  select coalesce(sum(size_bytes), 0) into uploader_bytes
    from public.report_attachments where uploader_id = new.uploader_id;
  if uploader_bytes + new.size_bytes > 262144000 then
    raise exception 'attachment storage limit reached for your account (250 MB total)';
  end if;
  return new;
end $$;
revoke all on function public.guard_attachment_count()
  from public, anon, authenticated;
drop trigger if exists guard_attachment_count on public.report_attachments;
create trigger guard_attachment_count before insert
  on public.report_attachments
  for each row execute function public.guard_attachment_count();

-- ============================================================
-- 5) email_outbox: dead-letter + capped exponential backoff
-- ============================================================
-- attempts / next_attempt_at / last_error / claimed_at already
-- exist. This adds an explicit dead_letter terminal state (instead
-- of overloading 'failed'), max_attempts, dead_letter_at, a
-- dedicated fail RPC, and backoff 5m -> 10m -> 20m -> 40m capped
-- at 6 hours. All claim/fail/complete/requeue RPCs are
-- service-role only; clients have no grant on the table at all.
alter table public.email_outbox
  add column if not exists max_attempts int not null default 5
    check (max_attempts between 1 and 10),
  add column if not exists dead_letter_at timestamptz;
alter table public.email_outbox
  drop constraint if exists email_outbox_status_check;
alter table public.email_outbox
  add constraint email_outbox_status_check
  check (status in ('pending', 'sending', 'sent', 'failed',
                    'skipped', 'dead_letter'));
update public.email_outbox
   set status = 'dead_letter',
       dead_letter_at = coalesce(dead_letter_at, now())
 where status = 'failed' and attempts >= max_attempts;
create index if not exists email_outbox_dead_letter_idx
  on public.email_outbox (status, dead_letter_at)
  where status = 'dead_letter';

create or replace function public.claim_email_outbox(p_limit int default 20)
returns setof public.email_outbox
language plpgsql security definer set search_path = public as $$
begin
  -- Died on the final claim: dead-letter, never reclaimable.
  update public.email_outbox
     set status = 'dead_letter', dead_letter_at = now(),
         last_error = coalesce(last_error, 'claim expired on final attempt')
   where status = 'sending' and attempts >= max_attempts
     and (claimed_at is null
          or claimed_at < now() - interval '10 minutes');
  return query
  update public.email_outbox o
     set status = 'sending', attempts = o.attempts + 1,
         claimed_at = now()
   where o.id in (
     select id from public.email_outbox
      where ((status in ('pending', 'failed')
              and next_attempt_at <= now())
             or (status = 'sending'
                 and (claimed_at is null
                      or claimed_at < now() - interval '10 minutes')))
        and attempts < max_attempts
      order by created_at
      limit greatest(1, least(coalesce(p_limit, 20), 50))
      for update skip locked)
  returning o.*;
end $$;
revoke all on function public.claim_email_outbox(int)
  from public, anon, authenticated;
grant execute on function public.claim_email_outbox(int) to service_role;

create or replace function public.fail_email_outbox(
  p_id uuid, p_error text default null)
returns text language plpgsql security definer
set search_path = public as $$
declare
  row public.email_outbox;
  new_status text;
begin
  select * into row from public.email_outbox where id = p_id for update;
  if not found then raise exception 'email outbox row not found'; end if;
  if row.status in ('sent', 'skipped', 'dead_letter') then
    return row.status;
  end if;
  new_status := case when row.attempts >= row.max_attempts
                     then 'dead_letter' else 'pending' end;
  update public.email_outbox
     set status = new_status,
         dead_letter_at = case when new_status = 'dead_letter'
                               then now() else dead_letter_at end,
         next_attempt_at = now() + least(
           interval '6 hours',
           interval '5 minutes'
             * power(2, greatest(row.attempts - 1, 0))::int),
         last_error = left(coalesce(p_error, 'send failed'), 500),
         claimed_at = null
   where id = p_id;
  return new_status;
end $$;
revoke all on function public.fail_email_outbox(uuid, text)
  from public, anon, authenticated;
grant execute on function public.fail_email_outbox(uuid, text)
  to service_role;

-- complete_email_outbox keeps its existing signature (the deployed
-- chat-email-notifications function calls it); the failure path now
-- shares the dead-letter/backoff logic above.
create or replace function public.complete_email_outbox(
  p_id uuid, p_sent boolean, p_error text default null)
returns void language plpgsql security definer
set search_path = public as $$
begin
  if p_sent then
    update public.email_outbox
       set status = 'sent', sent_at = now(), last_error = null,
           claimed_at = null
     where id = p_id and status <> 'dead_letter';
  else
    perform public.fail_email_outbox(p_id, p_error);
  end if;
end $$;
revoke all on function public.complete_email_outbox(uuid, boolean, text)
  from public, anon, authenticated;
grant execute on function public.complete_email_outbox(uuid, boolean, text)
  to service_role;

-- Manual operator requeue of a dead letter (service role / SQL only).
create or replace function public.requeue_dead_letter_email(p_id uuid)
returns boolean language plpgsql security definer
set search_path = public as $$
begin
  update public.email_outbox
     set status = 'pending', attempts = 0, next_attempt_at = now(),
         dead_letter_at = null, claimed_at = null
   where id = p_id and status = 'dead_letter';
  return found;
end $$;
revoke all on function public.requeue_dead_letter_email(uuid)
  from public, anon, authenticated;
grant execute on function public.requeue_dead_letter_email(uuid)
  to service_role;

-- Optional in-database scheduling. Guarded: only when pg_cron AND
-- pg_net are available AND the operator configured the function URL
-- + cron secret via database settings (never hardcode the secret in
-- this file):
--   alter database postgres set app.email_cron_url =
--     'https://<ref>.supabase.co/functions/v1/chat-email-notifications';
--   alter database postgres set app.cron_secret = '<CRON_SECRET>';
-- then re-run this migration. Otherwise this block is a no-op and
-- the fallback in SUPABASE-SETUP.md applies (Dashboard Cron /
-- external cron hitting the Edge Function, Database Webhook for
-- immediate delivery).
do $$
declare
  cron_url text := nullif(current_setting('app.email_cron_url', true), '');
  cron_secret text := nullif(current_setting('app.cron_secret', true), '');
begin
  if cron_url is null or cron_secret is null then
    raise notice 'email cron skipped: app.email_cron_url/app.cron_secret not set (see SUPABASE-SETUP.md fallback)';
    return;
  end if;
  if not exists (select 1 from pg_available_extensions
                  where name = 'pg_cron')
     or not exists (select 1 from pg_available_extensions
                     where name = 'pg_net') then
    raise notice 'email cron skipped: pg_cron/pg_net not available (see SUPABASE-SETUP.md fallback)';
    return;
  end if;
  execute 'create extension if not exists pg_cron';
  execute 'create extension if not exists pg_net';
  if exists (select 1 from cron.job
              where jobname = 'sealedscope-email-outbox') then
    perform cron.unschedule('sealedscope-email-outbox');
  end if;
  perform cron.schedule(
    'sealedscope-email-outbox', '*/5 * * * *',
    format(
      'select net.http_post(url := %L, '
      || 'headers := jsonb_build_object(''Authorization'', %L, '
      || '''Content-Type'', ''application/json''), '
      || 'body := ''{}''::jsonb)',
      cron_url, 'Bearer ' || cron_secret));
exception when others then
  raise notice 'email cron setup skipped: %', sqlerrm;
end $$;

-- ============================================================
-- 6) Read-only API keys + project webhooks
-- ============================================================
-- API keys: only the SHA-256 hash is stored; the plaintext is
-- returned exactly once by create_api_key() and can never be read
-- back (the table has no client grant/policy at all — list/revoke
-- go through own-row RPCs that never expose the hash). Scopes are
-- read-only by construction; there is no write scope to grant.
create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  key_prefix text not null check (char_length(key_prefix) between 8 and 32),
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  scopes text[] not null default array['projects:read']
    check (cardinality(scopes) between 1 and 3
           and scopes <@ array['projects:read', 'leaderboard:read',
                               'reports:read']::text[]),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '90 days'
    check (expires_at > created_at),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists api_keys_owner_idx
  on public.api_keys (owner_id, created_at desc);
alter table public.api_keys enable row level security;
revoke all on public.api_keys from public, anon, authenticated;

create or replace function public.create_api_key(
  p_name text,
  p_scopes text[] default array['projects:read'],
  p_expires_days int default 90)
returns table (id uuid, api_key text, key_prefix text,
               scopes text[], expires_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare
  plain text;
  row public.api_keys;
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;
  if char_length(btrim(coalesce(p_name, ''))) not between 1 and 80 then
    raise exception 'api key name must be 1-80 characters';
  end if;
  if p_scopes is null or cardinality(p_scopes) not between 1 and 3
     or not (p_scopes <@ array['projects:read', 'leaderboard:read',
                               'reports:read']::text[]) then
    raise exception 'scopes must be a non-empty subset of projects:read, leaderboard:read, reports:read';
  end if;
  if coalesce(p_expires_days, 90) not between 1 and 365 then
    raise exception 'expiry must be 1-365 days';
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('api-keys:' || auth.uid()::text, 37));
  if (select count(*) from public.api_keys k
       where k.owner_id = auth.uid() and k.revoked_at is null
         and k.expires_at > now()) >= 10 then
    raise exception 'api key limit reached (10 active keys) — revoke one first';
  end if;
  plain := 'ss_live_' || encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.api_keys
    (owner_id, name, key_prefix, key_hash, scopes, expires_at)
  values (
    auth.uid(), btrim(p_name), left(plain, 16),
    encode(sha256(convert_to(plain, 'UTF8')), 'hex'),
    p_scopes, now() + make_interval(days => p_expires_days))
  returning * into row;
  -- Plaintext leaves the database exactly once, in this response.
  return query select row.id, plain, row.key_prefix,
                      row.scopes, row.expires_at;
end $$;
revoke all on function public.create_api_key(text, text[], int)
  from public, anon;
grant execute on function public.create_api_key(text, text[], int)
  to authenticated;

create or replace function public.list_my_api_keys()
returns table (id uuid, name text, key_prefix text, scopes text[],
               created_at timestamptz, expires_at timestamptz,
               last_used_at timestamptz, revoked_at timestamptz)
language sql stable security definer set search_path = public as $$
  select k.id, k.name, k.key_prefix, k.scopes, k.created_at,
         k.expires_at, k.last_used_at, k.revoked_at
    from public.api_keys k
   where k.owner_id = auth.uid()
   order by k.created_at desc
$$;
revoke all on function public.list_my_api_keys() from public, anon;
grant execute on function public.list_my_api_keys() to authenticated;

create or replace function public.revoke_api_key(p_id uuid)
returns boolean language plpgsql security definer
set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;
  update public.api_keys set revoked_at = now()
   where id = p_id and owner_id = auth.uid() and revoked_at is null;
  return found;
end $$;
revoke all on function public.revoke_api_key(uuid) from public, anon;
grant execute on function public.revoke_api_key(uuid) to authenticated;

-- Service-role only: the platform-api Edge Function verifies the
-- presented key here. Expired/revoked keys fail closed.
create or replace function public.verify_api_key(p_key text)
returns table (key_id uuid, owner_id uuid, scopes text[])
language plpgsql security definer set search_path = public as $$
declare
  row public.api_keys;
begin
  if p_key is null or p_key !~ '^ss_live_[0-9a-f]{64}$' then
    return;
  end if;
  select * into row from public.api_keys
   where key_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex');
  if not found or row.revoked_at is not null
     or row.expires_at <= now() then
    return;
  end if;
  if row.last_used_at is null
     or row.last_used_at < now() - interval '1 minute' then
    update public.api_keys set last_used_at = now() where id = row.id;
  end if;
  return query select row.id, row.owner_id, row.scopes;
end $$;
revoke all on function public.verify_api_key(text)
  from public, anon, authenticated;
grant execute on function public.verify_api_key(text) to service_role;

-- Webhooks: subscription belongs to a project the caller owns.
-- The HMAC secret must be retrievable by the delivery worker, so
-- it is stored server-side only: the table has NO client grant or
-- policy, list RPCs never return it, and it is shown exactly once
-- by create_webhook_subscription() so the receiver can verify
-- signatures. Payloads carry ids/status only — never report title,
-- chat text, email, wallet, tier or amounts.
create table if not exists public.webhook_subscriptions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  url text not null check (url ~ '^https://[^[:space:]]+$'
                           and char_length(url) <= 2048),
  secret text not null check (secret ~ '^whsec_[0-9a-f]{64}$'),
  events text[] not null
    check (cardinality(events) between 1 and 3
           and events <@ array['report_submitted',
                               'report_status_changed',
                               'message']::text[]),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists webhook_subscriptions_project_idx
  on public.webhook_subscriptions (project_id) where is_active;
alter table public.webhook_subscriptions enable row level security;
revoke all on public.webhook_subscriptions from public, anon, authenticated;

create or replace function public.create_webhook_subscription(
  p_project_id uuid, p_url text, p_events text[])
returns table (id uuid, secret text, url text, events text[])
language plpgsql security definer set search_path = public as $$
declare
  row public.webhook_subscriptions;
begin
  if not public.owns_project(p_project_id) then
    raise exception 'only the Project Owner of this project can add webhooks';
  end if;
  if p_url is null or p_url !~ '^https://[^[:space:]]+$'
     or char_length(p_url) > 2048 then
    raise exception 'webhook url must be an https URL';
  end if;
  if p_events is null or cardinality(p_events) not between 1 and 3
     or not (p_events <@ array['report_submitted',
                               'report_status_changed',
                               'message']::text[]) then
    raise exception 'events must be a non-empty subset of report_submitted, report_status_changed, message';
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('webhooks:' || p_project_id::text, 41));
  if (select count(*) from public.webhook_subscriptions
       where project_id = p_project_id and is_active) >= 5 then
    raise exception 'webhook limit reached for this project (5)';
  end if;
  insert into public.webhook_subscriptions
    (owner_id, project_id, url, secret, events)
  values (auth.uid(), p_project_id, p_url,
          'whsec_' || encode(extensions.gen_random_bytes(32), 'hex'), p_events)
  returning * into row;
  return query select row.id, row.secret, row.url, row.events;
end $$;
revoke all on function public.create_webhook_subscription(uuid, text, text[])
  from public, anon;
grant execute on function public.create_webhook_subscription(uuid, text, text[])
  to authenticated;

create or replace function public.list_my_webhook_subscriptions()
returns table (id uuid, project_id uuid, url text, events text[],
               is_active boolean, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select w.id, w.project_id, w.url, w.events, w.is_active, w.created_at
    from public.webhook_subscriptions w
   where w.owner_id = auth.uid()
   order by w.created_at desc
$$;
revoke all on function public.list_my_webhook_subscriptions()
  from public, anon;
grant execute on function public.list_my_webhook_subscriptions()
  to authenticated;

create or replace function public.delete_webhook_subscription(p_id uuid)
returns boolean language plpgsql security definer
set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;
  update public.webhook_subscriptions set is_active = false
   where id = p_id and owner_id = auth.uid() and is_active;
  return found;
end $$;
revoke all on function public.delete_webhook_subscription(uuid)
  from public, anon;
grant execute on function public.delete_webhook_subscription(uuid)
  to authenticated;

-- Webhook delivery outbox: same retry shape as email_outbox.
create table if not exists public.webhook_outbox (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null
    references public.webhook_subscriptions (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  event_type text not null check (event_type in
    ('report_submitted', 'report_status_changed', 'message')),
  payload jsonb not null,
  dedupe_key text not null unique,
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'sent', 'failed',
                      'dead_letter')),
  attempts int not null default 0 check (attempts >= 0),
  max_attempts int not null default 5 check (max_attempts between 1 and 10),
  next_attempt_at timestamptz not null default now(),
  last_error text check (last_error is null
                         or char_length(last_error) <= 500),
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  dead_letter_at timestamptz
);
create index if not exists webhook_outbox_due_idx
  on public.webhook_outbox (status, next_attempt_at, created_at);
alter table public.webhook_outbox enable row level security;
revoke all on public.webhook_outbox from public, anon, authenticated;

-- Enqueue minimal events. Payload: event, project slug, report id,
-- status, timestamp. Nothing sealed, nothing identifying beyond ids
-- the project owner already controls.
create or replace function public.enqueue_webhook_event(
  p_project_id uuid, p_event text, p_report_id uuid,
  p_status text, p_dedupe text)
returns void language plpgsql security definer
set search_path = public as $$
declare
  slug text;
begin
  if p_project_id is null then return; end if;
  select p.slug into slug from public.projects p where p.id = p_project_id;
  insert into public.webhook_outbox
    (subscription_id, project_id, event_type, payload, dedupe_key)
  select ws.id, p_project_id, p_event,
         jsonb_build_object(
           'event', p_event,
           'project_slug', slug,
           'report_id', p_report_id,
           'status', p_status,
           'occurred_at', now()),
         ws.id::text || ':' || p_dedupe
    from public.webhook_subscriptions ws
   where ws.project_id = p_project_id
     and ws.is_active
     and p_event = any(ws.events)
  on conflict (dedupe_key) do nothing;
end $$;
revoke all on function public.enqueue_webhook_event(uuid, text, uuid, text, text)
  from public, anon, authenticated;

create or replace function public.webhook_on_report()
returns trigger language plpgsql security definer
set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform public.enqueue_webhook_event(
      new.project_id, 'report_submitted', new.id, new.status::text,
      'report:' || new.id::text || ':submitted');
  elsif new.status is distinct from old.status then
    perform public.enqueue_webhook_event(
      new.project_id, 'report_status_changed', new.id, new.status::text,
      'report:' || new.id::text || ':' || new.status::text || ':'
        || coalesce(new.updated_at, now())::text);
  end if;
  return new;
end $$;
revoke all on function public.webhook_on_report()
  from public, anon, authenticated;
drop trigger if exists webhook_on_report on public.reports;
create trigger webhook_on_report after insert or update of status
  on public.reports
  for each row execute function public.webhook_on_report();

create or replace function public.webhook_on_message()
returns trigger language plpgsql security definer
set search_path = public as $$
declare
  pid uuid;
begin
  select project_id into pid from public.reports where id = new.report_id;
  perform public.enqueue_webhook_event(
    pid, 'message', new.report_id, null,
    'message:' || new.id::text);
  return new;
end $$;
revoke all on function public.webhook_on_message()
  from public, anon, authenticated;
drop trigger if exists webhook_on_message on public.messages;
create trigger webhook_on_message after insert on public.messages
  for each row execute function public.webhook_on_message();

-- Delivery claim/fail/complete: service-role only. Claim returns
-- the subscription url + secret to the delivery worker only.
create or replace function public.claim_webhook_outbox(p_limit int default 20)
returns table (id uuid, url text, secret text, event_type text,
               payload jsonb, attempts int)
language plpgsql security definer set search_path = public as $$
begin
  update public.webhook_outbox
     set status = 'dead_letter', dead_letter_at = now(),
         last_error = coalesce(last_error, 'claim expired on final attempt')
   where status = 'sending' and attempts >= max_attempts
     and (claimed_at is null
          or claimed_at < now() - interval '10 minutes');
  return query
  with claimed as (
    update public.webhook_outbox o
       set status = 'sending', attempts = o.attempts + 1,
           claimed_at = now()
     where o.id in (
       select w.id from public.webhook_outbox w
        where ((w.status in ('pending', 'failed')
                and w.next_attempt_at <= now())
               or (w.status = 'sending'
                   and (w.claimed_at is null
                        or w.claimed_at < now() - interval '10 minutes')))
          and w.attempts < w.max_attempts
          and exists (select 1 from public.webhook_subscriptions ws
                       where ws.id = w.subscription_id and ws.is_active)
        order by w.created_at
        limit greatest(1, least(coalesce(p_limit, 20), 50))
        for update skip locked)
    returning o.id, o.subscription_id, o.event_type, o.payload, o.attempts)
  select c.id, ws.url, ws.secret, c.event_type, c.payload, c.attempts
    from claimed c
    join public.webhook_subscriptions ws on ws.id = c.subscription_id
   where ws.is_active;
end $$;
revoke all on function public.claim_webhook_outbox(int)
  from public, anon, authenticated;
grant execute on function public.claim_webhook_outbox(int) to service_role;

create or replace function public.fail_webhook_outbox(
  p_id uuid, p_error text default null)
returns text language plpgsql security definer
set search_path = public as $$
declare
  row public.webhook_outbox;
  new_status text;
begin
  select * into row from public.webhook_outbox where id = p_id for update;
  if not found then raise exception 'webhook outbox row not found'; end if;
  if row.status in ('sent', 'dead_letter') then return row.status; end if;
  new_status := case when row.attempts >= row.max_attempts
                     then 'dead_letter' else 'pending' end;
  update public.webhook_outbox
     set status = new_status,
         dead_letter_at = case when new_status = 'dead_letter'
                               then now() else dead_letter_at end,
         next_attempt_at = now() + least(
           interval '6 hours',
           interval '5 minutes'
             * power(2, greatest(row.attempts - 1, 0))::int),
         last_error = left(coalesce(p_error, 'delivery failed'), 500),
         claimed_at = null
   where id = p_id;
  return new_status;
end $$;
revoke all on function public.fail_webhook_outbox(uuid, text)
  from public, anon, authenticated;
grant execute on function public.fail_webhook_outbox(uuid, text)
  to service_role;

create or replace function public.complete_webhook_outbox(p_id uuid)
returns void language plpgsql security definer
set search_path = public as $$
begin
  update public.webhook_outbox
     set status = 'sent', sent_at = now(), last_error = null,
         claimed_at = null
   where id = p_id and status <> 'dead_letter';
end $$;
revoke all on function public.complete_webhook_outbox(uuid)
  from public, anon, authenticated;
grant execute on function public.complete_webhook_outbox(uuid)
  to service_role;

-- ============================================================
-- 7) 2FA: no backend change. Supabase Auth MFA (TOTP) enroll /
-- challenge / verify is a frontend flow against auth.mfa.*; an
-- optional future RLS hardening is requiring
-- (auth.jwt() ->> 'aal') = 'aal2' on sensitive RPCs once the UI
-- ships enrollment. See SUPABASE-SETUP.md.
-- ============================================================
