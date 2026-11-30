-- Promote only the already verified owner account; retain all auth and business records.
begin;

insert into public.profiles(id,display_name,account_email,role,active,username)
select
  u.id,
  left(coalesce(nullif(btrim(u.raw_user_meta_data->>'display_name'),''),nullif(split_part(u.email,'@',1),''),'Administrator'),120),
  u.email,
  'admin',
  true,
  'owner_' || replace(u.id::text,'-','')
from auth.users u
where u.id='dc116d9b-91f1-46cf-beca-7f504696f599'::uuid
  and u.email_confirmed_at is not null
on conflict (id) do update set
  display_name=excluded.display_name,
  account_email=excluded.account_email,
  role='admin',
  active=true,
  username=coalesce(public.profiles.username,excluded.username);

create or replace function bazaar_private.create_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  requested text := lower(btrim(coalesce(new.raw_user_meta_data->>'username','')));
  allowed_id uuid;
  handle text;
  name text := left(coalesce(nullif(btrim(new.raw_user_meta_data->>'display_name'),''),nullif(split_part(new.email,'@',1),''),'Bazaar user'),120);
begin
  if exists (
    select 1 from public.profiles p
    join auth.users u on u.id=p.id
    where p.role='admin' and p.active and u.email_confirmed_at is not null
  ) then
    raise exception 'Public registration is disabled.';
  end if;

  if requested <> '' then
    if requested !~ '^[a-z0-9][a-z0-9._-]{2,31}$' then
      raise exception 'Invalid username.';
    end if;
    handle := requested;
  else
    handle := regexp_replace(left(lower(split_part(coalesce(new.email,''),'@',1)),32),'[^a-z0-9._-]+','_','g');
    if handle !~ '^[a-z0-9][a-z0-9._-]{2,31}$' then
      handle := 'acct_' || replace(new.id::text,'-','');
    end if;
  end if;

  select id into allowed_id from public.bazaar_signup_emails
  where email=lower(btrim(new.email)) and enabled and registered_user_id is null for update;

  if exists (select 1 from public.profiles p where p.username=handle) then
    handle := 'acct_' || replace(new.id::text,'-','');
  end if;

  insert into public.profiles(id,account_email,display_name,username)
  values(new.id,new.email,name,handle);

  if allowed_id is not null then
    update public.bazaar_signup_emails set registered_user_id=new.id where id=allowed_id;
  end if;
  return new;
end $$;

commit;
