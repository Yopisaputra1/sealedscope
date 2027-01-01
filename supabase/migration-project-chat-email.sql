-- SealedScope project chat (login only) + chat email notifications.
-- Run once in the Supabase SQL Editor AFTER
-- migration-attachments-notifications.sql (notifications table) and
-- migration-multi-project.sql (projects/project_admins). Safe to re-run.
--
-- Project chat is a scope/rules Q&A inside each project page. It is
-- visible only to authenticated users, never anon. It is NOT the place
-- for report details, proof, ask amounts or secrets: those stay in the
-- private per-report chat. RLS below is the guard, UI hiding is not.
--
-- Email: chat triggers enqueue rows in email_outbox (no message body,
-- no report title, no amounts). The chat-email-notifications Edge
-- Function claims the outbox server-side and sends via Brevo. Nothing
-- is emailed until the owner deploys that function with its secrets;
-- see SUPABASE-SETUP.md. One email per user per thread per 15 minutes.

alter table public.profiles
  add column if not exists email_chat_notifications boolean not null default true;

-- ---------- project chat ----------
create table if not exists public.project_messages (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  sender_id uuid not null references public.profiles (id) on delete cascade,
  -- Snapshot stamped by trigger from the sender profile; client values
  -- are overwritten, so a sender cannot impersonate another role/name.
  sender_name text not null default 'Member'
    check (char_length(sender_name) between 1 and 60),
  sender_role public.app_role not null default 'researcher',
  body text not null check (char_length(btrim(body)) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists project_messages_project_idx
  on public.project_messages (project_id, created_at desc);
create index if not exists project_messages_sender_idx
  on public.project_messages (sender_id, created_at desc);

alter table public.project_messages enable row level security;
-- Full replica identity so realtime DELETE payloads carry project_id
-- and the per-project delete subscription filter can match.
alter table public.project_messages replica identity full;

create or replace function public.can_read_project_chat(pid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from public.projects p
     where p.id = pid
       and (p.status = 'active'
            or public.owns_project(pid)
            or public.is_project_admin(pid)))
$$;
revoke all on function public.can_read_project_chat(uuid) from public, anon;
grant execute on function public.can_read_project_chat(uuid) to authenticated;

drop policy if exists project_messages_select on public.project_messages;
create policy project_messages_select on public.project_messages
  for select to authenticated
  using (public.can_read_project_chat(project_id));

drop policy if exists project_messages_insert on public.project_messages;
create policy project_messages_insert on public.project_messages
  for insert to authenticated
  with check (sender_id = auth.uid()
              and public.can_read_project_chat(project_id));

-- Moderation: sender may delete own; project owner and assigned
-- Triagers may delete any message in their project. No update policy:
-- chat history cannot be rewritten, only removed.
drop policy if exists project_messages_delete on public.project_messages;
create policy project_messages_delete on public.project_messages
  for delete to authenticated
  using (sender_id = auth.uid()
         or public.owns_project(project_id)
         or public.is_project_admin(project_id));

grant select, insert, delete on public.project_messages to authenticated;

-- Stamp sender identity + rate limit (10/minute, 100/day per user).
create or replace function public.guard_project_message()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  p public.profiles%rowtype;
begin
  select * into p from public.profiles where id = new.sender_id;
  if not found then
    raise exception 'sender profile not found';
  end if;
  new.sender_name := left(coalesce(nullif(btrim(p.display_name), ''), 'Member'), 60);
  new.sender_role := p.role;
  -- Server-stamped identity/time: a client-supplied id/created_at must
  -- not bypass the rate limit below (backdated rows never counted).
  new.id := gen_random_uuid();
  new.created_at := now();
  perform pg_advisory_xact_lock(hashtext(new.sender_id::text));
  if (select count(*) from public.project_messages
       where sender_id = new.sender_id
         and created_at > now() - interval '1 minute') >= 10 then
    raise exception 'project chat rate limit: wait a minute';
  end if;
  if (select count(*) from public.project_messages
       where sender_id = new.sender_id
         and created_at > now() - interval '1 day') >= 100 then
    raise exception 'project chat daily limit reached';
  end if;
  return new;
end $$;
drop trigger if exists guard_project_message on public.project_messages;
create trigger guard_project_message before insert on public.project_messages
  for each row execute function public.guard_project_message();

-- ---------- notifications: project_message kind ----------
alter table public.notifications
  add column if not exists project_id uuid references public.projects (id) on delete cascade;
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('report_submitted','message','project_message',
                  'status_changed','dispute_filed','attachment_added'));

-- Project chat -> project owner + assigned Triagers + recent chat
-- participants (30 days, capped), never the sender.
create or replace function public.notify_project_message()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  pname text;
begin
  select name into pname from public.projects where id = new.project_id;
  insert into public.notifications (user_id, project_id, kind, title, body)
  select recipient, new.project_id, 'project_message',
         'New message in project chat', left(coalesce(pname, ''), 500)
    from (
      select p.owner_id as recipient from public.projects p
       where p.id = new.project_id
      union
      select pa.admin_id from public.project_admins pa
       where pa.project_id = new.project_id
      union
      select recent.sender_id from (
        select distinct sender_id from public.project_messages
         where project_id = new.project_id
           and created_at > now() - interval '30 days'
         limit 50) recent
    ) recipients
   where recipient is distinct from new.sender_id;
  return new;
end $$;
drop trigger if exists notify_project_message on public.project_messages;
create trigger notify_project_message after insert on public.project_messages
  for each row execute function public.notify_project_message();

-- ---------- email outbox (server-side only) ----------
create table if not exists public.email_outbox (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('message','project_message')),
  project_id uuid references public.projects (id) on delete cascade,
  report_id uuid references public.reports (id) on delete cascade,
  -- Throttle bucket: one queued email per user/thread/15 minutes.
  dedupe_key text not null unique,
  status text not null default 'pending'
    check (status in ('pending','sending','sent','failed','skipped')),
  attempts int not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  last_error text check (last_error is null or char_length(last_error) <= 500),
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  sent_at timestamptz
);
alter table public.email_outbox
  add column if not exists claimed_at timestamptz;
create index if not exists email_outbox_due_idx
  on public.email_outbox (status, next_attempt_at, created_at);

alter table public.email_outbox enable row level security;
-- No client policies/grants: only triggers + service role touch this.
revoke all on public.email_outbox from public, anon, authenticated;

create or replace function public.enqueue_chat_email()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  p public.profiles%rowtype;
  thread_key text := coalesce(new.report_id::text, new.project_id::text, 'none');
begin
  if new.kind not in ('message','project_message') then
    return new;
  end if;
  select * into p from public.profiles where id = new.user_id;
  if not found or p.email is null or btrim(p.email) = ''
     or p.email_chat_notifications is not true then
    return new;
  end if;
  -- Rolling 15-minute window (not a fixed bucket): at most one queued
  -- alert per user/thread in any 15 minutes. Lock serializes races.
  perform pg_advisory_xact_lock(hashtext(
    new.user_id::text || ':' || new.kind || ':' || thread_key));
  if exists (
    select 1 from public.email_outbox
     where user_id = new.user_id and kind = new.kind
       and coalesce(report_id::text, project_id::text, 'none') = thread_key
       and created_at > now() - interval '15 minutes') then
    return new;
  end if;
  insert into public.email_outbox
    (user_id, kind, project_id, report_id, dedupe_key)
  values (
    new.user_id, new.kind, new.project_id, new.report_id,
    new.id::text)
  on conflict (dedupe_key) do nothing;
  return new;
end $$;
revoke all on function public.enqueue_chat_email() from public, anon, authenticated;
drop trigger if exists enqueue_chat_email on public.notifications;
create trigger enqueue_chat_email after insert on public.notifications
  for each row execute function public.enqueue_chat_email();

-- Edge Function claim/complete RPCs. Service role only: authenticated
-- and anon get no execute grant, so clients cannot drain the outbox.
create or replace function public.claim_email_outbox(p_limit int default 20)
returns setof public.email_outbox
language plpgsql security definer set search_path = public as $$
begin
  -- Terminal: died on the final claim; never reclaimable again.
  update public.email_outbox
     set status = 'failed',
         last_error = coalesce(last_error, 'claim expired on final attempt')
   where status = 'sending' and attempts >= 5
     and (claimed_at is null
          or claimed_at < now() - interval '10 minutes');
  return query
  update public.email_outbox o
     set status = 'sending', attempts = o.attempts + 1,
         claimed_at = now()
   where o.id in (
     select id from public.email_outbox
      where ((status in ('pending','failed') and next_attempt_at <= now())
             -- Reclaim a stale claim: function died after claiming.
             or (status = 'sending'
                 and (claimed_at is null
                      or claimed_at < now() - interval '10 minutes')))
        and attempts < 5
      order by created_at
      limit greatest(1, least(coalesce(p_limit, 20), 50))
      for update skip locked)
  returning o.*;
end $$;
revoke all on function public.claim_email_outbox(int) from public, anon, authenticated;
grant execute on function public.claim_email_outbox(int) to service_role;
-- Edge Function (service_role) profile lookup for activity email routing.
grant select on public.profiles to service_role;

create or replace function public.complete_email_outbox(
  p_id uuid, p_sent boolean, p_error text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_sent then
    update public.email_outbox
       set status = 'sent', sent_at = now(), last_error = null
     where id = p_id;
  else
    update public.email_outbox
       set status = case when attempts >= 5 then 'failed' else 'pending' end,
           next_attempt_at = now() + (interval '5 minutes' * greatest(attempts, 1)),
           last_error = left(coalesce(p_error, 'send failed'), 500)
     where id = p_id;
  end if;
end $$;
revoke all on function public.complete_email_outbox(uuid, boolean, text)
  from public, anon, authenticated;
grant execute on function public.complete_email_outbox(uuid, boolean, text)
  to service_role;

-- Realtime project chat (guarded: adding twice errors).
do $$ begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public' and tablename = 'project_messages') then
    alter publication supabase_realtime add table public.project_messages;
  end if;
end $$;
