-- Run once in Supabase Dashboard > SQL Editor on the LIVE project.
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
