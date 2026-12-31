-- Role profiles (run AFTER migration-auto-vault.sql; safe to re-run).
--
-- Researcher: pseudonym, self-declared wallet, reputation from valid
--   reports / highest tier / accepted ratio. Reputation is points, never
--   money: ask and claim amounts are not stored anywhere in this schema
--   and are never returned by these functions, publicly or otherwise.
-- Program: own projects with scope, tier caps, vault, fund events,
--   assigned Admins and auditor disclosure.
-- Admin: own decision history (report_decisions, append-only) and
--   disputes (one appeal per report; a second reviewer resolves).
-- Auditor: public, receipt-only grant profile by wallet. FHE ACL grants
--   are permanent; the auditor is disclosed before anyone submits, so
--   submitting is consent to that auditor decrypting the receipt only.
--
-- Privacy rule: profiles stay own-row-only through the API. Cross-role
-- views go through the narrow security-definer RPCs below, which return
-- aggregates and public project fields only — never report summaries,
-- chat, sealed refs, ask or claim amounts.

-- Pseudonym is display_name. Wallet is self-declared (not signature-
-- verified yet), so it is deliberately NOT unique: nobody can squat or
-- block another person's wallet by claiming it first.
alter table public.profiles
  add column if not exists wallet_address text
    check (wallet_address is null or wallet_address ~ '^0x[0-9a-fA-F]{40}$'),
  add column if not exists bio text
    check (bio is null or char_length(bio) <= 280);

-- Profile field guard: email is immutable through the API, pseudonym is
-- length-bounded. Role fields keep their own guard (guard_profile_role).
create or replace function public.guard_profile_fields()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  if new.email is distinct from old.email then
    raise exception 'email cannot be changed through the API';
  end if;
  if new.display_name is not null
     and char_length(btrim(new.display_name)) not between 1 and 60 then
    raise exception 'pseudonym must be 1-60 characters';
  end if;
  return new;
end $$;
drop trigger if exists guard_profile_fields on public.profiles;
create trigger guard_profile_fields before update on public.profiles
  for each row execute function public.guard_profile_fields();

-- Admin decision history: append-only. Written by the assigned Admin
-- when they apply a status/tier (web or on-chain). Readable by that
-- Admin and the project-owning Program only — not by the researcher
-- (tier stays sealed from them; the written reason reaches them in the
-- report chat) and never by anon or other projects.
create table if not exists public.report_decisions (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.reports (id) on delete cascade,
  decided_by uuid not null references public.profiles (id) on delete cascade,
  decision text not null check (decision in ('approved', 'rejected', 'triaging')),
  tier smallint check (tier is null or tier between 0 and 4),
  reason text not null default '' check (char_length(reason) <= 1000),
  created_at timestamptz not null default now()
);
create index if not exists report_decisions_report_idx
  on public.report_decisions (report_id, created_at desc);
create index if not exists report_decisions_admin_idx
  on public.report_decisions (decided_by, created_at desc);
alter table public.report_decisions enable row level security;

drop policy if exists report_decisions_select on public.report_decisions;
create policy report_decisions_select on public.report_decisions
  for select to authenticated
  using (decided_by = auth.uid()
         or exists (select 1 from public.reports r
                    where r.id = report_id and r.project_id is not null
                      and public.owns_project(r.project_id)));

drop policy if exists report_decisions_insert on public.report_decisions;
create policy report_decisions_insert on public.report_decisions
  for insert to authenticated
  with check (decided_by = auth.uid()
    and exists (select 1 from public.reports r
                where r.id = report_id and r.project_id is not null
                  and public.is_project_admin(r.project_id)));

grant select, insert on public.report_decisions to authenticated;
-- No update/delete grant: decision history is append-only through the API.

-- Disputes: the researcher may appeal once per report, with new
-- evidence, after an approve/reject decision. A second reviewer (an
-- assigned Admin who did not make the original decision) resolves it.
-- Overturned means that reviewer then re-decides via the normal
-- status/tier tools, which logs a fresh decision row.
create table if not exists public.report_disputes (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null unique references public.reports (id) on delete cascade,
  researcher_id uuid not null references public.profiles (id) on delete cascade,
  reason text not null check (char_length(btrim(reason)) between 10 and 2000),
  status text not null default 'open'
    check (status in ('open', 'upheld', 'overturned')),
  resolved_by uuid references public.profiles (id) on delete set null,
  resolution_reason text check (resolution_reason is null
    or char_length(resolution_reason) <= 1000),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists report_disputes_status_idx
  on public.report_disputes (status, created_at desc);
alter table public.report_disputes enable row level security;

-- Visible to exactly the people who can access the report: its
-- researcher, the owning Program, assigned Admins. Nobody else.
drop policy if exists report_disputes_select on public.report_disputes;
create policy report_disputes_select on public.report_disputes
  for select to authenticated
  using (public.can_access_report(report_id));

-- Only the report's own researcher, only after a decision, once
-- (unique report_id). Forging researcher_id is denied.
drop policy if exists report_disputes_insert on public.report_disputes;
create policy report_disputes_insert on public.report_disputes
  for insert to authenticated
  with check (researcher_id = auth.uid()
    and exists (select 1 from public.reports r
                where r.id = report_id and r.researcher_id = auth.uid()
                  and r.status in ('approved', 'rejected')));

grant select, insert on public.report_disputes to authenticated;
-- No direct update grant: resolution goes through resolve_dispute().

create or replace function public.resolve_dispute(
  p_dispute uuid, p_outcome text, p_reason text)
returns public.report_disputes
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := auth.uid();
  d public.report_disputes;
  pid uuid;
  original_decider uuid;
begin
  if actor is null or not public.is_approved_admin() then
    raise exception 'only an approved Admin can resolve disputes';
  end if;
  if p_outcome not in ('upheld', 'overturned') then
    raise exception 'outcome must be upheld or overturned';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'a written resolution reason is required';
  end if;
  select * into d from public.report_disputes where id = p_dispute for update;
  if not found then raise exception 'dispute not found'; end if;
  if d.status <> 'open' then raise exception 'dispute is already resolved'; end if;
  select project_id into pid from public.reports where id = d.report_id;
  if pid is null or not public.is_project_admin(pid) then
    raise exception 'only an Admin assigned to this project can resolve its disputes';
  end if;
  select decided_by into original_decider from public.report_decisions
   where report_id = d.report_id order by created_at desc limit 1;
  if original_decider is not null and original_decider = actor then
    raise exception 'the original decider cannot review their own decision — a second reviewer must resolve';
  end if;
  update public.report_disputes
     set status = p_outcome, resolved_by = actor,
         resolution_reason = btrim(p_reason), resolved_at = now()
   where id = p_dispute
   returning * into d;
  return d;
end $$;
revoke execute on function public.resolve_dispute(uuid, text, text) from public, anon;
grant execute on function public.resolve_dispute(uuid, text, text) to authenticated;

-- Own profile, shaped by role. Aggregates and public project fields
-- only. There is no ask/claim amount anywhere to return.
create or replace function public.my_profile()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  me public.profiles;
  extra jsonb := '{}'::jsonb;
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;
  select * into me from public.profiles where id = auth.uid();
  if not found then raise exception 'profile not found'; end if;

  if me.role = 'researcher' then
    select jsonb_build_object(
      'reports_total', count(*),
      'reports_valid', count(*) filter (where status in ('approved', 'claimed')),
      'reports_rejected', count(*) filter (where status = 'rejected'),
      'reports_claimed', count(*) filter (where status = 'claimed'),
      'reports_open', count(*) filter (where status in ('submitted', 'triaging')),
      'highest_tier', max(approved_tier) filter (where status in ('approved', 'claimed')),
      'accepted_ratio', case
        when count(*) filter (where status in ('approved', 'claimed', 'rejected')) = 0
        then null
        else round(count(*) filter (where status in ('approved', 'claimed'))::numeric
             / count(*) filter (where status in ('approved', 'claimed', 'rejected')), 3)
        end,
      -- Points, not money: 10 per valid report + 5 per tier level.
      'reputation_points', coalesce(sum(
        case when status in ('approved', 'claimed')
             then 10 + 5 * coalesce(approved_tier, 0) else 0 end), 0)
    ) into extra
    from public.reports where researcher_id = me.id;

  elsif me.role = 'program' and me.role_status = 'approved' then
    select jsonb_build_object('projects', coalesce(jsonb_agg(p order by p ->> 'created_at' desc), '[]'::jsonb))
      into extra
    from (
      select jsonb_build_object(
        'id', pr.id, 'name', pr.name, 'slug', pr.slug, 'status', pr.status,
        'scope', pr.scope, 'tier_caps', pr.tier_caps,
        'vault_address', pr.vault_address,
        'program_wallet', pr.program_wallet,
        'triager_address', pr.triager_address,
        'auditor_address', pr.auditor_address,
        'auditor_disclosed', pr.auditor_address is not null,
        'created_at', pr.created_at,
        -- Fund amount stays encrypted on-chain; only the public fund
        -- events (count + last tx) are shown.
        'fund_events', (select count(*) from public.vault_events ve
                         where ve.project_id = pr.id and ve.action = 'fund'),
        'last_fund_tx', (select ve.tx_hash from public.vault_events ve
                          where ve.project_id = pr.id and ve.action = 'fund'
                          order by ve.created_at desc limit 1),
        'admins', coalesce((
          select jsonb_agg(jsonb_build_object(
                   'display_name', ap.display_name, 'email', ap.email)
                   order by ap.email)
          from public.project_admins pa
          join public.profiles ap on ap.id = pa.admin_id
          where pa.project_id = pr.id), '[]'::jsonb)
      ) as p
      from public.projects pr where pr.owner_id = me.id
    ) s;

  elsif me.role = 'admin' and me.role_status = 'approved' then
    select jsonb_build_object(
      'assigned_projects', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'name', pr.name, 'slug', pr.slug, 'status', pr.status)
                 order by pr.name)
        from public.project_admins pa
        join public.projects pr on pr.id = pa.project_id
        where pa.admin_id = me.id), '[]'::jsonb),
      'decisions', coalesce((
        select jsonb_agg(d order by d ->> 'created_at' desc)
        from (
          select jsonb_build_object(
            'report_title', r.title, 'project_name', pr.name,
            'decision', rd.decision, 'tier', rd.tier,
            'reason', rd.reason, 'created_at', rd.created_at) as d
          from public.report_decisions rd
          join public.reports r on r.id = rd.report_id
          left join public.projects pr on pr.id = r.project_id
          where rd.decided_by = me.id
          order by rd.created_at desc limit 50
        ) s), '[]'::jsonb),
      'disputes', coalesce((
        select jsonb_agg(x order by x ->> 'created_at' desc)
        from (
          select jsonb_build_object(
            'id', rd.id, 'report_title', r.title, 'project_name', pr.name,
            'researcher_pseudonym', rp.display_name,
            'reason', rd.reason, 'status', rd.status,
            'resolution_reason', rd.resolution_reason,
            'created_at', rd.created_at,
            'can_resolve', rd.status = 'open' and (
              select dec.decided_by from public.report_decisions dec
               where dec.report_id = rd.report_id
               order by dec.created_at desc limit 1) is distinct from me.id
          ) as x
          from public.report_disputes rd
          join public.reports r on r.id = rd.report_id
          join public.projects pr on pr.id = r.project_id
          join public.profiles rp on rp.id = rd.researcher_id
          where public.is_project_admin(r.project_id)
          order by rd.created_at desc limit 50
        ) s), '[]'::jsonb)
    ) into extra;
  end if;

  return jsonb_build_object(
    'id', me.id, 'email', me.email, 'display_name', me.display_name,
    'wallet_address', me.wallet_address, 'bio', me.bio,
    'role', me.role, 'requested_role', me.requested_role,
    'role_status', me.role_status, 'member_since', me.created_at
  ) || extra;
end $$;
revoke execute on function public.my_profile() from public, anon;
grant execute on function public.my_profile() to authenticated;

-- Auditor grant profile by wallet: public disclosure data only (active
-- projects, same fields as the public directory). No reports, no
-- receipts, no amounts — decrypting a receipt still needs the granted
-- auditor wallet itself on-chain.
create or replace function public.auditor_profile(p_wallet text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if p_wallet is null or p_wallet !~ '^0x[0-9a-fA-F]{40}$' then
    raise exception 'enter a valid wallet address (0x…)';
  end if;
  return jsonb_build_object(
    'wallet', p_wallet,
    'grant_scope', 'receipt-only',
    'acl_permanent', true,
    'consent', 'This auditor was disclosed on each project before anyone submitted. Submitting is consent to this wallet decrypting the entitlement/receipt only — never severity, ask or tier. FHE ACL grants are permanent and cannot be revoked.',
    'projects', coalesce((
      select jsonb_agg(jsonb_build_object(
               'name', pr.name, 'slug', pr.slug, 'status', pr.status,
               'tier_caps', pr.tier_caps, 'vault_address', pr.vault_address)
               order by pr.name)
      from public.projects pr
      where pr.status = 'active'
        and lower(pr.auditor_address) = lower(p_wallet)), '[]'::jsonb)
  );
end $$;
revoke execute on function public.auditor_profile(text) from public;
grant execute on function public.auditor_profile(text) to anon, authenticated;
