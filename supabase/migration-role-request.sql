-- Run once in Supabase Dashboard > SQL Editor on the LIVE project.
-- Adds the pre-login role picker safely: users may REQUEST Program/Admin
-- before sign-up, but the request stays PENDING and grants nothing until
-- the owner approves. Researcher is active immediately. Nobody can
-- self-promote through signup metadata, the UI, or direct API calls.
alter table public.profiles
  add column if not exists requested_role public.app_role not null default 'researcher',
  add column if not exists role_status text not null default 'approved'
    check (role_status in ('pending', 'approved'));

-- Existing accounts keep the role they already hold.
update public.profiles set requested_role = role, role_status = 'approved'
where requested_role is distinct from role;

-- Signup: whitelist the requested role; effective role stays researcher,
-- Program/Admin requests land as pending.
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

-- API users may only file/change a request; approval is owner-only and a
-- changed request is forced back to pending by this trigger.
create or replace function public.guard_profile_role()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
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

-- Staff access requires APPROVED Program/Admin; pending grants nothing,
-- including reading other people's reports or chat via direct API calls.
create or replace function public.is_staff()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(exists (
    select 1 from public.profiles
    where id = auth.uid() and role in ('program', 'admin')
      and role_status = 'approved'), false)
$$;

drop policy if exists reports_update_staff on public.reports;
drop policy if exists reports_update_admin on public.reports;
create policy reports_update_admin on public.reports for update to authenticated
  using (public.current_role() = 'admin' and public.is_staff())
  with check (public.current_role() = 'admin' and public.is_staff());

-- Owner approval (run manually per request, replace the email):
--   update public.profiles
--      set role = requested_role, role_status = 'approved'
--    where email = 'person@example.com' and role_status = 'pending';
-- Owner rejection (back to plain Researcher):
--   update public.profiles
--      set requested_role = 'researcher', role_status = 'approved'
--    where email = 'person@example.com';
