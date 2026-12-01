-- Allow anyone to register, but grant access only after Supabase confirms their email.
begin;

alter table public.profiles
  alter column role set default 'staff',
  drop constraint if exists profiles_role_check,
  add constraint profiles_role_check check (role in ('staff', 'admin'));

create or replace function bazaar_private.create_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  address text := lower(btrim(coalesce(new.email, '')));
  base_handle text;
  handle text;
  name text := left(coalesce(nullif(btrim(new.raw_user_meta_data->>'display_name'), ''), nullif(split_part(new.email, '@', 1), ''), 'Bazaar user'), 120);
begin
  if new.is_anonymous or address = '' or address like '%@accounts.kkcbazaar.invalid' then
    raise exception 'A valid email address is required.';
  end if;

  base_handle := regexp_replace(left(lower(split_part(address, '@', 1)), 32), '[^a-z0-9._-]+', '_', 'g');
  if base_handle !~ '^[a-z0-9][a-z0-9._-]{2,31}$' then
    base_handle := 'acct_' || replace(new.id::text, '-', '');
  end if;
  handle := base_handle;
  if exists (select 1 from public.profiles p where p.username = handle) then
    handle := 'acct_' || replace(new.id::text, '-', '');
  end if;

  insert into public.profiles (id, account_email, display_name, username, role, active)
  values (new.id, new.email, name, handle, 'staff', false);
  return new;
end $$;

create or replace function bazaar_private.confirm_signup() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- Supabase issues confirmation_sent_at for email signup; do not activate accounts
  -- that were merely auto-confirmed without an email verification flow.
  if coalesce(new.confirmation_sent_at, new.recovery_sent_at) is null then return new; end if;
  update public.profiles
  set active = true
  where id = new.id and not new.is_anonymous
    and lower(new.email) not like '%@accounts.kkcbazaar.invalid';
  return new;
end $$;

create or replace function public.set_user_access(p_id uuid, p_role text, p_active boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(431003);
  perform bazaar_private.require_member(true);
  if p_id = auth.uid() then raise exception 'Ask another administrator to change your access.'; end if;
  if p_role not in ('staff', 'admin') then raise exception 'Role must be staff or admin.'; end if;
  update public.profiles set role = p_role, active = p_active where id = p_id;
  if not found then raise exception 'Account profile was not found.'; end if;
end $$;

notify pgrst, 'reload schema';
commit;
