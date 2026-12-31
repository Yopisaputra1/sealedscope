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
-- 'researcher' until the owner approves in SQL (see SUPABASE-SETUP.md), so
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
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    -- API users may only file/change a role REQUEST. Effective role and
    -- approval are owner-only; a changed request is forced back to pending
    -- (or approved only when it matches the role they already hold).
    if new.role is distinct from old.role then
      raise exception 'role can only be changed by the project owner';
    end if;
    if new.requested_role is distinct from old.requested_role
       or new.role_status is distinct from old.role_status then
      new.role_status := case when new.requested_role = old.role
                              then 'approved' else 'pending' end;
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

-- Realtime chat: stream new messages (and report status changes) to clients.
-- RLS still applies to realtime delivery.
do $$ begin
  alter publication supabase_realtime add table public.messages;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.reports;
exception when duplicate_object then null; end $$;
