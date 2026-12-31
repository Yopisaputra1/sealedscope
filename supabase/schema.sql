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
                    where r.id = report_id and r.project_id is not null
                      and public.owns_project(r.project_id)));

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
      'reports_valid', count(*) filter (where status in ('approved', 'claimed')),
      'reports_rejected', count(*) filter (where status = 'rejected'),
      'reports_claimed', count(*) filter (where status = 'claimed'),
      'reports_open', count(*) filter (where status in ('submitted', 'triaging')),
      'highest_tier', max(approved_tier) filter (where status in ('approved', 'claimed')),
      'accepted_ratio', case
        when count(*) filter (where status in ('approved', 'claimed', 'rejected')) = 0
        then null
        else round(count(*) filter (where status in ('approved', 'claimed'))::numeric
             / count(*) filter (where status in ('approved', 'claimed', 'rejected')), 3)
        end,
      -- Points, not money: 10 per valid report + 5 per tier level.
      'reputation_points', coalesce(sum(
        case when status in ('approved', 'claimed')
             then 10 + 5 * coalesce(approved_tier, 0) else 0 end), 0)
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
-- with at least one valid (approved/claimed) report — never email,
-- wallet, bio, report text, sealed refs, ask or claim amounts.
-- Points mirror my_profile(): 10 per valid report + 5 per tier level.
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
    coalesce(sum(case when r.status in ('approved', 'claimed')
                      then 10 + 5 * coalesce(r.approved_tier, 0) else 0 end), 0)
      as reputation_points,
    count(*) filter (where r.status in ('approved', 'claimed')) as reports_valid,
    case
      when count(*) filter (where r.status in ('approved', 'claimed', 'rejected')) = 0
      then null
      else round(count(*) filter (where r.status in ('approved', 'claimed'))::numeric
           / count(*) filter (where r.status in ('approved', 'claimed', 'rejected')), 3)
    end as accepted_ratio
  from public.profiles p
  join public.reports r on r.researcher_id = p.id
  where p.role = 'researcher'
  group by p.id, p.display_name
  having count(*) filter (where r.status in ('approved', 'claimed')) > 0
  order by reputation_points desc, reports_valid desc, pseudonym asc nulls last
  limit least(greatest(coalesce(p_limit, 20), 1), 100);
$$;
revoke execute on function public.hunter_leaderboard(int) from public;
grant execute on function public.hunter_leaderboard(int) to anon, authenticated;
