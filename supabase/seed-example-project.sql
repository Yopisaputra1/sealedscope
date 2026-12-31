-- Honest active example project for the public directory.
-- Run in Supabase SQL Editor AFTER at least one profile is an approved
-- Program (owner approval). This is a testnet example only: no real
-- payout, mock token, do not submit real vulnerabilities expecting money.
do $$
declare
  owner uuid;
begin
  select id into owner from public.profiles
   where role = 'program' and role_status = 'approved'
   order by created_at limit 1;
  if owner is null then
    raise exception 'No approved Program profile yet: create/confirm a Program account and approve it first (see E2E-REPORT.md).';
  end if;
  insert into public.projects
    (owner_id, slug, name, description, scope, tier_caps, status, vault_address)
  values
    (owner,
     'sealedscope-example',
     'SealedScope Example (testnet)',
     'Example program created by the SealedScope team to show the flow end to end. Testnet only, mock token, no real payout.',
     'In scope: this example program only, for trying the submit/triage/claim flow on BSC testnet. Out of scope: real funds, mainnet, other programs. Safe harbor: good-faith testing of this example only.',
     array[0,100,500,2000,10000]::bigint[],
     'active',
     '0xe95eb427c9c3106177d86ab22858d791617e2c06')
  on conflict (slug) do update
    set status = 'active',
        description = excluded.description,
        scope = excluded.scope,
        vault_address = excluded.vault_address;
end $$;
