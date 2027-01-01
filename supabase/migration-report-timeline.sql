-- SealedScope: report audit timeline readable by everyone with a
-- legitimate stake in the report (Immunefi/Cantina activity trail).
-- Before: only the decider and the Project Owner could SELECT
-- report_decisions, so a Hunter could not see the decision trail of
-- their own report and a second Triager could not see the first
-- decision. After: the report's Hunter, the Project Owner, assigned
-- Triagers, and the decider can read it. Tier stays in the row for
-- audit but the frontend never selects it for display; ask/amount
-- are never stored here at all.
-- Run once in the Supabase SQL editor. Idempotent.

drop policy if exists report_decisions_select on public.report_decisions;
create policy report_decisions_select on public.report_decisions
  for select to authenticated
  using (decided_by = auth.uid()
         or exists (select 1 from public.reports r
                    where r.id = report_id
                      and (r.researcher_id = auth.uid()
                           or (r.project_id is not null
                               and (public.owns_project(r.project_id)
                                    or public.is_project_admin(r.project_id))))));
