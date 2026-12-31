-- SealedScope: email / Google / wallet (Web3) sign-in support.
-- Run once in Supabase SQL Editor (after the earlier migrations).
--
-- Wallet (SIWE) accounts have NO email address, and Google accounts
-- carry display metadata instead of a chosen pseudonym. The old
-- handle_new_user() inserted new.email into a NOT NULL column, so a
-- wallet sign-up would fail inside the trigger. This migration:
--   1. lets profiles.email be null (email accounts keep theirs);
--   2. derives display_name from provider metadata handles
--      (user_name / preferred_username) or the email prefix, never
--      a Google full name, so the public leaderboard pseudonym is
--      not a real name by default;
--   3. keeps the role-request rules identical: effective role stays
--      'researcher', Triager/Project Owner picks stay pending.
--
-- Provider switches themselves are Dashboard-only (owner):
--   Authentication > Sign In / Providers > Google (OAuth client
--   ID/secret from Google Cloud) and Web3 Wallet (toggle on).
--   Callback URL: https://<project-ref>.supabase.co/auth/v1/callback
--   Redirect allowlist must include the site URL (see SUPABASE-SETUP.md).

alter table public.profiles alter column email drop not null;

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  req public.app_role := 'researcher';
  disp text;
begin
  if new.raw_user_meta_data ->> 'requested_role' in ('program', 'admin', 'researcher') then
    req := (new.raw_user_meta_data ->> 'requested_role')::public.app_role;
  end if;
  disp := coalesce(
    nullif(new.raw_user_meta_data ->> 'user_name', ''),
    nullif(new.raw_user_meta_data ->> 'preferred_username', ''),
    nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
    'Hunter');
  insert into public.profiles (id, email, display_name, role, requested_role, role_status)
  values (new.id, nullif(new.email, ''), left(disp, 60), 'researcher', req,
          case when req = 'researcher' then 'approved' else 'pending' end)
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
