-- Platform gaps vs HackerOne/Bugcrowd/Immunefi (run once in SQL Editor).
alter table public.projects
  add column if not exists out_of_scope text not null default '',
  add column if not exists safe_harbor text not null default '',
  add column if not exists disclosure_policy text not null default '',
  add column if not exists sla_days int not null default 7
    check (sla_days between 1 and 90);
alter table public.reports
  add column if not exists asset text not null default '',
  add column if not exists category text not null default '',
  add column if not exists impact text not null default '',
  add column if not exists steps text not null default '';
grant select (asset, category, impact, steps) on public.reports to authenticated;
