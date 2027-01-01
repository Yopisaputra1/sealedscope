-- Duplicate intelligence + submit limits (run once in SQL Editor,
-- after migration-platform-gaps.sql and migration-triage-lifecycle.sql).
-- Safe to re-run. Anon receives nothing here.
--
-- Why: renaming a title/description must not hide a duplicate, and
-- spam must be stopped server-side (UI warnings are not enforcement).
-- Similarity is a Triager aid only — the first valid report of the
-- same root cause wins, decided by a human comparing asset, broken
-- invariant, proof and fix. Ask/severity/amounts are never inputs.

alter table public.reports
  add column if not exists root_cause text not null default ''
    check (char_length(root_cause) <= 2000),
  add column if not exists cwe_id text not null default ''
    check (cwe_id = '' or cwe_id ~* '^cwe-[0-9]{1,5}$'),
  add column if not exists normalized_asset text not null default '',
  add column if not exists report_fingerprint text not null default '';

grant select (root_cause, cwe_id, normalized_asset, report_fingerprint)
  on public.reports to authenticated;

create or replace function public.normalize_asset(v text)
returns text language sql immutable as $$
  select regexp_replace(
           regexp_replace(
             regexp_replace(lower(btrim(coalesce(v, ''))),
               '^https?://(www\.)?', ''),
             '\s+', '', 'g'),
           '\([^)]*\)/?$', '')
$$;

create or replace function public.report_tokens(v text)
returns text[] language sql immutable as $$
  select coalesce(array_agg(distinct w), array[]::text[])
  from unnest(regexp_split_to_array(
         regexp_replace(lower(coalesce(v, '')), 'cwe[- ]?([0-9]+)', 'cwe\1', 'g'),
         '[^a-z0-9]+')) as w
  where length(w) >= 3
    and w not in ('the','and','for','with','without','when','then','this','that',
                  'user','users','attacker','report','bug','issue','allows',
                  'allow','possible','able','using','used','from','into')
$$;

-- Stamp server identity/time, compute fingerprint, enforce quotas.
-- Advisory lock per Hunter makes parallel inserts count honestly.
create or replace function public.guard_report_insert()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  n_hour int; n_day int; n_open int;
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    new.normalized_asset := public.normalize_asset(new.asset);
    new.report_fingerprint := md5(new.normalized_asset || '|' ||
      lower(coalesce(new.category, '')) || '|' || lower(coalesce(new.cwe_id, '')) || '|' ||
      array_to_string(public.report_tokens(new.root_cause || ' ' || new.impact), '.'));
    return new;
  end if;

  new.id := gen_random_uuid();
  new.created_at := now();
  new.updated_at := now();
  new.status := 'submitted';
  new.approved_tier := null;
  new.normalized_asset := public.normalize_asset(new.asset);
  new.report_fingerprint := md5(new.normalized_asset || '|' ||
    lower(coalesce(new.category, '')) || '|' || lower(coalesce(new.cwe_id, '')) || '|' ||
    array_to_string(public.report_tokens(new.root_cause || ' ' || new.impact), '.'));

  perform pg_advisory_xact_lock(hashtextextended(new.researcher_id::text, 7));

  select count(*) into n_hour from public.reports
   where researcher_id = new.researcher_id and project_id = new.project_id
     and created_at > now() - interval '1 hour';
  if n_hour >= 3 then
    raise exception 'submit limit: 3 reports per project per hour — wait, then submit';
  end if;
  select count(*) into n_day from public.reports
   where researcher_id = new.researcher_id
     and created_at > now() - interval '1 day';
  if n_day >= 10 then
    raise exception 'submit limit: 10 reports per day — wait, then submit';
  end if;
  select count(*) into n_open from public.reports
   where researcher_id = new.researcher_id
     and status::text in ('submitted','triaging','needs_info','approved','retesting');
  if n_open >= 20 then
    raise exception 'submit limit: 20 open reports — resolve some first';
  end if;
  return new;
end $$;
drop trigger if exists guard_report_insert on public.reports;
create trigger guard_report_insert before insert on public.reports
  for each row execute function public.guard_report_insert();

-- Backfill fingerprints for existing rows (owner/SQL path).
update public.reports set
  normalized_asset = public.normalize_asset(asset),
  report_fingerprint = md5(public.normalize_asset(asset) || '|' ||
    lower(coalesce(category, '')) || '|' || lower(coalesce(cwe_id, '')) || '|' ||
    array_to_string(public.report_tokens(root_cause || ' ' || impact), '.'))
where normalized_asset = '' or report_fingerprint = '';

create index if not exists reports_fingerprint_idx
  on public.reports (project_id, report_fingerprint);
create index if not exists reports_normalized_asset_idx
  on public.reports (project_id, normalized_asset);
create index if not exists reports_hunter_created_idx
  on public.reports (researcher_id, created_at desc);

-- Evidence immutability now covers root_cause/cwe_id/fingerprint:
-- nobody rewrites the signals after seeing a duplicate verdict.
create or replace function public.guard_report_evidence_intel()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  if new.root_cause is distinct from old.root_cause
     or new.cwe_id is distinct from old.cwe_id
     or new.normalized_asset is distinct from old.normalized_asset
     or new.report_fingerprint is distinct from old.report_fingerprint then
    raise exception 'report evidence is immutable; only lifecycle fields may change';
  end if;
  return new;
end $$;
drop trigger if exists guard_report_evidence_intel on public.reports;
create trigger guard_report_evidence_intel before update on public.reports
  for each row execute function public.guard_report_evidence_intel();

-- Every money-moving / terminal decision needs a written reason,
-- including approve: tier without reason is manipulation surface.
create or replace function public.guard_decision_reason()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.decision in ('approved','rejected','duplicate','needs_info')
     and char_length(btrim(coalesce(new.reason, ''))) < 3 then
    raise exception 'a written decision reason is required for %', new.decision;
  end if;
  return new;
end $$;
drop trigger if exists guard_decision_reason on public.report_decisions;
create trigger guard_decision_reason before insert on public.report_decisions
  for each row execute function public.guard_decision_reason();

-- Project creation spam limit for Project Owners (3/day).
create or replace function public.guard_project_insert()
returns trigger language plpgsql security definer set search_path = public as $$
declare n_day int;
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  new.created_at := now();
  perform pg_advisory_xact_lock(hashtextextended(new.owner_id::text, 11));
  select count(*) into n_day from public.projects
   where owner_id = new.owner_id and created_at > now() - interval '1 day';
  if n_day >= 3 then
    raise exception 'project limit: 3 new projects per day';
  end if;
  return new;
end $$;
drop trigger if exists guard_project_insert on public.projects;
create trigger guard_project_insert before insert on public.projects
  for each row execute function public.guard_project_insert();

-- Possible duplicates for staff only. Hunters never learn that another
-- report exists; Owner/assigned Triager get score + reasons, no ask.
create or replace function public.possible_duplicate_reports(p_report_id uuid)
returns table (
  report_id uuid, title text, status text, created_at timestamptz,
  score int, reasons text[], resolved_original boolean
) language plpgsql stable security definer set search_path = public as $$
declare r public.reports;
begin
  select * into r from public.reports where id = p_report_id;
  if not found then raise exception 'report not found'; end if;
  if r.project_id is null
     or not (public.owns_project(r.project_id)
             or public.is_project_admin(r.project_id)) then
    raise exception 'only the Project Owner or an assigned Triager can see duplicate candidates';
  end if;
  return query
  with cand as (
    select c.*,
      (case when c.normalized_asset <> '' and c.normalized_asset = r.normalized_asset
            then 34 else 0 end
       + case when lower(c.category) = lower(r.category) and c.category <> ''
            then 14 else 0 end
       + case when lower(c.cwe_id) = lower(r.cwe_id) and c.cwe_id <> ''
            then 12 else 0 end
       + case when c.report_fingerprint = r.report_fingerprint
                   and c.report_fingerprint <> '' then 32 else 0 end
       + least(20, 4 * coalesce((
           select count(*) from unnest(public.report_tokens(c.root_cause || ' ' || c.impact)) w
           where w = any(public.report_tokens(r.root_cause || ' ' || r.impact))
         ), 0)::int)
      ) as raw_score
    from public.reports c
    where c.project_id = r.project_id
      and c.id <> r.id
      and c.created_at <= r.created_at
  )
  select c.id, c.title, c.status::text, c.created_at,
         least(100, c.raw_score)::int,
         array_remove(array[
           case when c.normalized_asset = r.normalized_asset and c.normalized_asset <> ''
                then 'same affected asset' end,
           case when lower(c.category) = lower(r.category) and c.category <> ''
                then 'same category' end,
           case when lower(c.cwe_id) = lower(r.cwe_id) and c.cwe_id <> ''
                then 'same ' || upper(c.cwe_id) end,
           case when c.report_fingerprint = r.report_fingerprint and c.report_fingerprint <> ''
                then 'identical structured fingerprint' end
         ], null),
         c.status::text = 'resolved'
  from cand c
  where c.raw_score >= 45
  order by c.raw_score desc, c.created_at asc
  limit 5;
end $$;
revoke all on function public.possible_duplicate_reports(uuid) from public;
grant execute on function public.possible_duplicate_reports(uuid) to authenticated;


-- ---- QC hardening (same migration, run after lifecycle) ----
-- Closes direct-API preset/bypass paths found in QC audit:
-- preset approved reports, direct Triager UPDATE without audit,
-- caps bait-and-switch after vault set, preset disputes/projects,
-- duplicate-point farming, report-chat spam, email flooding, and
-- missing email alerts for submitted/status/dispute/attachment events.

-- 1) Insert guard also clears every lifecycle preset.
create or replace function public.guard_report_insert()
returns trigger language plpgsql security definer set search_path = public as $$
declare n_hour int; n_day int; n_open int;
begin
  new.normalized_asset := public.normalize_asset(new.asset);
  new.report_fingerprint := md5(new.normalized_asset || '|' ||
    lower(coalesce(new.category, '')) || '|' || lower(coalesce(new.cwe_id, '')) || '|' ||
    array_to_string(public.report_tokens(new.root_cause || ' ' || new.impact), '.'));
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  new.id := gen_random_uuid();
  new.created_at := now(); new.updated_at := now();
  new.status := 'submitted'; new.approved_tier := null;
  new.duplicate_of := null; new.assigned_to := null;
  new.decision_category := null; new.status_reason := '';
  new.fix_note := ''; new.pre_retest_status := null; new.retest_count := 0;
  new.first_triaged_at := null; new.decided_at := null;
  new.retest_requested_at := null; new.resolved_at := null;
  new.status_changed_at := now();
  perform pg_advisory_xact_lock(hashtextextended(new.researcher_id::text, 7));
  select count(*) into n_hour from public.reports
   where researcher_id = new.researcher_id and project_id = new.project_id
     and created_at > now() - interval '1 hour';
  if n_hour >= 3 then
    raise exception 'submit limit: 3 reports per project per hour — wait, then submit';
  end if;
  select count(*) into n_day from public.reports
   where researcher_id = new.researcher_id and created_at > now() - interval '1 day';
  if n_day >= 10 then
    raise exception 'submit limit: 10 reports per day — wait, then submit';
  end if;
  select count(*) into n_open from public.reports
   where researcher_id = new.researcher_id
     and status::text in ('submitted','triaging','needs_info','approved','retesting');
  if n_open >= 20 then
    raise exception 'submit limit: 20 open reports — resolve some first';
  end if;
  return new;
end $$;

-- 2) Approve/reject sync RPC: assigned Triager only, CAS, reason
-- required, decision log in the same transaction. Then direct
-- UPDATE on reports is revoked from authenticated entirely.
create or replace function public.sync_report_decision(
  p_report_id uuid, p_status text, p_tier int, p_reason text,
  p_expected_status text default null)
returns void language plpgsql security definer set search_path = public as $$
declare r public.reports;
begin
  if p_status not in ('approved','rejected') then
    raise exception 'sync status must be approved/rejected';
  end if;
  if char_length(btrim(coalesce(p_reason,''))) < 3 then
    raise exception 'a written decision reason is required';
  end if;
  if p_status = 'approved' and (p_tier is null or p_tier not between 1 and 4) then
    raise exception 'approved tier must be 1..4';
  end if;
  select * into r from public.reports where id = p_report_id for update;
  if not found then raise exception 'report not found'; end if;
  if r.project_id is null or not public.is_project_admin(r.project_id) then
    raise exception 'only a Triager assigned to this project can decide its reports';
  end if;
  if p_expected_status is not null and r.status::text <> p_expected_status then
    raise exception 'stale report: status moved to %', r.status;
  end if;
  if r.status::text not in ('submitted','triaging','needs_info') then
    raise exception 'report is not open for a decision (status %)', r.status;
  end if;
  update public.reports
     set status = p_status::public.report_status,
         approved_tier = case when p_status='approved' then p_tier else 0 end,
         decision_category = case when p_status='approved' then 'valid' else 'not_applicable' end,
         status_reason = left(btrim(p_reason), 1000),
         assigned_to = coalesce(assigned_to, auth.uid()),
         decided_at = now(), status_changed_at = now(), updated_at = now()
   where id = p_report_id;
  insert into public.report_decisions (report_id, decided_by, decision, tier, reason)
  values (p_report_id, auth.uid(), p_status,
          case when p_status='approved' then p_tier else 0 end,
          left(btrim(p_reason), 1000));
end $$;
revoke all on function public.sync_report_decision(uuid,text,int,text,text) from public;
grant execute on function public.sync_report_decision(uuid,text,int,text,text) to authenticated;
drop policy if exists reports_update_admin on public.reports;
revoke update on public.reports from authenticated;
-- Decision log is RPC-written only from now on.
revoke insert on public.report_decisions from authenticated;

-- 3) Caps/triager/auditor lock once a vault is bound; new projects
-- start draft with no vault (deploy flow sets it via update).
create or replace function public.guard_project_policy_lock()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.id := gen_random_uuid();
    new.created_at := now(); new.updated_at := now();
    new.status := 'draft';
    new.vault_address := null; new.vault_deploy_tx := null;
    new.program_wallet := null;
    return new;
  end if;
  if old.vault_address is not null and (
       new.tier_caps is distinct from old.tier_caps
       or new.triager_address is distinct from old.triager_address
       or new.auditor_address is distinct from old.auditor_address) then
    raise exception 'caps/triager/auditor are locked once a vault is bound; create a new project version';
  end if;
  return new;
end $$;
drop trigger if exists guard_project_policy_lock on public.projects;
create trigger guard_project_policy_lock before insert or update on public.projects
  for each row execute function public.guard_project_policy_lock();

-- 4) Dispute insert cannot preset its outcome.
create or replace function public.guard_dispute_insert()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  new.id := gen_random_uuid(); new.created_at := now();
  new.status := 'open'; new.resolved_by := null;
  new.resolution_reason := null; new.resolved_at := null;
  return new;
end $$;
drop trigger if exists guard_dispute_insert on public.report_disputes;
create trigger guard_dispute_insert before insert on public.report_disputes
  for each row execute function public.guard_dispute_insert();

-- 5) Vault audit events: one row per tx+action. These remain
-- unverified client claims until an indexer verifies them on-chain.
create unique index if not exists vault_events_tx_action_uidx
  on public.vault_events (tx_hash, action) where tx_hash is not null;

-- 6) Report chat rate limit (20/minute, 200/day per sender).
create or replace function public.guard_message_insert()
returns trigger language plpgsql security definer set search_path = public as $$
declare n_min int; n_day int;
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  new.id := gen_random_uuid(); new.created_at := now();
  perform pg_advisory_xact_lock(hashtextextended(new.sender_id::text, 13));
  select count(*) into n_min from public.messages
   where sender_id = new.sender_id and created_at > now() - interval '1 minute';
  if n_min >= 20 then raise exception 'chat rate limit: wait a minute'; end if;
  select count(*) into n_day from public.messages
   where sender_id = new.sender_id and created_at > now() - interval '1 day';
  if n_day >= 200 then raise exception 'chat daily limit reached'; end if;
  return new;
end $$;
drop trigger if exists guard_message_insert on public.messages;
create trigger guard_message_insert before insert on public.messages
  for each row execute function public.guard_message_insert();

-- 7) Duplicate points only when the original is valid, capped at
-- 3 point-earning duplicates per original (anti-farming). Return
-- shape is unchanged from migration-leaderboard.sql.
create or replace function public.hunter_leaderboard(p_limit int default 20)
returns table (
  pseudonym text,
  reputation_points bigint,
  reports_valid bigint,
  accepted_ratio numeric
) language sql stable security definer set search_path = public as $$
  with dup_ranked as (
    select r.*,
      row_number() over (partition by r.duplicate_of order by r.created_at) as dup_rank,
      exists (select 1 from public.reports o
               where o.id = r.duplicate_of
                 and o.status::text in ('approved','claimed','retesting','resolved')) as original_valid
    from public.reports r where r.status::text = 'duplicate'
  ), scored as (
    select r.researcher_id,
      case when r.status::text in ('approved','claimed','retesting','resolved')
           then 10 + 5 * coalesce(r.approved_tier, 0) else 0 end as pts,
      (r.status::text in ('approved','claimed','retesting','resolved')) as is_valid,
      (r.status::text = 'rejected') as is_rejected
    from public.reports r where r.status::text <> 'duplicate'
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

-- 8) Email alerts for every notification kind, not chat only:
-- report_submitted reaches Project Owner + assigned Triagers,
-- status_changed reaches the Hunter, dispute/attachment reach
-- participants (all via the existing notification triggers).
-- Email carries no report title/body/amount; Edge Function links
-- back to the role page/project. Global recipient caps stop a
-- many-thread flood from burning the Brevo trial quota.
alter table public.email_outbox
  drop constraint if exists email_outbox_kind_check;
alter table public.email_outbox
  add constraint email_outbox_kind_check check (kind in
    ('message','project_message','report_submitted','status_changed',
     'dispute_filed','attachment_added'));
create or replace function public.enqueue_chat_email()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  p public.profiles%rowtype;
  thread_key text := coalesce(new.report_id::text, new.project_id::text, 'none');
  proj_id uuid := new.project_id;
  n_hour int; n_day int;
begin
  if new.kind not in ('message','project_message','report_submitted',
                      'status_changed','dispute_filed','attachment_added') then
    return new;
  end if;
  select * into p from public.profiles where id = new.user_id;
  if not found or p.email is null or btrim(p.email) = ''
     or p.email_chat_notifications is not true then
    return new;
  end if;
  if proj_id is null and new.report_id is not null then
    select project_id into proj_id from public.reports where id = new.report_id;
  end if;
  -- Serialize per recipient so global caps count honestly in parallel.
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 17));
  select count(*) into n_hour from public.email_outbox
   where user_id = new.user_id and created_at > now() - interval '1 hour';
  if n_hour >= 6 then return new; end if;
  select count(*) into n_day from public.email_outbox
   where user_id = new.user_id and created_at > now() - interval '1 day';
  if n_day >= 20 then return new; end if;
  -- Rolling 15-minute window: at most one queued alert per
  -- user/kind/thread in any 15 minutes.
  if exists (
    select 1 from public.email_outbox
     where user_id = new.user_id and kind = new.kind
       and coalesce(report_id::text, project_id::text, 'none') = thread_key
       and created_at > now() - interval '15 minutes') then
    return new;
  end if;
  insert into public.email_outbox
    (user_id, kind, project_id, report_id, dedupe_key)
  values (new.user_id, new.kind, proj_id, new.report_id, new.id::text)
  on conflict (dedupe_key) do nothing;
  return new;
end $$;
revoke all on function public.enqueue_chat_email() from public, anon, authenticated;
drop trigger if exists enqueue_chat_email on public.notifications;
create trigger enqueue_chat_email after insert on public.notifications
  for each row execute function public.enqueue_chat_email();
