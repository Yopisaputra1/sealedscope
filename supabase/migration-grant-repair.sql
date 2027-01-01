-- SealedScope reports SELECT grant repair (standalone, short on purpose:
-- whole-file paste of migration-audit-fixes.sql truncated before its
-- final grant block, leaving lifecycle/duplicate-intel columns at 403).
-- approved_tier deliberately stays ungranted (sealed).
grant select (id, researcher_id, title, summary, sealed_ask_ref, status,
              created_at, updated_at, project_id,
              asset, category, impact, steps,
              duplicate_of, assigned_to, decision_category, status_reason,
              fix_note, retest_count, first_triaged_at, decided_at,
              retest_requested_at, resolved_at, status_changed_at,
              root_cause, cwe_id, normalized_asset, report_fingerprint)
  on public.reports to authenticated;
