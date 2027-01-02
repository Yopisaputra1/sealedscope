-- SealedScope multi-role membership (SPEC, not applied live).
-- DO NOT RUN as-is: no policies/helpers/backfill yet; running it
-- only creates a deny-all table and changes nothing for users.
-- Problem: profiles.role is single-role; approving a Hunter as
-- Project Owner replaces 'researcher' with 'program', so the Hunter
-- workspace/reports access disappears (Villain finding, clean13).
-- Fix: memberships(user_id, project_id nullable, role, status).
-- Global roles: researcher/program/admin with project_id null.
-- Project roles: admin (Triager) / auditor scoped to one project.
-- Granting a role INSERTs a membership; it never UPDATEs/deletes
-- another role. Revoke sets status='revoked' for that row only.
-- RLS helpers must check membership, not profiles.role, and every
-- policy change needs cross-project, self-grant, alt-account,
-- transfer/dispute and race tests before this runs on live data.
-- Until then the UI warns that Owner approval replaces Hunter.
create table if not exists public.memberships (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid references public.projects(id) on delete cascade,
  role public.app_role not null,
  status text not null default 'approved'
    check (status in ('pending','approved','revoked')),
  granted_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  unique nulls not distinct (user_id, project_id, role)
);
alter table public.memberships enable row level security;
-- Backfill sketch (run once, reviewed): one global membership per
-- existing profile from profiles.role/role_status. Policies and
-- helper functions are intentionally not defined here: they must
-- replace every profiles.role check atomically in one migration.
