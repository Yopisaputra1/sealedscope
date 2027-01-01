-- SealedScope: pause-submissions switch + private/invite-only programs
-- (Immunefi/Cantina parity). Run once in the Supabase SQL Editor.
-- Idempotent: safe to re-run.
--
-- Model:
-- * projects.submissions_open — one-click pause. The project stays
--   visible (scope/caps/rules readable, chat open) but the server
--   rejects new reports: RLS insert policy AND a BEFORE INSERT
--   trigger both check it, so hiding the button is never the guard.
--   Existing reports keep triaging; pausing never touches them.
-- * projects.visibility 'public' | 'private' — a private program is
--   absent from the public directory and unreadable (project row,
--   chat) except to its Project Owner, assigned Triagers, and
--   Hunters the owner invited via public.project_hunters. Only an
--   invited Hunter can submit to it. Invites are account-bound
--   (no shareable link/token to leak) and revocable by the owner;
--   revoking stops future viewing/submitting, existing reports and
--   their threads stay accessible to their Hunter.
-- * Legacy status='paused' rows get submissions_open=false so the
--   two signals never disagree; status itself is left untouched.

alter table public.projects
  add column if not exists submissions_open boolean not null default true,
  add column if not exists visibility text not null default 'public'
    check (visibility in ('public', 'private'));

update public.projects
   set submissions_open = false
 where status = 'paused' and submissions_open;

-- Invited Hunters for private programs (also usable to pre-invite
-- before flipping a public program private).
create table if not exists public.project_hunters (
  project_id uuid not null references public.projects (id) on delete cascade,
  hunter_id uuid not null references public.profiles (id) on delete cascade,
  invited_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (project_id, hunter_id)
);
create index if not exists project_hunters_hunter_idx
  on public.project_hunters (hunter_id);

create or replace function public.is_invited_hunter(pid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and coalesce(exists (
    select 1 from public.project_hunters
    where project_id = pid and hunter_id = auth.uid()), false)
$$;
revoke all on function public.is_invited_hunter(uuid) from public, anon;
grant execute on function public.is_invited_hunter(uuid) to authenticated;
-- Anon needs execute too: the public projects SELECT policy calls this
-- function, and without the grant anon directory reads fail with
-- "permission denied for function is_invited_hunter". Safe: the function
-- returns false when auth.uid() is null.
grant execute on function public.is_invited_hunter(uuid) to anon;

create or replace function public.is_researcher_id(uid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(exists (
    select 1 from public.profiles
    where id = uid and role = 'researcher'), false)
$$;
revoke all on function public.is_researcher_id(uuid) from public, anon;
grant execute on function public.is_researcher_id(uuid) to authenticated;

alter table public.project_hunters enable row level security;

-- Owner manages invites; an invited Hunter sees (and may leave) their
-- own invite; assigned Triagers can see who is invited to their
-- project. Nobody else can enumerate invitees.
drop policy if exists project_hunters_select on public.project_hunters;
create policy project_hunters_select on public.project_hunters
  for select to authenticated
  using (hunter_id = auth.uid()
         or public.owns_project(project_id)
         or public.is_project_admin(project_id));

drop policy if exists project_hunters_insert on public.project_hunters;
create policy project_hunters_insert on public.project_hunters
  for insert to authenticated
  with check (invited_by = auth.uid()
              and public.owns_project(project_id)
              and public.is_researcher_id(hunter_id));

drop policy if exists project_hunters_delete on public.project_hunters;
create policy project_hunters_delete on public.project_hunters
  for delete to authenticated
  using (hunter_id = auth.uid() or public.owns_project(project_id));

grant select, insert, delete on public.project_hunters to authenticated;

-- Directory/detail visibility: public+active for everyone; private
-- only owner / assigned Triager / invited Hunter (invited Hunters do
-- not see drafts). Owner still sees own projects in any status.
drop policy if exists projects_select on public.projects;
create policy projects_select on public.projects for select to anon, authenticated
  using ((status = 'active' and visibility = 'public')
         or owner_id = auth.uid()
         or public.is_project_admin(id)
         or (status in ('active', 'paused', 'closed')
             and public.is_invited_hunter(id)));

-- Submit gate in RLS: active + submissions open + (public or invited).
drop policy if exists reports_insert on public.reports;
create policy reports_insert on public.reports for insert to authenticated
  with check (researcher_id = auth.uid()
    and public.current_role() = 'researcher'
    and project_id is not null
    and exists (select 1 from public.projects p
                where p.id = project_id
                  and p.status = 'active'
                  and p.submissions_open
                  and (p.visibility = 'public'
                       or public.is_invited_hunter(p.id))));

-- Second, independent gate with a human-readable reason (RLS denials
-- are opaque). Runs even if a future policy edit loosens the above.
create or replace function public.guard_report_project_open()
returns trigger language plpgsql security definer set search_path = public as $$
declare p public.projects;
begin
  if session_user in ('postgres', 'service_role', 'supabase_admin')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;
  select * into p from public.projects where id = new.project_id;
  if not found then
    raise exception 'project not found';
  end if;
  if p.status <> 'active' then
    raise exception 'this program is not accepting reports (status %)', p.status;
  end if;
  if not p.submissions_open then
    raise exception 'submissions are paused by the Project Owner — existing reports keep triaging, new reports are not accepted right now';
  end if;
  if p.visibility = 'private' and not exists (
       select 1 from public.project_hunters
       where project_id = p.id and hunter_id = new.researcher_id) then
    raise exception 'this is a private, invite-only program — you need an invite from the Project Owner to submit';
  end if;
  return new;
end $$;
revoke all on function public.guard_report_project_open() from public, anon, authenticated;
drop trigger if exists guard_report_project_open on public.reports;
create trigger guard_report_project_open before insert on public.reports
  for each row execute function public.guard_report_project_open();

-- Project chat follows the same visibility: a private program's chat
-- is owner / assigned Triager / invited Hunter only. Public active
-- programs keep the existing any-signed-in-user chat.
create or replace function public.can_read_project_chat(pid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from public.projects p
     where p.id = pid
       and (public.owns_project(pid)
            or public.is_project_admin(pid)
            or (p.visibility = 'public' and p.status = 'active')
            or (p.visibility = 'private'
                and p.status in ('active', 'paused', 'closed')
                and public.is_invited_hunter(pid))))
$$;
revoke all on function public.can_read_project_chat(uuid) from public, anon;
grant execute on function public.can_read_project_chat(uuid) to authenticated;

-- One-click pause/resume with a clear server-side owner check.
-- (Direct UPDATE is already owner-only via projects_update RLS; the
-- RPC gives an explicit error and a single auditable entry point.)
create or replace function public.set_project_submissions(
  p_project_id uuid, p_open boolean)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not public.owns_project(p_project_id) then
    raise exception 'only the approved Project Owner of this project can pause or resume submissions';
  end if;
  update public.projects
     set submissions_open = coalesce(p_open, true)
   where id = p_project_id;
  return coalesce(p_open, true);
end $$;
revoke all on function public.set_project_submissions(uuid, boolean) from public, anon;
grant execute on function public.set_project_submissions(uuid, boolean) to authenticated;

-- Hunter picker for invites: approved Project Owners only, same
-- pattern as list_admins(). Emails go to owners who could already
-- list Triagers; Hunters never see this list.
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
    order by p.email asc;
end $$;
revoke all on function public.list_hunters() from public, anon;
grant execute on function public.list_hunters() to authenticated;

-- auditor_profile() is anon-callable: it must never name a private
-- program. Same shape as before, public projects only.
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
        and pr.visibility = 'public'
        and lower(pr.auditor_address) = lower(p_wallet)), '[]'::jsonb)
  );
end $$;
revoke execute on function public.auditor_profile(text) from public;
grant execute on function public.auditor_profile(text) to anon, authenticated;
