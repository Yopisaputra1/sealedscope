-- Platform completion batch (run once in Supabase SQL Editor, after
-- migration-triage-tools.sql and migration-tx-verification.sql).
-- Idempotent: safe to re-run. Also appended to schema.sql.
--
-- Contents:
--   1. project_watchlist — server-side bookmarks, own-row RLS only.
--   2. Public Hunter profile opt-in (bio/skills) + hall_of_fame() +
--      hunter_public_profile(pseudonym). Aggregates are chain-verified
--      only (same scoring as hunter_leaderboard); no email, wallet,
--      amount, tier or report title ever leaves these RPCs.
--   3. Program (Project Owner) global-power tightening — see audit
--      notes in section 3. Owner power is scoped to projects where
--      owner_id = auth.uid(); assigned-Triager and Hunter-own paths
--      are untouched.
--   4. Attachment storage quotas enforced server-side (declared bytes
--      cross-checked against the real storage object when present).
--   5. email_outbox dead-letter + fail RPC + capped exponential
--      backoff; optional pg_cron/pg_net scheduling, guarded.
--   6. Read-only API keys (SHA-256 hash only, plaintext shown once)
--      and project webhooks (secret server-only, HMAC delivery by
--      the platform-api Edge Function).
--   7. 2FA: no backend table needed — Supabase Auth MFA (TOTP) is a
--      frontend enroll/challenge flow; see SUPABASE-SETUP.md.
--
-- Nothing here is live until this file is run in the SQL Editor and
-- the platform-api Edge Function is deployed.

create extension if not exists pgcrypto;

-- ============================================================
-- 1) project_watchlist: own-row only, visible projects only
-- ============================================================
-- A user may watch a project they can already see: public+active,
-- their own project (any status), a project they triage (assigned
-- Triager), or a private project they were invited to. Watching a
-- private project you cannot see is rejected by RLS, so the
-- watchlist cannot be used to probe private program existence
-- (insert fails the same way for missing and invisible projects).
create table if not exists public.project_watchlist (
  user_id uuid not null references public.profiles (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, project_id)
);
create index if not exists project_watchlist_user_idx
  on public.project_watchlist (user_id, created_at desc);

create or replace function public.can_watch_project(pid uuid)
returns boolean language sql stable security definer
set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from public.projects p
     where p.id = pid
       and ((p.status = 'active' and p.visibility = 'public')
            or p.owner_id = auth.uid()
            or public.is_project_admin(pid)
            or (p.status in ('active', 'paused', 'closed')
                and public.is_invited_hunter(pid))))
$$;
revoke all on function public.can_watch_project(uuid) from public, anon;
grant execute on function public.can_watch_project(uuid) to authenticated;

-- Spam guard: at most 200 watched projects per user, serialized per
-- user so parallel inserts cannot all pass the count check.
create or replace function public.guard_watchlist_cap()
returns trigger language plpgsql security definer
set search_path = public as $$
begin
  perform pg_advisory_xact_lock(
    hashtextextended('watchlist:' || new.user_id::text, 31));
  if (select count(*) from public.project_watchlist
       where user_id = new.user_id) >= 200 then
    raise exception 'watchlist limit reached (200 projects)';
  end if;
  new.created_at := now();
  return new;
end $$;
revoke all on function public.guard_watchlist_cap()
  from public, anon, authenticated;
drop trigger if exists guard_watchlist_cap on public.project_watchlist;
create trigger guard_watchlist_cap before insert
  on public.project_watchlist
  for each row execute function public.guard_watchlist_cap();

alter table public.project_watchlist enable row level security;
drop policy if exists project_watchlist_select on public.project_watchlist;
create policy project_watchlist_select on public.project_watchlist
  for select to authenticated
  using (user_id = auth.uid());
drop policy if exists project_watchlist_insert on public.project_watchlist;
create policy project_watchlist_insert on public.project_watchlist
  for insert to authenticated
  with check (user_id = auth.uid()
              and public.can_watch_project(project_id));
drop policy if exists project_watchlist_delete on public.project_watchlist;
create policy project_watchlist_delete on public.project_watchlist
  for delete to authenticated
  using (user_id = auth.uid());
-- No UPDATE policy: a watch row is immutable, unwatch = delete.
revoke all on public.project_watchlist from public, anon;
grant select, insert, delete on public.project_watchlist to authenticated;

-- ============================================================
-- 2) Public Hunter profile (opt-in) + hall of fame
-- ============================================================
-- bio already exists (<= 280). Add skills (<= 10 items, each
-- 1..32 chars) and public_profile opt-in, default FALSE: nobody is
-- publicly profiled until they explicitly turn it on.
alter table public.profiles
  add column if not exists bio text
    check (bio is null or char_length(bio) <= 280),
  add column if not exists skills text[] not null default '{}',
  add column if not exists public_profile boolean not null default false;

create or replace function public.valid_skills(v text[])
returns boolean language sql immutable as $$
  select v is not null
     and coalesce(cardinality(v), 0) <= 10
     and not exists (
       select 1 from unnest(v) s
        where char_length(btrim(s)) not between 1 and 32)
$$;
-- authenticated KEEPS execute: profiles_skills_check is evaluated
-- as the invoking role, so revoking it made every legitimate
-- profile UPDATE (even display_name only) fail 403. Safe to grant:
-- immutable pure validator of its argument, no table access.
revoke all on function public.valid_skills(text[])
  from public, anon;
grant execute on function public.valid_skills(text[])
  to authenticated;

do $$ begin
  alter table public.profiles
    add constraint profiles_skills_check
    check (public.valid_skills(skills));
exception when duplicate_object then null; end $$;

-- Sanitizer shared by the trigger (direct UPDATE path) and the RPC:
-- strip control characters and angle brackets, collapse whitespace.
-- Length/count limits are REJECTED, never silently truncated, so the
-- user sees an honest error instead of a mangled profile.
create or replace function public.sanitize_public_text(v text)
returns text language sql immutable as $$
  select nullif(btrim(regexp_replace(
    regexp_replace(coalesce(v, ''), '[[:cntrl:]<>]', ' ', 'g'),
    '\s+', ' ', 'g')), '')
$$;
revoke all on function public.sanitize_public_text(text)
  from public, anon, authenticated;

create or replace function public.guard_public_profile_fields()
returns trigger language plpgsql security definer
set search_path = public as $$
declare
  cleaned text[];
begin
  new.bio := public.sanitize_public_text(new.bio);
  if new.bio is not null and char_length(new.bio) > 280 then
    raise exception 'bio must be at most 280 characters';
  end if;
  select coalesce(array_agg(s order by ord), '{}')
    into cleaned
    from (
      select distinct on (lower(s)) s, ord
        from (
          select public.sanitize_public_text(x) as s, ord
            from unnest(coalesce(new.skills, '{}'))
              with ordinality as t(x, ord)
           where public.sanitize_public_text(x) is not null
        ) raw
       order by lower(s), ord
    ) dedup;
  if coalesce(cardinality(cleaned), 0) > 10 then
    raise exception 'at most 10 skills';
  end if;
  if exists (select 1 from unnest(cleaned) s
              where char_length(s) > 32) then
    raise exception 'each skill must be at most 32 characters';
  end if;
  new.skills := cleaned;
  new.public_profile := coalesce(new.public_profile, false);
  return new;
end $$;
revoke all on function public.guard_public_profile_fields()
  from public, anon, authenticated;
drop trigger if exists guard_public_profile_fields on public.profiles;
create trigger guard_public_profile_fields
  before insert or update of bio, skills, public_profile
  on public.profiles
  for each row execute function public.guard_public_profile_fields();

-- Own-row column grants: the profile owner may edit these directly
-- (RLS profiles_select/update_own + the guard trigger still apply),
-- or use the RPC below for one validated round-trip.
grant update (skills, public_profile) on public.profiles to authenticated;

create or replace function public.update_my_public_profile(
  p_bio text, p_skills text[], p_public_profile boolean)
returns table (bio text, skills text[], public_profile boolean)
language plpgsql security definer set search_path = public as $$
declare
  row public.profiles;
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;
  update public.profiles p
     set bio = p_bio,
         skills = coalesce(p_skills, '{}'),
         public_profile = coalesce(p_public_profile, false)
   where p.id = auth.uid()
  returning p.* into row;
  if not found then raise exception 'profile not found'; end if;
  return query select row.bio, row.skills, row.public_profile;
end $$;
revoke all on function public.update_my_public_profile(text, text[], boolean)
  from public, anon;
grant execute on function public.update_my_public_profile(text, text[], boolean)
  to authenticated;

-- Hall of fame = the existing chain-verified leaderboard, wider cap.
-- hunter_leaderboard() already counts ONLY chain_tx_verifications
-- approve/claim rows (flat 10 pts, duplicate-of-verified 2 pts,
-- capped 3 per original) and returns pseudonym + aggregates only.
create or replace function public.hall_of_fame(p_limit int default 50)
returns table (
  pseudonym text,
  reputation_points bigint,
  reports_valid bigint,
  accepted_ratio numeric
) language sql stable security definer set search_path = public as $$
  select * from public.hunter_leaderboard(
    least(greatest(coalesce(p_limit, 50), 1), 100))
$$;
revoke all on function public.hall_of_fame(int) from public;
grant execute on function public.hall_of_fame(int) to anon, authenticated;

-- One Hunter's public profile by pseudonym. bio/skills are returned
-- ONLY when that Hunter opted in (public_profile = true); a Hunter
-- who did not opt in is indistinguishable from a missing pseudonym.
-- Pseudonyms are not unique, so this returns one row per matching
-- opted-in Hunter. Stats use the same chain-verified scoring as
-- hunter_leaderboard(), computed for the matched profile(s) so a
-- Hunter ranked below the leaderboard cap still resolves.
create or replace function public.hunter_public_profile(p_pseudonym text)
returns table (
  pseudonym text,
  bio text,
  skills text[],
  reputation_points bigint,
  reports_valid bigint,
  accepted_ratio numeric
) language sql stable security definer set search_path = public as $$
  with matched as (
    select p.id, nullif(btrim(p.display_name), '') as pseudonym,
           p.bio, p.skills
      from public.profiles p
     where p.role = 'researcher'
       and p.public_profile is true
       and p_pseudonym is not null
       and lower(btrim(p.display_name)) = lower(btrim(p_pseudonym))
  ), scored as (
    select r.researcher_id,
      case
        when exists (select 1 from public.chain_tx_verifications v
                      where v.report_id = r.id
                        and v.action in ('approve', 'claim')) then 10
        when r.status::text = 'duplicate'
             and exists (select 1 from public.chain_tx_verifications v
                          where v.report_id = r.duplicate_of
                            and v.action in ('approve', 'claim'))
             and (select count(*) from public.reports d
                   where d.duplicate_of = r.duplicate_of
                     and d.status::text = 'duplicate'
                     and d.created_at <= r.created_at) <= 3 then 2
        else 0 end as pts,
      exists (select 1 from public.chain_tx_verifications v
               where v.report_id = r.id
                 and v.action in ('approve', 'claim')) as is_valid,
      exists (select 1 from public.chain_tx_verifications v
               where v.report_id = r.id
                 and v.action = 'reject') as is_rejected
      from public.reports r
      join matched m on m.id = r.researcher_id
  )
  select m.pseudonym, m.bio, m.skills,
    coalesce(sum(s.pts), 0)::bigint,
    count(*) filter (where s.is_valid)::bigint,
    case when count(*) filter (where s.is_valid or s.is_rejected) = 0
         then null
         else round(count(*) filter (where s.is_valid)::numeric
              / count(*) filter (where s.is_valid or s.is_rejected), 3)
    end
    from matched m
    left join scored s on s.researcher_id = m.id
   group by m.id, m.pseudonym, m.bio, m.skills
   order by 4 desc, 5 desc
   limit 10
$$;
revoke all on function public.hunter_public_profile(text) from public;
grant execute on function public.hunter_public_profile(text)
  to anon, authenticated;

-- ============================================================
-- 3) Program (Project Owner) global-power audit + tightening
-- ============================================================
-- AUDIT (schema.sql before this migration):
-- Already project-scoped, left untouched:
--   * projects_insert/update: owner_id = auth.uid() + approved.
--   * reports_select via can_access_report: researcher, project
--     owner (owns_project), or assigned Triager only.
--   * project_admins / project_hunters manage: owns_project only.
--   * owner_dashboard() / my_profile() Program branch: every query
--     filters pr.owner_id = auth.uid().
--   * set_project_submissions(), possible_duplicate_reports():
--     owns_project / assigned Triager only.
-- Global (any approved Program, even with no project, over ALL
-- users/projects) — tightened below:
--   a. list_hunters() returned EVERY Hunter's email to any Owner.
--      Now: only Hunters already connected to the caller's OWN
--      projects (invited or submitted there). Inviting a brand-new
--      Hunter no longer needs email enumeration:
--      invite_hunter_to_project(project, pseudonym) resolves an
--      exact pseudonym server-side for the project owner only.
--   b. list_admins() returned EVERY Triager's email. Now: only
--      Triagers assigned to the caller's OWN projects. The assign
--      picker uses list_assignable_triagers_for_project(project),
--      which returns id + pseudonym only (no email) and requires
--      owns_project.
--   c. role_audit_select let any Owner read every role decision.
--      Now: only decisions the caller made or that target them.
--   d. Role decisions (approve/reject/revoke Triager, approve/
--      reject Owner) are platform governance, not project data;
--      they stay available to approved Owners (product design:
--      Owners vet Triagers/Owners, first Owner bootstrapped in
--      SQL) BUT now require the caller to actually own at least
--      one project, and the pending-request lists no longer expose
--      requester emails (pseudonym + request time only; the email
--      column is kept for response-shape compatibility and is
--      always null). Assigned-Triager powers and Hunter-own paths
--      do not depend on any of these RPCs and are unchanged.

create or replace function public.owns_any_project()
returns boolean language sql stable security definer
set search_path = public as $$
  select public.is_approved_program() and exists (
    select 1 from public.projects where owner_id = auth.uid())
$$;
revoke all on function public.owns_any_project() from public, anon;
grant execute on function public.owns_any_project() to authenticated;

-- (a) Hunters connected to my own projects only.
create or replace function public.list_hunters()
returns table (id uuid, email text, display_name text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_approved_program() then
    raise exception 'only an approved Project Owner can list Hunters';
  end if;
  return query
    select p.id, p.email, p.display_name
      from public.profiles p
     where p.role = 'researcher'
       and (exists (select 1 from public.project_hunters ph
                     join public.projects pr on pr.id = ph.project_id
                    where ph.hunter_id = p.id
                      and pr.owner_id = auth.uid())
            or exists (select 1 from public.reports r
                        join public.projects pr on pr.id = r.project_id
                       where r.researcher_id = p.id
                         and pr.owner_id = auth.uid()))
     order by p.email asc nulls last;
end $$;
revoke all on function public.list_hunters() from public, anon;
grant execute on function public.list_hunters() to authenticated;

-- Invite by exact pseudonym: owner-only, no email enumeration.
-- Ambiguous pseudonym (two Hunters, same name) fails closed.
create or replace function public.invite_hunter_to_project(
  p_project_id uuid, p_pseudonym text)
returns uuid language plpgsql security definer
set search_path = public as $$
declare
  matches uuid[];
begin
  if not public.owns_project(p_project_id) then
    raise exception 'only the Project Owner of this project can invite Hunters';
  end if;
  select array_agg(p.id) into matches
    from public.profiles p
   where p.role = 'researcher'
     and lower(btrim(p.display_name)) = lower(btrim(coalesce(p_pseudonym, '')));
  if matches is null or cardinality(matches) = 0 then
    raise exception 'no Hunter with that pseudonym';
  end if;
  if cardinality(matches) > 1 then
    raise exception 'pseudonym is ambiguous — ask the Hunter to pick a unique pseudonym';
  end if;
  insert into public.project_hunters (project_id, hunter_id, invited_by)
  values (p_project_id, matches[1], auth.uid())
  on conflict (project_id, hunter_id) do nothing;
  return matches[1];
end $$;
revoke all on function public.invite_hunter_to_project(uuid, text)
  from public, anon;
grant execute on function public.invite_hunter_to_project(uuid, text)
  to authenticated;

-- (b) Triagers assigned to my own projects only.
create or replace function public.list_admins()
returns table (id uuid, email text, display_name text,
               role_decided_by uuid, role_decided_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_approved_program() then
    raise exception 'only an approved Program can list Admins';
  end if;
  return query
    select p.id, p.email, p.display_name,
           p.role_decided_by, p.role_decided_at
      from public.profiles p
     where p.role = 'admin' and p.role_status = 'approved'
       and exists (select 1 from public.project_admins pa
                    join public.projects pr on pr.id = pa.project_id
                   where pa.admin_id = p.id
                     and pr.owner_id = auth.uid())
     order by p.email asc nulls last;
end $$;
revoke all on function public.list_admins() from public, anon;
grant execute on function public.list_admins() to authenticated;

-- Assign picker for ONE of my projects: pseudonyms only, no email.
create or replace function public.list_assignable_triagers_for_project(
  p_project_id uuid)
returns table (id uuid, display_name text, assigned boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.owns_project(p_project_id) then
    raise exception 'only the Project Owner of this project can list assignable Triagers';
  end if;
  return query
    select p.id, p.display_name,
           exists (select 1 from public.project_admins pa
                    where pa.project_id = p_project_id
                      and pa.admin_id = p.id)
      from public.profiles p
     where p.role = 'admin' and p.role_status = 'approved'
     order by p.display_name asc nulls last;
end $$;
revoke all on function public.list_assignable_triagers_for_project(uuid)
  from public, anon;
grant execute on function public.list_assignable_triagers_for_project(uuid)
  to authenticated;

-- (c) Role audit: own decisions / decisions about me only.
drop policy if exists role_audit_select on public.role_audit;
create policy role_audit_select on public.role_audit
  for select to authenticated
  using (decided_by = auth.uid() or target_id = auth.uid());

-- (d) Pending lists: no requester emails; caller must own a project.
create or replace function public.list_pending_admin_requests()
returns table (id uuid, email text, display_name text,
               role_requested_at timestamptz, expired boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.owns_any_project() then
    raise exception 'only an approved Project Owner with a project can list Admin requests';
  end if;
  return query
    select p.id, null::text, p.display_name, p.role_requested_at,
           p.role_requested_at < now() - interval '14 days'
      from public.profiles p
     where p.role = 'researcher' and p.requested_role = 'admin'
       and p.role_status = 'pending'
     order by p.role_requested_at asc;
end $$;
revoke all on function public.list_pending_admin_requests() from public, anon;
grant execute on function public.list_pending_admin_requests() to authenticated;

create or replace function public.list_pending_program_requests()
returns table (id uuid, email text, display_name text,
               role_requested_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.owns_any_project() then
    raise exception 'only an approved Project Owner with a project can list Project Owner requests';
  end if;
  return query
    select p.id, null::text, p.display_name, p.role_requested_at
      from public.profiles p
     where p.role = 'researcher' and p.requested_role = 'program'
       and p.role_status = 'pending'
       and p.id <> auth.uid()
     order by p.role_requested_at asc;
end $$;
revoke all on function public.list_pending_program_requests() from public, anon;
grant execute on function public.list_pending_program_requests() to authenticated;

-- Role decisions additionally require owning a project. Transition
-- rules, self-decision ban, expiry and role_audit logging are
-- unchanged from migration-program-adds-admin / triage-tools.
create or replace function public.decide_admin_request(
  target uuid, approve boolean)
returns public.profiles
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := auth.uid();
  tgt public.profiles;
begin
  if actor is null or not public.owns_any_project() then
    raise exception 'only an approved Project Owner with a project can decide Admin requests';
  end if;
  if target = actor then
    raise exception 'Program cannot decide its own role request';
  end if;
  select * into tgt from public.profiles where id = target for update;
  if not found then raise exception 'profile not found'; end if;
  if tgt.role <> 'researcher' or tgt.requested_role <> 'admin'
     or tgt.role_status <> 'pending' then
    raise exception 'not a pending Admin request';
  end if;
  if approve and tgt.role_requested_at < now() - interval '14 days' then
    raise exception 'Admin request expired (14 days) — reject it and ask them to re-request';
  end if;
  perform set_config('app.role_decision', '1', true);
  update public.profiles set
    role = case when approve then 'admin'::public.app_role
                else 'researcher'::public.app_role end,
    requested_role = case when approve then 'admin'::public.app_role
                          else 'researcher'::public.app_role end,
    role_status = 'approved',
    role_decided_by = actor,
    role_decided_at = now()
  where id = target
  returning * into tgt;
  insert into public.role_audit
    (target_id, requested_role, decision, decided_by)
  values (target, 'admin',
          case when approve then 'approved' else 'rejected' end, actor);
  return tgt;
end $$;
revoke all on function public.decide_admin_request(uuid, boolean)
  from public, anon, authenticated;

create or replace function public.revoke_admin(target uuid)
returns public.profiles
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := auth.uid();
  tgt public.profiles;
begin
  if actor is null or not public.owns_any_project() then
    raise exception 'only an approved Project Owner with a project can revoke an Admin';
  end if;
  if target = actor then
    raise exception 'Program cannot revoke itself';
  end if;
  select * into tgt from public.profiles where id = target for update;
  if not found then raise exception 'profile not found'; end if;
  if tgt.role <> 'admin' or tgt.role_status <> 'approved' then
    raise exception 'not an approved Admin';
  end if;
  perform set_config('app.role_decision', '1', true);
  update public.profiles set
    role = 'researcher', requested_role = 'researcher',
    role_status = 'approved', role_decided_by = actor,
    role_decided_at = now()
  where id = target
  returning * into tgt;
  insert into public.role_audit
    (target_id, requested_role, decision, decided_by)
  values (target, 'admin', 'revoked', actor);
  return tgt;
end $$;
revoke all on function public.revoke_admin(uuid) from public, anon;
grant execute on function public.revoke_admin(uuid) to authenticated;

create or replace function public.decide_program_request(
  target uuid, approve boolean)
returns public.profiles
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := auth.uid();
  tgt public.profiles;
begin
  if actor is null or not public.owns_any_project() then
    raise exception 'only an approved Project Owner with a project can decide Project Owner requests';
  end if;
  if target = actor then
    raise exception 'Project Owner cannot decide its own role request';
  end if;
  select * into tgt from public.profiles where id = target for update;
  if not found then raise exception 'profile not found'; end if;
  if tgt.role <> 'researcher' or tgt.requested_role <> 'program'
     or tgt.role_status <> 'pending' then
    raise exception 'not a pending Project Owner request';
  end if;
  perform set_config('app.role_decision', '1', true);
  update public.profiles set
    role = case when approve then 'program'::public.app_role
                else 'researcher'::public.app_role end,
    requested_role = case when approve then 'program'::public.app_role
                          else 'researcher'::public.app_role end,
    role_status = 'approved',
    role_decided_by = actor,
    role_decided_at = now()
  where id = target
  returning * into tgt;
  insert into public.role_audit
    (target_id, requested_role, decision, decided_by)
  values (target, 'program',
          case when approve then 'approved' else 'rejected' end, actor);
  return tgt;
end $$;
revoke all on function public.decide_program_request(uuid, boolean)
  from public, anon, authenticated;

-- ============================================================
-- 4) Attachment storage quotas (server-side)
-- ============================================================
-- Caps (bytes): per file 10 MiB (bucket file_size_limit already
-- enforces this in Storage), per report 10 files AND 50 MiB total,
-- per project 500 MiB total, per uploader 250 MiB total. The
-- metadata row is inserted after the object upload, so when the
-- storage object exists its real size wins over the client-declared
-- size_bytes (a client cannot under-declare to dodge the quota).
-- Advisory locks are always taken report -> project -> uploader,
-- so concurrent inserts serialize without deadlock ordering risk.
create index if not exists report_attachments_uploader_idx
  on public.report_attachments (uploader_id);

create or replace function public.guard_attachment_count()
returns trigger language plpgsql security definer
set search_path = public as $$
declare
  pid uuid;
  actual_bytes bigint;
  report_files bigint;
  report_bytes bigint;
  project_bytes bigint;
  uploader_bytes bigint;
begin
  if new.storage_path not like new.report_id::text || '/%'
     or new.storage_path like '%..%' then
    raise exception 'storage_path must start with the report id folder';
  end if;
  if new.size_bytes is null or new.size_bytes <= 0
     or new.size_bytes > 10485760 then
    raise exception 'attachment must be between 1 byte and 10 MB';
  end if;
  select project_id into pid from public.reports where id = new.report_id;
  -- Real object size, when the upload already landed in Storage.
  select nullif(o.metadata ->> 'size', '')::bigint into actual_bytes
    from storage.objects o
   where o.bucket_id = 'report-attachments'
     and o.name = new.storage_path
   limit 1;
  if actual_bytes is not null then
    if actual_bytes <= 0 or actual_bytes > 10485760 then
      raise exception 'attachment must be between 1 byte and 10 MB';
    end if;
    new.size_bytes := actual_bytes;
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended(new.report_id::text, 23));
  if pid is not null then
    perform pg_advisory_xact_lock(
      hashtextextended('attach-project:' || pid::text, 23));
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('attach-uploader:' || new.uploader_id::text, 23));
  select count(*), coalesce(sum(size_bytes), 0)
    into report_files, report_bytes
    from public.report_attachments where report_id = new.report_id;
  if report_files >= 10 then
    raise exception 'attachment limit reached for this report (10 files)';
  end if;
  if report_bytes + new.size_bytes > 52428800 then
    raise exception 'attachment storage limit reached for this report (50 MB total)';
  end if;
  if pid is not null then
    select coalesce(sum(a.size_bytes), 0) into project_bytes
      from public.report_attachments a
      join public.reports r on r.id = a.report_id
     where r.project_id = pid;
    if project_bytes + new.size_bytes > 524288000 then
      raise exception 'attachment storage limit reached for this project (500 MB total)';
    end if;
  end if;
  select coalesce(sum(size_bytes), 0) into uploader_bytes
    from public.report_attachments where uploader_id = new.uploader_id;
  if uploader_bytes + new.size_bytes > 262144000 then
    raise exception 'attachment storage limit reached for your account (250 MB total)';
  end if;
  return new;
end $$;
revoke all on function public.guard_attachment_count()
  from public, anon, authenticated;
drop trigger if exists guard_attachment_count on public.report_attachments;
create trigger guard_attachment_count before insert
  on public.report_attachments
  for each row execute function public.guard_attachment_count();

-- ============================================================
-- 5) email_outbox: dead-letter + capped exponential backoff
-- ============================================================
-- attempts / next_attempt_at / last_error / claimed_at already
-- exist. This adds an explicit dead_letter terminal state (instead
-- of overloading 'failed'), max_attempts, dead_letter_at, a
-- dedicated fail RPC, and backoff 5m -> 10m -> 20m -> 40m capped
-- at 6 hours. All claim/fail/complete/requeue RPCs are
-- service-role only; clients have no grant on the table at all.
alter table public.email_outbox
  add column if not exists max_attempts int not null default 5
    check (max_attempts between 1 and 10),
  add column if not exists dead_letter_at timestamptz;
alter table public.email_outbox
  drop constraint if exists email_outbox_status_check;
alter table public.email_outbox
  add constraint email_outbox_status_check
  check (status in ('pending', 'sending', 'sent', 'failed',
                    'skipped', 'dead_letter'));
update public.email_outbox
   set status = 'dead_letter',
       dead_letter_at = coalesce(dead_letter_at, now())
 where status = 'failed' and attempts >= max_attempts;
create index if not exists email_outbox_dead_letter_idx
  on public.email_outbox (status, dead_letter_at)
  where status = 'dead_letter';

create or replace function public.claim_email_outbox(p_limit int default 20)
returns setof public.email_outbox
language plpgsql security definer set search_path = public as $$
begin
  -- Died on the final claim: dead-letter, never reclaimable.
  update public.email_outbox
     set status = 'dead_letter', dead_letter_at = now(),
         last_error = coalesce(last_error, 'claim expired on final attempt')
   where status = 'sending' and attempts >= max_attempts
     and (claimed_at is null
          or claimed_at < now() - interval '10 minutes');
  return query
  update public.email_outbox o
     set status = 'sending', attempts = o.attempts + 1,
         claimed_at = now()
   where o.id in (
     select id from public.email_outbox
      where ((status in ('pending', 'failed')
              and next_attempt_at <= now())
             or (status = 'sending'
                 and (claimed_at is null
                      or claimed_at < now() - interval '10 minutes')))
        and attempts < max_attempts
      order by created_at
      limit greatest(1, least(coalesce(p_limit, 20), 50))
      for update skip locked)
  returning o.*;
end $$;
revoke all on function public.claim_email_outbox(int)
  from public, anon, authenticated;
grant execute on function public.claim_email_outbox(int) to service_role;

create or replace function public.fail_email_outbox(
  p_id uuid, p_error text default null)
returns text language plpgsql security definer
set search_path = public as $$
declare
  row public.email_outbox;
  new_status text;
begin
  select * into row from public.email_outbox where id = p_id for update;
  if not found then raise exception 'email outbox row not found'; end if;
  if row.status in ('sent', 'skipped', 'dead_letter') then
    return row.status;
  end if;
  new_status := case when row.attempts >= row.max_attempts
                     then 'dead_letter' else 'pending' end;
  update public.email_outbox
     set status = new_status,
         dead_letter_at = case when new_status = 'dead_letter'
                               then now() else dead_letter_at end,
         next_attempt_at = now() + least(
           interval '6 hours',
           interval '5 minutes'
             * power(2, greatest(row.attempts - 1, 0))::int),
         last_error = left(coalesce(p_error, 'send failed'), 500),
         claimed_at = null
   where id = p_id;
  return new_status;
end $$;
revoke all on function public.fail_email_outbox(uuid, text)
  from public, anon, authenticated;
grant execute on function public.fail_email_outbox(uuid, text)
  to service_role;

-- complete_email_outbox keeps its existing signature (the deployed
-- chat-email-notifications function calls it); the failure path now
-- shares the dead-letter/backoff logic above.
create or replace function public.complete_email_outbox(
  p_id uuid, p_sent boolean, p_error text default null)
returns void language plpgsql security definer
set search_path = public as $$
begin
  if p_sent then
    update public.email_outbox
       set status = 'sent', sent_at = now(), last_error = null,
           claimed_at = null
     where id = p_id and status <> 'dead_letter';
  else
    perform public.fail_email_outbox(p_id, p_error);
  end if;
end $$;
revoke all on function public.complete_email_outbox(uuid, boolean, text)
  from public, anon, authenticated;
grant execute on function public.complete_email_outbox(uuid, boolean, text)
  to service_role;

-- Manual operator requeue of a dead letter (service role / SQL only).
create or replace function public.requeue_dead_letter_email(p_id uuid)
returns boolean language plpgsql security definer
set search_path = public as $$
begin
  update public.email_outbox
     set status = 'pending', attempts = 0, next_attempt_at = now(),
         dead_letter_at = null, claimed_at = null
   where id = p_id and status = 'dead_letter';
  return found;
end $$;
revoke all on function public.requeue_dead_letter_email(uuid)
  from public, anon, authenticated;
grant execute on function public.requeue_dead_letter_email(uuid)
  to service_role;

-- Optional in-database scheduling. Guarded: only when pg_cron AND
-- pg_net are available AND the operator configured the function URL
-- + cron secret via database settings (never hardcode the secret in
-- this file):
--   alter database postgres set app.email_cron_url =
--     'https://<ref>.supabase.co/functions/v1/chat-email-notifications';
--   alter database postgres set app.cron_secret = '<CRON_SECRET>';
-- then re-run this migration. Otherwise this block is a no-op and
-- the fallback in SUPABASE-SETUP.md applies (Dashboard Cron /
-- external cron hitting the Edge Function, Database Webhook for
-- immediate delivery).
do $$
declare
  cron_url text := nullif(current_setting('app.email_cron_url', true), '');
  cron_secret text := nullif(current_setting('app.cron_secret', true), '');
begin
  if cron_url is null or cron_secret is null then
    raise notice 'email cron skipped: app.email_cron_url/app.cron_secret not set (see SUPABASE-SETUP.md fallback)';
    return;
  end if;
  if not exists (select 1 from pg_available_extensions
                  where name = 'pg_cron')
     or not exists (select 1 from pg_available_extensions
                     where name = 'pg_net') then
    raise notice 'email cron skipped: pg_cron/pg_net not available (see SUPABASE-SETUP.md fallback)';
    return;
  end if;
  execute 'create extension if not exists pg_cron';
  execute 'create extension if not exists pg_net';
  if exists (select 1 from cron.job
              where jobname = 'sealedscope-email-outbox') then
    perform cron.unschedule('sealedscope-email-outbox');
  end if;
  perform cron.schedule(
    'sealedscope-email-outbox', '*/5 * * * *',
    format(
      'select net.http_post(url := %L, '
      || 'headers := jsonb_build_object(''Authorization'', %L, '
      || '''Content-Type'', ''application/json''), '
      || 'body := ''{}''::jsonb)',
      cron_url, 'Bearer ' || cron_secret));
exception when others then
  raise notice 'email cron setup skipped: %', sqlerrm;
end $$;

-- ============================================================
-- 6) Read-only API keys + project webhooks
-- ============================================================
-- API keys: only the SHA-256 hash is stored; the plaintext is
-- returned exactly once by create_api_key() and can never be read
-- back (the table has no client grant/policy at all — list/revoke
-- go through own-row RPCs that never expose the hash). Scopes are
-- read-only by construction; there is no write scope to grant.
create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  key_prefix text not null check (char_length(key_prefix) between 8 and 32),
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  scopes text[] not null default array['projects:read']
    check (cardinality(scopes) between 1 and 3
           and scopes <@ array['projects:read', 'leaderboard:read',
                               'reports:read']::text[]),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '90 days'
    check (expires_at > created_at),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists api_keys_owner_idx
  on public.api_keys (owner_id, created_at desc);
alter table public.api_keys enable row level security;
revoke all on public.api_keys from public, anon, authenticated;

create or replace function public.create_api_key(
  p_name text,
  p_scopes text[] default array['projects:read'],
  p_expires_days int default 90)
returns table (id uuid, api_key text, key_prefix text,
               scopes text[], expires_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare
  plain text;
  row public.api_keys;
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;
  if char_length(btrim(coalesce(p_name, ''))) not between 1 and 80 then
    raise exception 'api key name must be 1-80 characters';
  end if;
  if p_scopes is null or cardinality(p_scopes) not between 1 and 3
     or not (p_scopes <@ array['projects:read', 'leaderboard:read',
                               'reports:read']::text[]) then
    raise exception 'scopes must be a non-empty subset of projects:read, leaderboard:read, reports:read';
  end if;
  if coalesce(p_expires_days, 90) not between 1 and 365 then
    raise exception 'expiry must be 1-365 days';
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('api-keys:' || auth.uid()::text, 37));
  if (select count(*) from public.api_keys k
       where k.owner_id = auth.uid() and k.revoked_at is null
         and k.expires_at > now()) >= 10 then
    raise exception 'api key limit reached (10 active keys) — revoke one first';
  end if;
  plain := 'ss_live_' || encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.api_keys
    (owner_id, name, key_prefix, key_hash, scopes, expires_at)
  values (
    auth.uid(), btrim(p_name), left(plain, 16),
    encode(sha256(convert_to(plain, 'UTF8')), 'hex'),
    p_scopes, now() + make_interval(days => p_expires_days))
  returning * into row;
  -- Plaintext leaves the database exactly once, in this response.
  return query select row.id, plain, row.key_prefix,
                      row.scopes, row.expires_at;
end $$;
revoke all on function public.create_api_key(text, text[], int)
  from public, anon;
grant execute on function public.create_api_key(text, text[], int)
  to authenticated;

create or replace function public.list_my_api_keys()
returns table (id uuid, name text, key_prefix text, scopes text[],
               created_at timestamptz, expires_at timestamptz,
               last_used_at timestamptz, revoked_at timestamptz)
language sql stable security definer set search_path = public as $$
  select k.id, k.name, k.key_prefix, k.scopes, k.created_at,
         k.expires_at, k.last_used_at, k.revoked_at
    from public.api_keys k
   where k.owner_id = auth.uid()
   order by k.created_at desc
$$;
revoke all on function public.list_my_api_keys() from public, anon;
grant execute on function public.list_my_api_keys() to authenticated;

create or replace function public.revoke_api_key(p_id uuid)
returns boolean language plpgsql security definer
set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;
  update public.api_keys set revoked_at = now()
   where id = p_id and owner_id = auth.uid() and revoked_at is null;
  return found;
end $$;
revoke all on function public.revoke_api_key(uuid) from public, anon;
grant execute on function public.revoke_api_key(uuid) to authenticated;

-- Service-role only: the platform-api Edge Function verifies the
-- presented key here. Expired/revoked keys fail closed.
create or replace function public.verify_api_key(p_key text)
returns table (key_id uuid, owner_id uuid, scopes text[])
language plpgsql security definer set search_path = public as $$
declare
  row public.api_keys;
begin
  if p_key is null or p_key !~ '^ss_live_[0-9a-f]{64}$' then
    return;
  end if;
  select * into row from public.api_keys
   where key_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex');
  if not found or row.revoked_at is not null
     or row.expires_at <= now() then
    return;
  end if;
  if row.last_used_at is null
     or row.last_used_at < now() - interval '1 minute' then
    update public.api_keys set last_used_at = now() where id = row.id;
  end if;
  return query select row.id, row.owner_id, row.scopes;
end $$;
revoke all on function public.verify_api_key(text)
  from public, anon, authenticated;
grant execute on function public.verify_api_key(text) to service_role;

-- Webhooks: subscription belongs to a project the caller owns.
-- The HMAC secret must be retrievable by the delivery worker, so
-- it is stored server-side only: the table has NO client grant or
-- policy, list RPCs never return it, and it is shown exactly once
-- by create_webhook_subscription() so the receiver can verify
-- signatures. Payloads carry ids/status only — never report title,
-- chat text, email, wallet, tier or amounts.
create table if not exists public.webhook_subscriptions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  url text not null check (url ~ '^https://[^[:space:]]+$'
                           and char_length(url) <= 2048),
  secret text not null check (secret ~ '^whsec_[0-9a-f]{64}$'),
  events text[] not null
    check (cardinality(events) between 1 and 3
           and events <@ array['report_submitted',
                               'report_status_changed',
                               'message']::text[]),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists webhook_subscriptions_project_idx
  on public.webhook_subscriptions (project_id) where is_active;
alter table public.webhook_subscriptions enable row level security;
revoke all on public.webhook_subscriptions from public, anon, authenticated;

create or replace function public.create_webhook_subscription(
  p_project_id uuid, p_url text, p_events text[])
returns table (id uuid, secret text, url text, events text[])
language plpgsql security definer set search_path = public as $$
declare
  row public.webhook_subscriptions;
begin
  if not public.owns_project(p_project_id) then
    raise exception 'only the Project Owner of this project can add webhooks';
  end if;
  if p_url is null or p_url !~ '^https://[^[:space:]]+$'
     or char_length(p_url) > 2048 then
    raise exception 'webhook url must be an https URL';
  end if;
  if p_events is null or cardinality(p_events) not between 1 and 3
     or not (p_events <@ array['report_submitted',
                               'report_status_changed',
                               'message']::text[]) then
    raise exception 'events must be a non-empty subset of report_submitted, report_status_changed, message';
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('webhooks:' || p_project_id::text, 41));
  if (select count(*) from public.webhook_subscriptions
       where project_id = p_project_id and is_active) >= 5 then
    raise exception 'webhook limit reached for this project (5)';
  end if;
  insert into public.webhook_subscriptions
    (owner_id, project_id, url, secret, events)
  values (auth.uid(), p_project_id, p_url,
          'whsec_' || encode(extensions.gen_random_bytes(32), 'hex'), p_events)
  returning * into row;
  return query select row.id, row.secret, row.url, row.events;
end $$;
revoke all on function public.create_webhook_subscription(uuid, text, text[])
  from public, anon;
grant execute on function public.create_webhook_subscription(uuid, text, text[])
  to authenticated;

create or replace function public.list_my_webhook_subscriptions()
returns table (id uuid, project_id uuid, url text, events text[],
               is_active boolean, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select w.id, w.project_id, w.url, w.events, w.is_active, w.created_at
    from public.webhook_subscriptions w
   where w.owner_id = auth.uid()
   order by w.created_at desc
$$;
revoke all on function public.list_my_webhook_subscriptions()
  from public, anon;
grant execute on function public.list_my_webhook_subscriptions()
  to authenticated;

create or replace function public.delete_webhook_subscription(p_id uuid)
returns boolean language plpgsql security definer
set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;
  update public.webhook_subscriptions set is_active = false
   where id = p_id and owner_id = auth.uid() and is_active;
  return found;
end $$;
revoke all on function public.delete_webhook_subscription(uuid)
  from public, anon;
grant execute on function public.delete_webhook_subscription(uuid)
  to authenticated;

-- Webhook delivery outbox: same retry shape as email_outbox.
create table if not exists public.webhook_outbox (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null
    references public.webhook_subscriptions (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  event_type text not null check (event_type in
    ('report_submitted', 'report_status_changed', 'message')),
  payload jsonb not null,
  dedupe_key text not null unique,
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'sent', 'failed',
                      'dead_letter')),
  attempts int not null default 0 check (attempts >= 0),
  max_attempts int not null default 5 check (max_attempts between 1 and 10),
  next_attempt_at timestamptz not null default now(),
  last_error text check (last_error is null
                         or char_length(last_error) <= 500),
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  dead_letter_at timestamptz
);
create index if not exists webhook_outbox_due_idx
  on public.webhook_outbox (status, next_attempt_at, created_at);
alter table public.webhook_outbox enable row level security;
revoke all on public.webhook_outbox from public, anon, authenticated;

-- Enqueue minimal events. Payload: event, project slug, report id,
-- status, timestamp. Nothing sealed, nothing identifying beyond ids
-- the project owner already controls.
create or replace function public.enqueue_webhook_event(
  p_project_id uuid, p_event text, p_report_id uuid,
  p_status text, p_dedupe text)
returns void language plpgsql security definer
set search_path = public as $$
declare
  slug text;
begin
  if p_project_id is null then return; end if;
  select p.slug into slug from public.projects p where p.id = p_project_id;
  insert into public.webhook_outbox
    (subscription_id, project_id, event_type, payload, dedupe_key)
  select ws.id, p_project_id, p_event,
         jsonb_build_object(
           'event', p_event,
           'project_slug', slug,
           'report_id', p_report_id,
           'status', p_status,
           'occurred_at', now()),
         ws.id::text || ':' || p_dedupe
    from public.webhook_subscriptions ws
   where ws.project_id = p_project_id
     and ws.is_active
     and p_event = any(ws.events)
  on conflict (dedupe_key) do nothing;
end $$;
revoke all on function public.enqueue_webhook_event(uuid, text, uuid, text, text)
  from public, anon, authenticated;

create or replace function public.webhook_on_report()
returns trigger language plpgsql security definer
set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform public.enqueue_webhook_event(
      new.project_id, 'report_submitted', new.id, new.status::text,
      'report:' || new.id::text || ':submitted');
  elsif new.status is distinct from old.status then
    perform public.enqueue_webhook_event(
      new.project_id, 'report_status_changed', new.id, new.status::text,
      'report:' || new.id::text || ':' || new.status::text || ':'
        || coalesce(new.updated_at, now())::text);
  end if;
  return new;
end $$;
revoke all on function public.webhook_on_report()
  from public, anon, authenticated;
drop trigger if exists webhook_on_report on public.reports;
create trigger webhook_on_report after insert or update of status
  on public.reports
  for each row execute function public.webhook_on_report();

create or replace function public.webhook_on_message()
returns trigger language plpgsql security definer
set search_path = public as $$
declare
  pid uuid;
begin
  select project_id into pid from public.reports where id = new.report_id;
  perform public.enqueue_webhook_event(
    pid, 'message', new.report_id, null,
    'message:' || new.id::text);
  return new;
end $$;
revoke all on function public.webhook_on_message()
  from public, anon, authenticated;
drop trigger if exists webhook_on_message on public.messages;
create trigger webhook_on_message after insert on public.messages
  for each row execute function public.webhook_on_message();

-- Delivery claim/fail/complete: service-role only. Claim returns
-- the subscription url + secret to the delivery worker only.
create or replace function public.claim_webhook_outbox(p_limit int default 20)
returns table (id uuid, url text, secret text, event_type text,
               payload jsonb, attempts int)
language plpgsql security definer set search_path = public as $$
begin
  update public.webhook_outbox
     set status = 'dead_letter', dead_letter_at = now(),
         last_error = coalesce(last_error, 'claim expired on final attempt')
   where status = 'sending' and attempts >= max_attempts
     and (claimed_at is null
          or claimed_at < now() - interval '10 minutes');
  return query
  with claimed as (
    update public.webhook_outbox o
       set status = 'sending', attempts = o.attempts + 1,
           claimed_at = now()
     where o.id in (
       select w.id from public.webhook_outbox w
        where ((w.status in ('pending', 'failed')
                and w.next_attempt_at <= now())
               or (w.status = 'sending'
                   and (w.claimed_at is null
                        or w.claimed_at < now() - interval '10 minutes')))
          and w.attempts < w.max_attempts
          and exists (select 1 from public.webhook_subscriptions ws
                       where ws.id = w.subscription_id and ws.is_active)
        order by w.created_at
        limit greatest(1, least(coalesce(p_limit, 20), 50))
        for update skip locked)
    returning o.id, o.subscription_id, o.event_type, o.payload, o.attempts)
  select c.id, ws.url, ws.secret, c.event_type, c.payload, c.attempts
    from claimed c
    join public.webhook_subscriptions ws on ws.id = c.subscription_id
   where ws.is_active;
end $$;
revoke all on function public.claim_webhook_outbox(int)
  from public, anon, authenticated;
grant execute on function public.claim_webhook_outbox(int) to service_role;

create or replace function public.fail_webhook_outbox(
  p_id uuid, p_error text default null)
returns text language plpgsql security definer
set search_path = public as $$
declare
  row public.webhook_outbox;
  new_status text;
begin
  select * into row from public.webhook_outbox where id = p_id for update;
  if not found then raise exception 'webhook outbox row not found'; end if;
  if row.status in ('sent', 'dead_letter') then return row.status; end if;
  new_status := case when row.attempts >= row.max_attempts
                     then 'dead_letter' else 'pending' end;
  update public.webhook_outbox
     set status = new_status,
         dead_letter_at = case when new_status = 'dead_letter'
                               then now() else dead_letter_at end,
         next_attempt_at = now() + least(
           interval '6 hours',
           interval '5 minutes'
             * power(2, greatest(row.attempts - 1, 0))::int),
         last_error = left(coalesce(p_error, 'delivery failed'), 500),
         claimed_at = null
   where id = p_id;
  return new_status;
end $$;
revoke all on function public.fail_webhook_outbox(uuid, text)
  from public, anon, authenticated;
grant execute on function public.fail_webhook_outbox(uuid, text)
  to service_role;

create or replace function public.complete_webhook_outbox(p_id uuid)
returns void language plpgsql security definer
set search_path = public as $$
begin
  update public.webhook_outbox
     set status = 'sent', sent_at = now(), last_error = null,
         claimed_at = null
   where id = p_id and status <> 'dead_letter';
end $$;
revoke all on function public.complete_webhook_outbox(uuid)
  from public, anon, authenticated;
grant execute on function public.complete_webhook_outbox(uuid)
  to service_role;

-- ============================================================
-- 7) 2FA: no backend change. Supabase Auth MFA (TOTP) enroll /
-- challenge / verify is a frontend flow against auth.mfa.*; an
-- optional future RLS hardening is requiring
-- (auth.jwt() ->> 'aal') = 'aal2' on sensitive RPCs once the UI
-- ships enrollment. See SUPABASE-SETUP.md.
-- ============================================================
