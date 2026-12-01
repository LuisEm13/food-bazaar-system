begin;

alter table public.profiles
  add column deleted_at timestamptz,
  add constraint bazaar_deleted_profiles_inactive check (deleted_at is null or not active);

create function bazaar_private.mark_deleted_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- Serialize deletions and changes to administrator access.
  perform pg_catalog.pg_advisory_xact_lock(431003);
  if exists (
    select 1 from public.profiles
    where id = new.id and active and role = 'admin'
      and old.email_confirmed_at is not null and not old.is_anonymous
      and lower(old.email) not like '%@accounts.kkcbazaar.invalid'
  ) and not exists (
    select 1 from public.profiles p join auth.users u on u.id = p.id
    where p.id <> new.id and p.active and p.role = 'admin'
      and u.deleted_at is null and u.email_confirmed_at is not null
      and not u.is_anonymous and lower(u.email) not like '%@accounts.kkcbazaar.invalid'
  ) then
    raise exception 'The last active administrator cannot be deleted.';
  end if;

  -- Keep the profile ID and display name for historical records.
  update public.profiles
  set deleted_at = new.deleted_at, active = false, account_email = null
  where id = new.id;
  return new;
end $$;

revoke all on function bazaar_private.mark_deleted_profile() from public, anon, authenticated;

-- Run after bazaar_auth_email, which syncs the address that Auth anonymizes.
create trigger bazaar_auth_mark_deleted_profile
after update of deleted_at on auth.users
for each row when (old.deleted_at is null and new.deleted_at is not null)
execute function bazaar_private.mark_deleted_profile();

update public.profiles p
set deleted_at = u.deleted_at, active = false, account_email = null
from auth.users u where p.id = u.id and u.deleted_at is not null;

notify pgrst, 'reload schema';
commit;
