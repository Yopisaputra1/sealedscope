-- SealedScope fix: valid_skills EXECUTE grant (clean17, 2027-01-02).
-- Defect (live): profiles_skills_check calls public.valid_skills(),
-- but execute was revoked from authenticated. A CHECK constraint is
-- evaluated with the invoking role's privileges, so ANY legitimate
-- profile UPDATE by a signed-in user (even display_name only, skills
-- untouched) failed with 403 permission denied for function
-- valid_skills.
-- Fix: grant execute to authenticated only. anon/public stay
-- revoked (anon has no profile write path anyway).
-- Why this is safe: valid_skills is immutable and pure -- it only
-- validates its text[] argument (<=10 items, each 1..32 chars after
-- trim), reads no table, and leaks nothing. Granting execute lets a
-- signed-in user check an array they already hold; it grants no
-- data access and does not weaken the constraint.
-- Idempotent; safe to re-run. Apply manually in the Supabase SQL
-- editor (this file is NOT applied by the clean17 package).
revoke all on function public.valid_skills(text[])
  from public, anon;
grant execute on function public.valid_skills(text[])
  to authenticated;
