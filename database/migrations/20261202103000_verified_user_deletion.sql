begin;

-- Separate the login relationship from the ID referenced by business history.
alter table public.profiles
  add column auth_user_id uuid unique references auth.users(id) on delete set null;
update public.profiles set auth_user_id=id;
alter table public.profiles
  drop constraint profiles_id_fkey,
  add constraint bazaar_profile_auth_identity check (
    (auth_user_id is null and deleted_at is not null and not active) or
    (auth_user_id is not null and auth_user_id=id)
  );

alter table public.bazaar_signup_emails
  drop constraint bazaar_signup_emails_registered_user_id_fkey,
  add constraint bazaar_signup_emails_registered_user_id_fkey
    foreign key (registered_user_id) references public.profiles(id) on delete set null;

drop policy bazaar_profile_read on public.profiles;
create policy bazaar_profile_read on public.profiles for select to authenticated
  using ((auth_user_id=(select auth.uid()) and deleted_at is null) or (select bazaar_private.super_admin()));

create table bazaar_private.user_deletions (
  target_id uuid primary key,
  requested_by uuid not null,
  requested_at timestamptz not null default now(),
  completed_at timestamptz,
  profile_retained boolean
);
revoke all on bazaar_private.user_deletions from public,anon,authenticated,service_role;

create or replace function bazaar_private.create_profile() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  address text := lower(btrim(coalesce(new.email,'')));
  name text := left(coalesce(nullif(btrim(new.raw_user_meta_data->>'display_name'),''),
    nullif(split_part(address,'@',1),''),'Bazaar user'),120);
  handle text := regexp_replace(left(split_part(address,'@',1),32),'[^a-z0-9._-]+','_','g');
  signup public.bazaar_signup_emails%rowtype;
begin
  if new.is_anonymous or address='' or address like '%@accounts.kkcbazaar.invalid' then
    raise exception 'A valid email address is required.';
  end if;
  select * into signup from public.bazaar_signup_emails where email=address for update;
  if found and not signup.enabled then
    raise exception 'Registration is unavailable for this email address.';
  end if;

  if handle ~ '^[a-z0-9][a-z0-9._-]{2,31}$' then
    insert into public.profiles(id,auth_user_id,account_email,display_name,username,role,active)
    values (new.id,new.id,new.email,name,handle,'staff',false) on conflict (username) do nothing;
  end if;
  if not found or handle !~ '^[a-z0-9][a-z0-9._-]{2,31}$' then
    insert into public.profiles(id,auth_user_id,account_email,display_name,username,role,active)
    values (new.id,new.id,new.email,name,'acct_'||replace(new.id::text,'-',''),'staff',false);
  end if;
  if signup.id is not null and signup.registered_user_id is null then
    update public.bazaar_signup_emails set registered_user_id=new.id,confirmed_at=null where id=signup.id;
  end if;
  return new;
end $$;

create function public.authorize_bazaar_user_deletion(p_id uuid) returns text
language plpgsql security definer set search_path='' as $$
declare
  target public.profiles%rowtype;
begin
  if coalesce(nullif(current_setting('request.method',true),''),'POST')<>'POST' then
    raise exception 'Use POST to delete a user.' using errcode='PT405';
  end if;
  perform pg_advisory_xact_lock(431003);
  perform bazaar_private.require_super_admin();
  if p_id=auth.uid() then
    raise exception 'You cannot delete your own account.' using errcode='42501';
  end if;
  if exists (select 1 from bazaar_private.user_deletions where target_id=p_id and completed_at is not null) then
    return 'complete';
  end if;
  select * into target from public.profiles where id=p_id and auth_user_id=p_id;
  if not found then raise exception 'This user could not be found.' using errcode='PT404'; end if;
  if target.is_super_admin then
    raise exception 'Super administrator accounts are protected from deletion.' using errcode='42501';
  end if;
  if exists (select 1 from storage.objects where owner_id=p_id::text or owner=p_id) then
    raise exception 'This user owns uploaded files. Transfer ownership before deleting the account.' using errcode='PT409';
  end if;
  insert into bazaar_private.user_deletions(target_id,requested_by) values (p_id,auth.uid())
  on conflict (target_id) do update set requested_by=excluded.requested_by,requested_at=clock_timestamp();
  return 'authorized';
end $$;

-- Supabase Auth invokes this inside the hard-delete transaction. Any failure
-- rolls back the profile, approval, signup and Auth changes together.
create function bazaar_private.cleanup_auth_user_deletion() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  target public.profiles%rowtype;
  deletion bazaar_private.user_deletions%rowtype;
  retained boolean := false;
  stamp timestamptz := clock_timestamp();
begin
  if tg_op='UPDATE' and (old.deleted_at is not null or new.deleted_at is null) then return new; end if;
  perform pg_advisory_xact_lock(431003);
  select * into target from public.profiles where id=old.id for update;
  if target.is_super_admin then raise exception 'Super administrator accounts are protected from deletion.'; end if;
  if tg_op='UPDATE' then return new; end if;
  if target.id is null then return old; end if;
  select * into deletion from bazaar_private.user_deletions
    where target_id=old.id and completed_at is null and requested_at>stamp-interval '5 minutes';
  if not found or not exists (
    select 1 from public.profiles p join auth.users u on u.id=p.auth_user_id
    where p.id=deletion.requested_by and p.id<>old.id and p.is_super_admin and p.role='admin'
      and p.active and p.approval_status='approved' and p.deleted_at is null
      and u.deleted_at is null and u.email_confirmed_at is not null and not u.is_anonymous
  ) then
    raise exception 'Delete this account through User Management.';
  end if;
  if exists (select 1 from storage.objects where owner_id=old.id::text or owner=old.id) then
    raise exception 'Transfer ownership of uploaded files before deleting this account.';
  end if;

  update public.bazaar_signup_emails set registered_user_id=null,confirmed_at=null where registered_user_id=old.id;
  delete from bazaar_private.registration_tokens where profile_id=old.id or recipient_id=old.id;
  delete from bazaar_private.registration_mail where profile_id=old.id;

  begin
    delete from public.profiles where id=old.id;
  exception when foreign_key_violation then
    retained := true;
    update public.profiles set auth_user_id=null,account_email=null,display_name='Deleted user',
      username='deleted_'||replace(old.id::text,'-',''),role='staff',is_super_admin=false,
      deleted_at=coalesce(deleted_at,stamp),active=false,approval_status='suspended',
      approved_at=null,approved_by=null,rejected_at=null,rejected_by=null,rejection_reason=null,
      sessions_revoked_at=stamp
    where id=old.id;
  end;

  insert into public.audit_logs(actor_id,table_name,record_id,action,after_values)
    values (deletion.requested_by,'profiles',old.id::text,'DELETE',jsonb_build_object('profile_retained',retained));
  update bazaar_private.user_deletions set completed_at=stamp,profile_retained=retained where target_id=old.id;
  return old;
end $$;

create trigger bazaar_cleanup_auth_user_deletion before delete or update of deleted_at on auth.users
for each row execute function bazaar_private.cleanup_auth_user_deletion();

create function public.verified_bazaar_user_deletion(p_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('id',d.target_id,'deleted',true,'profile_retained',d.profile_retained)
  from bazaar_private.user_deletions d
  where d.target_id=p_id and d.completed_at is not null
    and not exists (select 1 from auth.users where id=p_id)
    and not exists (select 1 from auth.sessions where user_id=p_id)
    and not exists (select 1 from public.bazaar_signup_emails where registered_user_id=p_id)
    and not exists (select 1 from bazaar_private.registration_tokens where profile_id=p_id or recipient_id=p_id)
    and not exists (select 1 from bazaar_private.registration_mail where profile_id=p_id)
    and case when d.profile_retained then exists (
      select 1 from public.profiles where id=p_id and auth_user_id is null
        and account_email is null and deleted_at is not null and not active and not is_super_admin
        and display_name='Deleted user'
    ) else not exists (select 1 from public.profiles where id=p_id) end
$$;

revoke all on function bazaar_private.cleanup_auth_user_deletion(),
  public.authorize_bazaar_user_deletion(uuid),public.verified_bazaar_user_deletion(uuid) from public,anon,authenticated,service_role;
grant execute on function public.authorize_bazaar_user_deletion(uuid) to authenticated;
grant execute on function public.verified_bazaar_user_deletion(uuid) to service_role;
notify pgrst,'reload schema';
commit;
