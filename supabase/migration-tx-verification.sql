-- SealedScope: server-side on-chain verification for approve/reject/claim
-- web sync (BSC testnet chain 97). Run AFTER all prior migrations and
-- deploy supabase/functions/verify-vault-transition before shipping the
-- matching frontend. Idempotent: safe to re-run.
--
-- Trust boundary:
-- * The browser may ASK for a sync, but it can no longer move a report to
--   approved/claimed or mint reputation by calling an RPC.
-- * The Edge Function verifies the canonical receipt/event, project vault,
--   on-chain report id/hash/researcher, actor, token/caps/roles and the
--   locked vault template bytecode, then calls
--   apply_verified_vault_transition() with the service role.
-- * Only rows in chain_tx_verifications count as valid for reputation.
--   A web-only status (legacy row, triage reject, retest) earns no points.
-- * The encrypted approved tier is deliberately NOT stored: the chain
--   event does not reveal it and a UI-supplied tier is unverifiable.

create table if not exists public.chain_tx_verifications (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.reports (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  action text not null check (action in ('approve', 'reject', 'claim')),
  chain_id int not null check (chain_id = 97),
  vault_address text not null
    check (vault_address ~ '^0x[0-9a-f]{40}$'),
  onchain_report_id bigint not null check (onchain_report_id >= 0),
  tx_hash text not null check (tx_hash ~ '^0x[0-9a-f]{64}$'),
  block_number bigint not null check (block_number >= 0),
  block_hash text not null check (block_hash ~ '^0x[0-9a-f]{64}$'),
  log_index int not null check (log_index >= 0),
  actor_wallet text not null check (actor_wallet ~ '^0x[0-9a-f]{40}$'),
  researcher_wallet text not null
    check (researcher_wallet ~ '^0x[0-9a-f]{40}$'),
  report_hash text not null check (report_hash ~ '^0x[0-9a-f]{64}$'),
  template_sha256 text not null
    check (template_sha256 ~ '^[0-9a-f]{64}$'),
  verified_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (tx_hash, action),
  unique (report_id, action)
);
create index if not exists chain_tx_verifications_report_idx
  on public.chain_tx_verifications (report_id, action);
alter table public.chain_tx_verifications enable row level security;

-- Participants may read the proof for their own report. Nobody writes
-- through the API: inserts happen only in the service-role apply RPC.
drop policy if exists chain_tx_verifications_select
  on public.chain_tx_verifications;
create policy chain_tx_verifications_select
  on public.chain_tx_verifications for select to authenticated
  using (public.can_access_report(report_id));
revoke insert, update, delete on public.chain_tx_verifications
  from public, anon, authenticated;
grant select on public.chain_tx_verifications to authenticated;

-- A report's sealed reference must name its own project's vault. This
-- stops a Hunter binding a web report to an unrelated vault/report id
-- and later replaying that vault's approve/claim event here.
create or replace function public.guard_sealed_ref_binding()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  m text[];
  vault text;
begin
  if new.sealed_ask_ref is null then return new; end if;
  m := regexp_match(new.sealed_ask_ref,
    '^vault:(0x[0-9a-fA-F]{40}):id:([0-9]+):tx:(0x[0-9a-fA-F]{64})$');
  if m is null then
    raise exception 'sealed_ask_ref must be vault:<address>:id:<n>:tx:<hash>';
  end if;
  if new.project_id is null then
    raise exception 'a sealed on-chain report must belong to a project';
  end if;
  select lower(vault_address) into vault
    from public.projects where id = new.project_id;
  if vault is null or lower(m[1]) <> vault then
    raise exception 'sealed_ask_ref vault does not match the project vault';
  end if;
  return new;
end $$;
revoke all on function public.guard_sealed_ref_binding()
  from public, anon, authenticated;
drop trigger if exists guard_sealed_ref_binding on public.reports;
create trigger guard_sealed_ref_binding
  before insert or update of sealed_ask_ref, project_id on public.reports
  for each row execute function public.guard_sealed_ref_binding();

create or replace function public.report_has_verified_action(
  p_report_id uuid, p_actions text[])
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.chain_tx_verifications v
     where v.report_id = p_report_id and v.action = any(p_actions))
$$;
revoke all on function public.report_has_verified_action(uuid, text[])
  from public, anon, authenticated;

-- Retest/resolved keeps reputation only for a verified-valid report.
create or replace function public.request_retest(
  p_report_id uuid, p_fix_note text)
returns void language plpgsql security definer set search_path = public as $$
declare r public.reports;
begin
  if char_length(btrim(coalesce(p_fix_note, ''))) < 3 then
    raise exception 'a fix note is required to request a retest';
  end if;
  select * into r from public.reports where id = p_report_id for update;
  if not found then raise exception 'report not found'; end if;
  if r.project_id is null
     or not (public.owns_project(r.project_id)
             or public.is_project_admin(r.project_id)) then
    raise exception 'only the Project Owner or an assigned Triager can request a retest';
  end if;
  if r.status::text not in ('approved', 'claimed') then
    raise exception 'retest opens after blind approval (report is %)', r.status::text;
  end if;
  if not public.report_has_verified_action(p_report_id, array['approve','claim']) then
    raise exception 'retest opens only after the approve/claim tx is verified on-chain';
  end if;
  update public.reports set
    status = 'retesting'::public.report_status,
    pre_retest_status = r.status::text,
    fix_note = left(btrim(p_fix_note), 2000),
    decision_category = 'retest_requested',
    retest_count = retest_count + 1,
    retest_requested_at = now(),
    updated_at = now()
  where id = p_report_id;
  insert into public.report_decisions (report_id, decided_by, decision, tier, reason)
  values (p_report_id, auth.uid(), 'retesting', null,
          left(btrim(p_fix_note), 1000));
end $$;
revoke all on function public.request_retest(uuid, text) from public, anon;
grant execute on function public.request_retest(uuid, text) to authenticated;

-- Vault audit rows become proof only when the verifier stamps them.
alter table public.vault_events
  add column if not exists verified_at timestamptz;
create unique index if not exists vault_events_tx_action_uidx
  on public.vault_events (tx_hash, action) where tx_hash is not null;

-- The one writer for verified approve/reject/claim transitions.
-- Callable only with the service role (Edge Function). It re-checks the
-- database relationships even though the Edge Function already did, so a
-- verifier bug cannot cross reports/projects/actors silently.
create or replace function public.apply_verified_vault_transition(
  p_report_id uuid,
  p_actor_id uuid,
  p_action text,
  p_tx_hash text,
  p_block_number bigint,
  p_block_hash text,
  p_log_index int,
  p_vault_address text,
  p_onchain_report_id bigint,
  p_actor_wallet text,
  p_researcher_wallet text,
  p_report_hash text,
  p_template_sha256 text,
  p_reason text default '',
  p_expected_status text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r public.reports;
  pr public.projects;
  m text[];
  existing public.chain_tx_verifications;
  already boolean := false;
  moved boolean := false;
  target_status text;
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role'
     and session_user not in ('postgres', 'service_role', 'supabase_admin') then
    raise exception 'only the vault tx verifier can apply a verified transition';
  end if;
  if p_action not in ('approve', 'reject', 'claim') then
    raise exception 'verified action must be approve/reject/claim';
  end if;
  if p_action in ('approve', 'reject')
     and char_length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'a written decision reason is required';
  end if;

  select * into r from public.reports where id = p_report_id for update;
  if not found then raise exception 'report not found'; end if;
  select * into pr from public.projects where id = r.project_id;
  if not found then raise exception 'project not found'; end if;

  if p_action in ('approve', 'reject') then
    if not exists (select 1 from public.project_admins pa
                    where pa.project_id = r.project_id
                      and pa.admin_id = p_actor_id) then
      raise exception 'only a Triager assigned to this project can sync its decision';
    end if;
  elsif r.researcher_id is distinct from p_actor_id then
    raise exception 'only the report owner can sync its claim';
  end if;

  m := regexp_match(coalesce(r.sealed_ask_ref, ''),
    '^vault:(0x[0-9a-fA-F]{40}):id:([0-9]+):tx:(0x[0-9a-fA-F]{64})$');
  if m is null
     or lower(m[1]) <> lower(p_vault_address)
     or lower(pr.vault_address) <> lower(p_vault_address)
     or m[2]::bigint <> p_onchain_report_id then
    raise exception 'verified tx does not match the report sealed reference/project vault';
  end if;

  select * into existing from public.chain_tx_verifications
   where tx_hash = lower(p_tx_hash) and action = p_action;
  if found then
    if existing.report_id <> p_report_id
       or existing.vault_address <> lower(p_vault_address)
       or existing.onchain_report_id <> p_onchain_report_id then
      raise exception 'tx already verified for a different report/action';
    end if;
    already := true;
  else
    select * into existing from public.chain_tx_verifications
     where report_id = p_report_id and action = p_action;
    if found then
      raise exception 'a different tx already verified this report/action';
    end if;
    insert into public.chain_tx_verifications (
      report_id, project_id, action, chain_id, vault_address,
      onchain_report_id, tx_hash, block_number, block_hash, log_index,
      actor_wallet, researcher_wallet, report_hash, template_sha256,
      verified_by)
    values (
      p_report_id, r.project_id, p_action, 97, lower(p_vault_address),
      p_onchain_report_id, lower(p_tx_hash), p_block_number,
      lower(p_block_hash), p_log_index, lower(p_actor_wallet),
      lower(p_researcher_wallet), lower(p_report_hash),
      lower(p_template_sha256), p_actor_id);
  end if;

  target_status := case p_action
    when 'approve' then 'approved'
    when 'reject' then 'rejected'
    else 'claimed' end;

  -- Idempotent retries: the same verified tx may be presented again
  -- after a timeout, or approve may sync after claim already landed.
  if (p_action = 'approve'
        and r.status::text in ('approved','claimed','retesting','resolved'))
     or (p_action = 'reject' and r.status::text = 'rejected')
     or (p_action = 'claim' and r.status::text = 'claimed') then
    moved := false;
  else
    if p_expected_status is not null
       and r.status::text is distinct from p_expected_status then
      raise exception 'stale report: expected %, now % — refresh and retry',
        p_expected_status, r.status::text;
    end if;
    if p_action in ('approve', 'reject')
       and r.status::text not in ('submitted','triaging','needs_info') then
      raise exception 'report is not open for a decision (status %)', r.status;
    end if;
    if p_action = 'claim'
       and r.status::text not in
         ('submitted','triaging','needs_info','approved','retesting','resolved') then
      raise exception 'report cannot sync a claim from status %', r.status;
    end if;
    update public.reports set
      status = target_status::public.report_status,
      approved_tier = null,
      decision_category = case p_action
        when 'approve' then 'valid'
        when 'reject' then 'not_applicable'
        else decision_category end,
      status_reason = case when p_action in ('approve','reject')
        then left(btrim(p_reason), 1000) else status_reason end,
      assigned_to = case when p_action in ('approve','reject')
        then coalesce(assigned_to, p_actor_id) else assigned_to end,
      decided_at = case when p_action in ('approve','reject')
        then coalesce(decided_at, now()) else decided_at end,
      status_changed_at = now(),
      updated_at = now()
    where id = p_report_id;
    moved := true;
  end if;

  if p_action in ('approve', 'reject')
     and not exists (select 1 from public.report_decisions d
                      where d.report_id = p_report_id
                        and d.decision = target_status) then
    insert into public.report_decisions
      (report_id, decided_by, decision, tier, reason)
    values (p_report_id, p_actor_id, target_status, null,
            left(btrim(p_reason), 1000));
  end if;

  insert into public.vault_events
    (project_id, actor_id, action, tx_hash, wallet, verified_at)
  values (r.project_id, p_actor_id, p_action, lower(p_tx_hash),
          lower(p_actor_wallet), now())
  on conflict (tx_hash, action) where tx_hash is not null
  do update set verified_at = coalesce(public.vault_events.verified_at, now())
    where public.vault_events.project_id = excluded.project_id;

  return jsonb_build_object(
    'ok', true,
    'already_verified', already,
    'moved', moved,
    'status', (select status::text from public.reports where id = p_report_id),
    'tx_hash', lower(p_tx_hash));
end $$;
revoke all on function public.apply_verified_vault_transition(
  uuid, uuid, text, text, bigint, text, int, text, bigint, text, text,
  text, text, text, text) from public, anon, authenticated;
grant execute on function public.apply_verified_vault_transition(
  uuid, uuid, text, text, bigint, text, int, text, bigint, text, text,
  text, text, text, text) to service_role;

-- Close the old client-trusted sync paths. Keep the functions as
-- explicit fail-closed stubs so stale clients get a clear error
-- instead of silently minting approved/claimed status or points.
create or replace function public.sync_report_decision(
  p_report_id uuid, p_status text, p_tier int, p_reason text,
  p_expected_status text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  raise exception 'approve/reject sync requires server-side tx verification';
end $$;
revoke all on function public.sync_report_decision(uuid,text,int,text,text)
  from public, anon, authenticated;

create or replace function public.mark_report_claimed(p_report_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  raise exception 'claim sync requires server-side tx verification';
end $$;
revoke all on function public.mark_report_claimed(uuid)
  from public, anon, authenticated;

-- Reputation: flat points only for chain-verified valid reports.
-- Duplicate points only when the original is chain-verified valid,
-- capped at 3 point-earning duplicates per original.
create or replace function public.hunter_leaderboard(p_limit int default 20)
returns table (
  pseudonym text,
  reputation_points bigint,
  reports_valid bigint,
  accepted_ratio numeric
) language sql stable security definer set search_path = public as $$
  with verified as (
    select distinct report_id from public.chain_tx_verifications
     where action in ('approve', 'claim')
  ), verified_reject as (
    select distinct report_id from public.chain_tx_verifications
     where action = 'reject'
  ), dup_ranked as (
    select r.*,
      row_number() over (partition by r.duplicate_of order by r.created_at) as dup_rank,
      exists (select 1 from verified v where v.report_id = r.duplicate_of)
        as original_valid
    from public.reports r where r.status::text = 'duplicate'
  ), scored as (
    select r.researcher_id,
      case when v.report_id is not null then 10 else 0 end as pts,
      (v.report_id is not null) as is_valid,
      (vr.report_id is not null) as is_rejected
    from public.reports r
    left join verified v on v.report_id = r.id
    left join verified_reject vr on vr.report_id = r.id
    where r.status::text <> 'duplicate'
    union all
    select researcher_id,
      case when original_valid and dup_rank <= 3 then 2 else 0 end,
      false, false
    from dup_ranked
  )
  select nullif(btrim(p.display_name), ''),
    coalesce(sum(s.pts),0)::bigint,
    count(*) filter (where s.is_valid)::bigint,
    case when count(*) filter (where s.is_valid or s.is_rejected) = 0 then null
         else round(count(*) filter (where s.is_valid)::numeric
              / count(*) filter (where s.is_valid or s.is_rejected), 3) end
  from public.profiles p join scored s on s.researcher_id = p.id
  where p.role = 'researcher'
  group by p.id, p.display_name
  having count(*) filter (where s.is_valid) > 0
  order by 2 desc, 3 desc, 1 asc nulls last
  limit least(greatest(coalesce(p_limit, 20), 1), 100);
$$;
revoke execute on function public.hunter_leaderboard(int) from public;
grant execute on function public.hunter_leaderboard(int) to anon, authenticated;

-- my_profile reputation: chain-verified valid only, flat points.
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
      'reports_valid', count(*) filter (where verified_valid),
      'reports_duplicate', count(*) filter (where status::text = 'duplicate'),
      'reports_resolved', count(*) filter (where status::text = 'resolved' and verified_valid),
      'reports_rejected', count(*) filter (where status = 'rejected'),
      'reports_claimed', count(*) filter (where status::text = 'claimed' and verified_claim),
      'reports_open', count(*) filter (where status::text in ('submitted', 'triaging', 'needs_info', 'retesting')),
      -- Approved tier is encrypted on-chain and never verified/stored
      -- from the UI, so there is no honest highest-tier aggregate.
      'highest_tier', null,
      'accepted_ratio', case
        when count(*) filter (where verified_valid or verified_reject) = 0 then null
        else round(count(*) filter (where verified_valid)::numeric
             / count(*) filter (where verified_valid or verified_reject), 3)
        end,
      -- Flat, chain-verified only: 10 per verified valid report;
      -- duplicate of a verified original earns 2 (max 3 per original,
      -- enforced in hunter_leaderboard; profile mirrors the cap below).
      'reputation_points', coalesce(sum(
        case when verified_valid then 10
             when status::text = 'duplicate' and duplicate_points then 2
             else 0 end), 0)
    ) into extra
    from (
      select r.*,
        exists (select 1 from public.chain_tx_verifications v
                 where v.report_id = r.id and v.action in ('approve','claim'))
          as verified_valid,
        exists (select 1 from public.chain_tx_verifications v
                 where v.report_id = r.id and v.action = 'claim')
          as verified_claim,
        exists (select 1 from public.chain_tx_verifications v
                 where v.report_id = r.id and v.action = 'reject')
          as verified_reject,
        (r.status::text = 'duplicate'
         and exists (select 1 from public.chain_tx_verifications v
                      where v.report_id = r.duplicate_of
                        and v.action in ('approve','claim'))
         and (select count(*) from public.reports d
               where d.duplicate_of = r.duplicate_of
                 and d.status::text = 'duplicate'
                 and d.created_at <= r.created_at) <= 3)
          as duplicate_points
      from public.reports r where r.researcher_id = me.id
    ) mine;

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

