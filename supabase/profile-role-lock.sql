-- Mapucoin CP-28: stop clients from writing public.profiles.role.
--
-- Apply by hand in the Supabase SQL editor. Do not apply from CI or from an agent.
-- The Next.js deploy already ignores role on PUT /api/profile; this file closes
-- the PostgREST path (anon / authenticated key updating the role column).
--
-- Shared project with Kaenz: this script does not DROP existing profiles
-- policies. It adds a trigger so a non-service-role caller cannot INSERT or
-- UPDATE a privileged role (owner, partner, admin, captain, …).
--
-- Safe to re-run. Rollback: supabase/rollback/profile-role-lock.sql

create or replace function public.mapucoin_guard_profile_role()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  jwt_role text := coalesce(auth.role(), '');
  incoming text := lower(btrim(coalesce(new.role, '')));
  privileged boolean := incoming not in ('', 'traveler', 'client');
begin
  if jwt_role = 'service_role'
     or current_user in ('postgres', 'supabase_admin', 'supabase_auth_admin') then
    return new;
  end if;

  if tg_op = 'UPDATE' and new.role is distinct from old.role then
    raise exception 'profiles.role cannot be changed by this role'
      using errcode = '42501';
  end if;

  if tg_op = 'INSERT' and privileged then
    raise exception 'profiles.role cannot be assigned by this role'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists mapucoin_guard_profile_role on public.profiles;
create trigger mapucoin_guard_profile_role
  before insert or update on public.profiles
  for each row
  execute function public.mapucoin_guard_profile_role();

revoke all on function public.mapucoin_guard_profile_role() from public, anon, authenticated;
grant execute on function public.mapucoin_guard_profile_role() to service_role;

comment on function public.mapucoin_guard_profile_role() is
  'CP-28: reject client writes to profiles.role. Service role and SQL editor still assign partner/owner.';
