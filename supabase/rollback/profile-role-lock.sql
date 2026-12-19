-- Rollback CP-28 profiles.role trigger. Does not drop public.profiles.

begin;

drop trigger if exists mapucoin_guard_profile_role on public.profiles;
drop function if exists public.mapucoin_guard_profile_role();

commit;
