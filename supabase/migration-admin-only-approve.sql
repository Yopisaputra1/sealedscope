-- Run once in Supabase Dashboard > SQL Editor on the LIVE project.
-- Narrows report status/tier updates from program+admin to admin only,
-- so the program cannot approve or set the tier even via direct API calls
-- (UI hiding alone is not a security boundary; RLS is).
drop policy if exists reports_update_staff on public.reports;
drop policy if exists reports_update_admin on public.reports;
create policy reports_update_admin on public.reports for update to authenticated
  using (public.current_role() = 'admin')
  with check (public.current_role() = 'admin');
