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
