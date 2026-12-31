-- Public Hunter leaderboard (run once in Supabase SQL Editor).
-- Before login, Home shows reputation points only. This narrow
-- security-definer RPC returns pseudonym + aggregates for Hunters
-- with at least one valid (approved/claimed) report — never email,
-- wallet, bio, report text, sealed refs, ask or claim amounts.
-- Points mirror my_profile(): 10 per valid report + 5 per tier level.
-- Highest tier is deliberately NOT returned publicly.
create or replace function public.hunter_leaderboard(p_limit int default 20)
returns table (
  pseudonym text,
  reputation_points bigint,
  reports_valid bigint,
  accepted_ratio numeric
)
language sql stable security definer set search_path = public as $$
  select
    nullif(btrim(p.display_name), '') as pseudonym,
    coalesce(sum(case when r.status in ('approved', 'claimed')
                      then 10 + 5 * coalesce(r.approved_tier, 0) else 0 end), 0)
      as reputation_points,
    count(*) filter (where r.status in ('approved', 'claimed')) as reports_valid,
    case
      when count(*) filter (where r.status in ('approved', 'claimed', 'rejected')) = 0
      then null
      else round(count(*) filter (where r.status in ('approved', 'claimed'))::numeric
           / count(*) filter (where r.status in ('approved', 'claimed', 'rejected')), 3)
    end as accepted_ratio
  from public.profiles p
  join public.reports r on r.researcher_id = p.id
  where p.role = 'researcher'
  group by p.id, p.display_name
  having count(*) filter (where r.status in ('approved', 'claimed')) > 0
  order by reputation_points desc, reports_valid desc, pseudonym asc nulls last
  limit least(greatest(coalesce(p_limit, 20), 1), 100);
$$;
revoke execute on function public.hunter_leaderboard(int) from public;
grant execute on function public.hunter_leaderboard(int) to anon, authenticated;
