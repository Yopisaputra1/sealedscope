-- E2E RLS fixes 2026-12-31 (run once in Supabase SQL Editor).
-- Found by live dummy-account E2E, both blocked the real UI flow:
--
-- 1) Assign Admin always failed 403. project_admins_insert checked
--    `exists (select 1 from profiles where id = admin_id and role='admin'
--    and role_status='approved')`, but profiles RLS is own-row-only, so a
--    Program can never see the Admin's profile row and the exists is
--    always false. Fix: security-definer helper (same pattern as
--    is_approved_program / owns_project).
create or replace function public.is_approved_admin_id(aid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(exists (
    select 1 from public.profiles
    where id = aid and role = 'admin' and role_status = 'approved'), false)
$$;
revoke all on function public.is_approved_admin_id(uuid) from public, anon;
grant execute on function public.is_approved_admin_id(uuid) to authenticated;

drop policy if exists project_admins_insert on public.project_admins;
create policy project_admins_insert on public.project_admins
  for insert to authenticated
  with check (assigned_by = auth.uid() and public.owns_project(project_id)
    and public.is_approved_admin_id(admin_id));

-- 2) Researcher report submit from the web UI always failed 403.
--    The UI inserts with .select("id") (RETURNING), which also needs the
--    SELECT policy to pass on the new row. reports_select was
--    can_access_report(id), a subquery on reports itself, which cannot
--    see the just-inserted row in the same statement. Fix: direct
--    researcher_id check first (no subquery), staff access unchanged.
drop policy if exists reports_select on public.reports;
create policy reports_select on public.reports
  for select to authenticated
  using (researcher_id = auth.uid() or public.can_access_report(id));
