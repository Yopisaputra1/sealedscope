-- SealedScope attachments + in-app notifications (run once in the
-- Supabase SQL Editor, after migration-multi-project.sql).
--
-- Attachments: PoC files live in a PRIVATE storage bucket. The object
-- path is "<report_id>/<uuid>-<filename>", and both the metadata table
-- and storage.objects policies reuse can_access_report(), so exactly
-- the report's Researcher, its Program owner and its assigned Admins
-- can upload/read — nobody else, not even via direct API/storage calls.
-- Downloads use short-lived signed URLs minted by the client.
--
-- Notifications: rows are created ONLY by security-definer triggers on
-- reports/messages/report_disputes/report_attachments. Clients get no
-- INSERT grant, so a notification cannot be forged. Each user reads and
-- marks-read only their own rows. No email is sent (no SMTP configured);
-- this is in-app + realtime only, and the UI says so.

-- ---------- participants helper ----------
-- Everyone who may see a report: its researcher, the Program that owns
-- its project, and Admins assigned to that project.
create or replace function public.report_participants(rid uuid)
returns setof uuid language sql stable security definer set search_path = public as $$
  select r.researcher_id from public.reports r where r.id = rid
  union
  select p.owner_id from public.reports r
    join public.projects p on p.id = r.project_id where r.id = rid
  union
  select pa.admin_id from public.reports r
    join public.project_admins pa on pa.project_id = r.project_id
   where r.id = rid
$$;
revoke all on function public.report_participants(uuid) from public, anon, authenticated;

-- ---------- attachments ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'report-attachments', 'report-attachments', false, 10485760,
  array['image/png','image/jpeg','image/gif','image/webp',
        'application/pdf','text/plain','text/markdown',
        'application/json','application/zip','text/x-log']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create table if not exists public.report_attachments (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.reports (id) on delete cascade,
  uploader_id uuid not null references public.profiles (id) on delete cascade,
  storage_path text not null unique
    check (char_length(storage_path) between 40 and 512),
  file_name text not null check (char_length(file_name) between 1 and 200),
  mime_type text not null default 'application/octet-stream'
    check (char_length(mime_type) <= 100),
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 10485760),
  -- SHA-256 of the file, computed in the uploader's browser. Evidence
  -- integrity fingerprint only; it does not prove the file is truthful.
  sha256 text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);
create index if not exists report_attachments_report_idx
  on public.report_attachments (report_id, created_at);

alter table public.report_attachments enable row level security;

drop policy if exists report_attachments_select on public.report_attachments;
create policy report_attachments_select on public.report_attachments
  for select to authenticated
  using (public.can_access_report(report_id));

drop policy if exists report_attachments_insert on public.report_attachments;
create policy report_attachments_insert on public.report_attachments
  for insert to authenticated
  with check (uploader_id = auth.uid() and public.can_access_report(report_id));

-- Uploader may remove their own attachment; nobody can edit metadata.
drop policy if exists report_attachments_delete on public.report_attachments;
create policy report_attachments_delete on public.report_attachments
  for delete to authenticated
  using (uploader_id = auth.uid() and public.can_access_report(report_id));

grant select, insert, delete on public.report_attachments to authenticated;

-- Cap: at most 10 attachments per report (spam/storage guard).
create or replace function public.guard_attachment_count()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.report_attachments
       where report_id = new.report_id) >= 10 then
    raise exception 'attachment limit reached for this report (10 files)';
  end if;
  return new;
end $$;
drop trigger if exists guard_attachment_count on public.report_attachments;
create trigger guard_attachment_count before insert on public.report_attachments
  for each row execute function public.guard_attachment_count();

-- Storage objects: path prefix is the report id. The helper parses it
-- safely (a malformed path simply grants nothing).
create or replace function public.can_access_attachment_object(object_name text)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare
  rid uuid;
begin
  if object_name !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/.+' then
    return false;
  end if;
  rid := split_part(object_name, '/', 1)::uuid;
  return public.can_access_report(rid);
end $$;
revoke all on function public.can_access_attachment_object(text) from public, anon;
grant execute on function public.can_access_attachment_object(text) to authenticated;

drop policy if exists report_attachments_obj_select on storage.objects;
create policy report_attachments_obj_select on storage.objects
  for select to authenticated
  using (bucket_id = 'report-attachments'
         and public.can_access_attachment_object(name));

drop policy if exists report_attachments_obj_insert on storage.objects;
create policy report_attachments_obj_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'report-attachments'
              and public.can_access_attachment_object(name));

drop policy if exists report_attachments_obj_delete on storage.objects;
create policy report_attachments_obj_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'report-attachments'
         and owner = auth.uid()
         and public.can_access_attachment_object(name));

-- ---------- notifications ----------
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  report_id uuid references public.reports (id) on delete cascade,
  kind text not null check (kind in
    ('report_submitted','message','status_changed','dispute_filed','attachment_added')),
  title text not null check (char_length(title) between 1 and 200),
  body text not null default '' check (char_length(body) <= 500),
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists notifications_user_idx
  on public.notifications (user_id, is_read, created_at desc);

alter table public.notifications enable row level security;

drop policy if exists notifications_select on public.notifications;
create policy notifications_select on public.notifications
  for select to authenticated
  using (user_id = auth.uid());

drop policy if exists notifications_update on public.notifications;
create policy notifications_update on public.notifications
  for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Read + mark-read only. No INSERT/DELETE grant: triggers create rows.
grant select on public.notifications to authenticated;
grant update (is_read) on public.notifications to authenticated;

create or replace function public.notify_participants(
  rid uuid, exclude_user uuid, p_kind text, p_title text, p_body text)
returns void language sql security definer set search_path = public as $$
  insert into public.notifications (user_id, report_id, kind, title, body)
  select participant, rid, p_kind, left(p_title, 200), left(p_body, 500)
    from public.report_participants(rid) as participant
   where participant is distinct from exclude_user
$$;
revoke all on function public.notify_participants(uuid, uuid, text, text, text)
  from public, anon, authenticated;

-- New report -> Program owner + assigned Admins (not the researcher).
create or replace function public.notify_report_submitted()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.notify_participants(
    new.id, new.researcher_id, 'report_submitted',
    'New report submitted', new.title);
  return new;
end $$;
drop trigger if exists notify_report_submitted on public.reports;
create trigger notify_report_submitted after insert on public.reports
  for each row execute function public.notify_report_submitted();

-- Status change -> researcher (approve/reject/claim/triaging).
create or replace function public.notify_report_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status then
    insert into public.notifications (user_id, report_id, kind, title, body)
    values (new.researcher_id, new.id, 'status_changed',
            'Report status: ' || new.status, new.title);
  end if;
  return new;
end $$;
drop trigger if exists notify_report_status on public.reports;
create trigger notify_report_status after update of status on public.reports
  for each row execute function public.notify_report_status();

-- Chat message -> every other participant.
create or replace function public.notify_message()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  rtitle text;
begin
  select title into rtitle from public.reports where id = new.report_id;
  perform public.notify_participants(
    new.report_id, new.sender_id, 'message',
    'New message on a report', coalesce(rtitle, ''));
  return new;
end $$;
drop trigger if exists notify_message on public.messages;
create trigger notify_message after insert on public.messages
  for each row execute function public.notify_message();

-- Attachment -> every other participant.
create or replace function public.notify_attachment()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.notify_participants(
    new.report_id, new.uploader_id, 'attachment_added',
    'Attachment added', new.file_name);
  return new;
end $$;
drop trigger if exists notify_attachment on public.report_attachments;
create trigger notify_attachment after insert on public.report_attachments
  for each row execute function public.notify_attachment();

-- Dispute filed -> Program owner + assigned Admins (table comes from
-- migration-role-profiles.sql; skip cleanly if it has not run yet).
do $$ begin
  if to_regclass('public.report_disputes') is not null then
    execute $fn$
      create or replace function public.notify_dispute()
      returns trigger language plpgsql security definer set search_path = public as $body$
      begin
        perform public.notify_participants(
          new.report_id, new.researcher_id, 'dispute_filed',
          'Dispute filed on a report', left(new.reason, 500));
        return new;
      end $body$;
    $fn$;
    execute 'drop trigger if exists notify_dispute on public.report_disputes';
    execute 'create trigger notify_dispute after insert on public.report_disputes
             for each row execute function public.notify_dispute()';
  end if;
end $$;

-- Realtime for the notification bell (guarded: adding twice errors).
do $$ begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public' and tablename = 'notifications') then
    alter publication supabase_realtime add table public.notifications;
  end if;
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public' and tablename = 'report_attachments') then
    alter publication supabase_realtime add table public.report_attachments;
  end if;
end $$;
