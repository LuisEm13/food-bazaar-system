-- Add username authentication and automatic admin access for verified, authorized registrations.
begin;

alter table public.profiles add column username text;
with candidates as (
  select id, regexp_replace(left(lower(split_part(coalesce(account_email,''),'@',1)),32),'[^a-z0-9._-]+','_','g') as candidate
  from public.profiles
), ranked as (
  select id,candidate,row_number() over (partition by candidate order by id) as position
  from candidates
)
update public.profiles p set username=case
  when r.position=1 and r.candidate ~ '^[a-z0-9][a-z0-9._-]{2,31}$' then r.candidate
  else 'acct_' || replace(p.id::text,'-','')
end
from ranked r where p.id=r.id;

update public.profiles set role='admin' where role <> 'admin';
alter table public.profiles
  alter column username set not null,
  add constraint bazaar_profile_username_format check (username ~ '^[a-z0-9][a-z0-9._-]{2,39}$'),
  add constraint bazaar_profile_username_unique unique (username),
  alter column role set default 'admin',
  drop constraint profiles_role_check,
  add constraint profiles_role_check check (role = 'admin');

create table public.bazaar_signup_emails (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(btrim(email)) and length(email) <= 254 and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  enabled boolean not null default true,
  added_by uuid default auth.uid() references public.profiles(id),
  registered_user_id uuid unique references public.profiles(id),
  confirmed_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.bazaar_signup_emails enable row level security;
revoke all on public.bazaar_signup_emails from public,anon,authenticated;
grant select, insert(email), update(enabled) on public.bazaar_signup_emails to authenticated;
create policy bazaar_signup_email_read on public.bazaar_signup_emails for select to authenticated using ((select bazaar_private.admin()));
create policy bazaar_signup_email_add on public.bazaar_signup_emails for insert to authenticated with check ((select bazaar_private.admin()));
create policy bazaar_signup_email_update on public.bazaar_signup_emails for update to authenticated using ((select bazaar_private.admin())) with check ((select bazaar_private.admin()));
create trigger bazaar_audit after insert or update on public.bazaar_signup_emails for each row execute function bazaar_private.audit();

grant select(id,username,account_email) on public.profiles to service_role;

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
    select id into allowed_id from public.bazaar_signup_emails
    where email=lower(btrim(new.email)) and enabled and registered_user_id is null for update;
    if allowed_id is null then raise exception 'Registration is unavailable for this email.'; end if;
    insert into public.profiles(id,account_email,display_name,username) values(new.id,new.email,name,requested);
    update public.bazaar_signup_emails set registered_user_id=new.id where id=allowed_id;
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

create function bazaar_private.confirm_signup() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- A real email confirmation or recovery must have been issued. Auth autoconfirm
  -- alone does not establish control of an approved email address.
  if coalesce(new.confirmation_sent_at,new.recovery_sent_at) is null then return new; end if;
  update public.bazaar_signup_emails set confirmed_at=new.email_confirmed_at
  where registered_user_id=new.id and email=lower(btrim(new.email)) and enabled and confirmed_at is null;
  if found then update public.profiles set active=true where id=new.id; end if;
  return new;
end $$;
revoke all on function bazaar_private.confirm_signup() from public,anon,authenticated;

create trigger bazaar_auth_confirm_signup after update of email_confirmed_at on auth.users
for each row when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
execute function bazaar_private.confirm_signup();

create or replace function public.set_user_access(p_id uuid,p_role text,p_active boolean) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(431003);
  perform bazaar_private.require_member(true);
  if p_id=auth.uid() then raise exception 'Ask another administrator to change your access.'; end if;
  if p_role is distinct from 'admin' then raise exception 'Administrator is the only account role.'; end if;
  update public.profiles set active=p_active where id=p_id;
  if not found then raise exception 'Account profile was not found.'; end if;
end $$;

notify pgrst,'reload schema';
commit;
