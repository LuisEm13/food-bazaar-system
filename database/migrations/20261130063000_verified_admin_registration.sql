begin;

-- Backfill accounts created before the bazaar profile trigger was installed.
insert into public.profiles (id, account_email, display_name, username, role, active)
select id, email,
       left(coalesce(nullif(btrim(raw_user_meta_data->>'display_name'), ''),
                     nullif(split_part(email, '@', 1), ''), 'Bazaar user'), 120),
       'acct_' || replace(id::text, '-', ''), 'admin',
       email_confirmed_at is not null and not exists (
         select 1 from public.bazaar_signup_emails
         where registered_user_id = auth.users.id and not enabled
       )
from auth.users
where coalesce(email, '') <> '' and not is_anonymous
  and lower(email) not like '%@accounts.kkcbazaar.invalid'
on conflict (id) do update set role = 'admin', active = excluded.active
where profiles.role is distinct from 'admin' or profiles.active is distinct from excluded.active;

create or replace function bazaar_private.create_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  allowed_id uuid;
  address text := lower(btrim(coalesce(new.email, '')));
begin
  if new.is_anonymous or address = '' or address like '%@accounts.kkcbazaar.invalid' then
    raise exception 'An approved email address is required.';
  end if;

  select id into allowed_id from public.bazaar_signup_emails
  where email = address and enabled and registered_user_id is null
  for update;
  if allowed_id is null then
    raise exception 'Registration requires an approved email address.';
  end if;

  insert into public.profiles (id, account_email, display_name, username, role, active)
  values (new.id, new.email,
          left(coalesce(nullif(btrim(new.raw_user_meta_data->>'display_name'), ''),
                        split_part(address, '@', 1)), 120),
          'acct_' || replace(new.id::text, '-', ''), 'admin', false);
  update public.bazaar_signup_emails set registered_user_id = new.id where id = allowed_id;
  return new;
end $$;

create or replace function bazaar_private.confirm_signup() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  approval public.bazaar_signup_emails%rowtype;
begin
  -- Confirmation and recovery both establish control of the account email.
  if coalesce(new.confirmation_sent_at, new.recovery_sent_at) is null then return new; end if;
  select * into approval from public.bazaar_signup_emails
  where registered_user_id = new.id for update;
  if found then
    if not approval.enabled or approval.email is distinct from lower(btrim(new.email)) then
      return new;
    end if;
    update public.bazaar_signup_emails set confirmed_at = new.email_confirmed_at
    where id = approval.id;
  end if;
  update public.profiles set active = true
  where id = new.id and not active and not new.is_anonymous
    and lower(new.email) not like '%@accounts.kkcbazaar.invalid';
  return new;
end $$;

create or replace function bazaar_private.admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p join auth.users u on u.id = p.id
    where p.id = auth.uid() and p.active and p.role = 'admin'
      and u.email_confirmed_at is not null and not u.is_anonymous
      and lower(u.email) not like '%@accounts.kkcbazaar.invalid'
  )
$$;

create or replace function bazaar_private.member() returns boolean
language sql stable security definer set search_path = '' as $$
  select bazaar_private.admin()
$$;

commit;
