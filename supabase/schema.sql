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
    and exists (select 1 from public.profiles p
                where p.id = admin_id and p.role = 'admin'
                  and p.role_status = 'approved'));

drop policy if exists project_admins_delete on public.project_admins;
create policy project_admins_delete on public.project_admins for delete to authenticated
  using (public.owns_project(project_id));

-- Reports: bound to an ACTIVE project at insert; read/update per project.
drop policy if exists reports_select on public.reports;
create policy reports_select on public.reports for select to authenticated
  using (public.can_access_report(id));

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
