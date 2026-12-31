-- Run once in Supabase Dashboard > SQL Editor on the LIVE project.
-- Program adds Admin: an approved Program can approve/reject pending Admin
-- requests and revoke Admins from the web UI (narrow RPC scope + audit).
-- Program requests stay owner-only. Pending Admin requests expire after
-- 14 days. Revoke is immediate for old sessions (RLS reads profiles).
alter table public.profiles
  add column if not exists role_requested_at timestamptz not null default now(),
  add column if not exists role_decided_by uuid
    references public.profiles (id) on delete set null,
  add column if not exists role_decided_at timestamptz;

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
