-- Allow the username-only signup function to create accounts with an internal
-- non-deliverable email address while retaining email allow-list checks for all
-- regular email-based registrations.
begin;

create or replace function bazaar_private.create_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  requested text := lower(btrim(coalesce(new.raw_user_meta_data->>'username','')));
  allowed_id uuid;
  handle text;
  name text := left(coalesce(nullif(btrim(new.raw_user_meta_data->>'display_name'),''),nullif(split_part(new.email,'@',1),''),'Bazaar user'),120);
begin
  if requested <> '' then
    if requested !~ '^[a-z0-9][a-z0-9._-]{2,31}$' then
      raise exception 'Invalid username.';
    end if;
    if lower(coalesce(new.email,'')) = requested || '@accounts.kkcbazaar.invalid' then
      insert into public.profiles(id,account_email,display_name,username,active)
      values(new.id,new.email,name,requested,true);
    else
      select id into allowed_id from public.bazaar_signup_emails
      where email=lower(btrim(new.email)) and enabled and registered_user_id is null for update;
      if allowed_id is null then raise exception 'Registration is unavailable for this email.'; end if;
      insert into public.profiles(id,account_email,display_name,username) values(new.id,new.email,name,requested);
      update public.bazaar_signup_emails set registered_user_id=new.id where id=allowed_id;
    end if;
  else
    -- Existing Auth invitations and first-owner bootstrap accounts receive a username too.
    handle := regexp_replace(left(lower(split_part(coalesce(new.email,''),'@',1)),32),'[^a-z0-9._-]+','_','g');
    if handle ~ '^[a-z0-9][a-z0-9._-]{2,31}$' then
      insert into public.profiles(id,account_email,display_name,username) values(new.id,new.email,name,handle)
      on conflict (username) do nothing;
      if found then return new; end if;
    end if;
    insert into public.profiles(id,account_email,display_name,username)
    values(new.id,new.email,name,'acct_' || replace(new.id::text,'-',''));
  end if;
  return new;
end $$;

commit;
