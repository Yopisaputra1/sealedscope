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
