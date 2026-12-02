begin;

alter table public.profiles
  add column approval_status text not null default 'pending',
  add column is_super_admin boolean not null default false,
  add column approved_at timestamptz,
  add column approved_by uuid references public.profiles(id),
  add column rejected_at timestamptz,
  add column rejected_by uuid references public.profiles(id),
  add column rejection_reason text,
  add column sessions_revoked_at timestamptz;

-- Preserve the authority of existing active accounts. Inactive, verified
-- accounts remain inactive, and unverified registrations still need approval.
update public.profiles p set approval_status=case
  when p.active then 'approved'
  when p.deleted_at is not null or u.email_confirmed_at is not null then 'suspended'
  else 'pending' end
from auth.users u where u.id=p.id;

-- Bootstrap an existing verified administrator without changing anyone's role.
update public.profiles set is_super_admin=true where id=(
  select p.id from public.profiles p join auth.users u on u.id=p.id
  where p.active and p.role='admin' and p.deleted_at is null and u.deleted_at is null
    and u.email_confirmed_at is not null and not u.is_anonymous
    and lower(u.email) not like '%@accounts.kkcbazaar.invalid'
  order by p.created_at,p.id limit 1
);

alter table public.profiles
  add constraint bazaar_approval_status check (approval_status in ('pending','approved','rejected','suspended')),
  add constraint bazaar_approval_active check (active=(approval_status='approved' and deleted_at is null)),
  add constraint bazaar_super_admin_role check (not is_super_admin or role='admin'),
  add constraint bazaar_rejection_reason_size check (char_length(rejection_reason)<=500);

-- Native verification and password recovery prove email ownership only.
drop trigger if exists bazaar_auth_confirm_signup on auth.users;
revoke all on function public.set_user_access(uuid,text,boolean) from public,anon,authenticated;

create or replace function bazaar_private.member() returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from public.profiles p join auth.users u on u.id=p.id
    where p.id=auth.uid() and p.active and p.approval_status='approved'
      and p.deleted_at is null and u.deleted_at is null and not u.is_anonymous
      and u.email_confirmed_at is not null and lower(u.email) not like '%@accounts.kkcbazaar.invalid'
      and (p.sessions_revoked_at is null or exists (
        select 1 from auth.sessions s where s.user_id=p.id and s.id::text=auth.jwt()->>'session_id'
      ))
  )
$$;

create or replace function bazaar_private.admin() returns boolean
language sql stable security definer set search_path='' as $$
  select bazaar_private.member() and exists (
    select 1 from public.profiles where id=auth.uid() and role='admin'
  )
$$;

create function bazaar_private.super_admin() returns boolean
language sql stable security definer set search_path='' as $$
  select bazaar_private.admin() and exists (
    select 1 from public.profiles where id=auth.uid() and is_super_admin
  )
$$;

create function bazaar_private.require_super_admin() returns void
language plpgsql security definer set search_path='' as $$
begin
  if not bazaar_private.super_admin() then
    raise exception 'Only a super administrator can manage user access.' using errcode='42501';
  end if;
end $$;

revoke all on function bazaar_private.super_admin(),bazaar_private.require_super_admin() from public,anon,authenticated;
grant execute on function bazaar_private.super_admin() to authenticated;

drop policy bazaar_profile_read on public.profiles;
create policy bazaar_profile_read on public.profiles for select to authenticated
  using (id=(select auth.uid()) or (select bazaar_private.super_admin()));

-- Ordinary administrators still see operational audit entries. Approval
-- records and rejection reasons are limited to super administrators.
drop policy bazaar_admin_read on public.audit_logs;
create policy bazaar_admin_read on public.audit_logs for select to authenticated
  using ((select bazaar_private.admin()) and (table_name<>'profiles' or (select bazaar_private.super_admin())));

create function bazaar_private.protect_last_super_admin() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if old.is_super_admin and old.active and (not new.is_super_admin or not new.active) then
    perform pg_advisory_xact_lock(431003);
    if not exists (
      select 1 from public.profiles p join auth.users u on u.id=p.id
      where p.id<>old.id and p.is_super_admin and p.active and p.approval_status='approved'
        and p.deleted_at is null and u.deleted_at is null and u.email_confirmed_at is not null
        and not u.is_anonymous and lower(u.email) not like '%@accounts.kkcbazaar.invalid'
    ) then
      raise exception 'The last active super administrator cannot lose access.';
    end if;
  end if;
  return new;
end $$;

create trigger bazaar_protect_last_super_admin before update on public.profiles
for each row when (old.is_super_admin and old.active and (not new.is_super_admin or not new.active))
execute function bazaar_private.protect_last_super_admin();

create table bazaar_private.registration_tokens (
  profile_id uuid primary key references public.profiles(id),
  recipient_id uuid not null references public.profiles(id),
  applicant_email text not null,
  token_hash bytea not null unique,
  expires_at timestamptz not null
);

create table bazaar_private.registration_mail (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id),
  kind text not null check (kind in ('request','approved','rejected')),
  state text not null default 'queued' check (state in ('queued','sending','sent','failed','cancelled')),
  attempts integer not null default 0,
  requested_at timestamptz not null default now(),
  available_at timestamptz not null default now(),
  attempted_at timestamptz,
  sent_at timestamptz,
  claim_id uuid,
  lease_until timestamptz,
  unique (profile_id,kind)
);
create index bazaar_registration_mail_due on bazaar_private.registration_mail(available_at)
  where state in ('queued','sending');
create index bazaar_registration_mail_attempted on bazaar_private.registration_mail(attempted_at);
create index bazaar_pending_registrations on public.profiles(approval_status) where deleted_at is null;

revoke all on bazaar_private.registration_tokens,bazaar_private.registration_mail from public,anon,authenticated,service_role;

create function bazaar_private.invalidate_registration_token_on_email_change() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  delete from bazaar_private.registration_tokens where profile_id=new.id;
  return new;
end $$;

create trigger bazaar_invalidate_registration_token after update of account_email on public.profiles
for each row when (old.account_email is distinct from new.account_email)
execute function bazaar_private.invalidate_registration_token_on_email_change();
revoke all on function bazaar_private.invalidate_registration_token_on_email_change() from public,anon,authenticated;

create function bazaar_private.enqueue_signup_approval() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into bazaar_private.registration_mail(profile_id,kind) values (new.id,'request')
  on conflict (profile_id,kind) do nothing;
  return new;
end $$;

create trigger bazaar_enqueue_signup_approval after insert on public.profiles
for each row when (new.approval_status='pending' and new.deleted_at is null)
execute function bazaar_private.enqueue_signup_approval();
revoke all on function bazaar_private.enqueue_signup_approval(),bazaar_private.protect_last_super_admin() from public,anon,authenticated;

create function public.pending_registration_count() returns integer
language plpgsql stable security definer set search_path='' as $$
begin
  perform bazaar_private.require_super_admin();
  return (select count(*)::integer from public.profiles where approval_status='pending' and deleted_at is null);
end $$;

create function bazaar_private.approval_token_profile(p_token text) returns uuid
language plpgsql volatile security definer set search_path='' as $$
declare
  target uuid;
begin
  perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
  if p_token ~ '^[a-f0-9]{64}$' then
    select t.profile_id into target
    from bazaar_private.registration_tokens t join public.profiles p on p.id=t.profile_id
    where t.token_hash=sha256(convert_to(p_token,'UTF8')) and t.recipient_id=auth.uid()
      and p.account_email=t.applicant_email
      and t.expires_at>clock_timestamp() and p.approval_status='pending' and p.deleted_at is null;
  end if;
  if target is null then raise exception 'This approval link is expired, already used, or unavailable to your account.'; end if;
  return target;
end $$;

create function public.review_registration_token(p_token text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare target uuid;
begin
  perform bazaar_private.require_super_admin();
  target := bazaar_private.approval_token_profile(p_token);
  return (select jsonb_build_object('name',display_name,'email',account_email,'registered_at',created_at)
    from public.profiles where id=target);
end $$;

create function public.registration_delivery_status(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform bazaar_private.require_super_admin();
  return coalesce((select jsonb_agg(jsonb_build_object('kind',kind,'state',state,
    'attempted_at',attempted_at,'sent_at',sent_at) order by requested_at desc)
    from bazaar_private.registration_mail where profile_id=p_id),'[]'::jsonb);
end $$;

create function public.manage_registration(
  p_action text,p_id uuid default null,p_token text default null,p_reason text default null,p_role text default null
) returns void
language plpgsql security definer set search_path='' as $$
declare
  target public.profiles%rowtype;
  target_id uuid := p_id;
  email_kind text;
  previous_mail bazaar_private.registration_mail%rowtype;
  stamp timestamptz := clock_timestamp();
begin
  if coalesce(nullif(current_setting('request.method',true),''),'POST')<>'POST' then
    raise exception 'Use POST to change account access.' using errcode='PT405';
  end if;
  perform pg_advisory_xact_lock(431003);
  perform bazaar_private.require_super_admin();
  if p_token is not null then
    if p_id is not null or p_action not in ('approve','reject') then raise exception 'Choose a valid approval action.'; end if;
    target_id := bazaar_private.approval_token_profile(p_token);
  end if;
  select * into target from public.profiles where id=target_id and deleted_at is null for update;
  if not found then raise exception 'This account is no longer available.'; end if;
  -- Recheck after locking the profile in case the applicant changed their email.
  if p_token is not null then perform bazaar_private.approval_token_profile(p_token); end if;

  case p_action
  when 'approve', 'reject' then
    if target.approval_status<>'pending' then raise exception 'This registration has already been reviewed.'; end if;
    if char_length(coalesce(p_reason,''))>500 then raise exception 'Limit the rejection reason to 500 characters.'; end if;
    email_kind := case p_action when 'approve' then 'approved' else 'rejected' end;
    update public.profiles set approval_status=email_kind,active=(p_action='approve'),role='staff',is_super_admin=false,
      approved_at=case when p_action='approve' then stamp end,
      approved_by=case when p_action='approve' then auth.uid() end,
      rejected_at=case when p_action='reject' then stamp end,
      rejected_by=case when p_action='reject' then auth.uid() end,
      rejection_reason=case when p_action='reject' then nullif(btrim(p_reason),'') end,
      sessions_revoked_at=stamp
    where id=target_id;
    delete from auth.sessions where user_id=target_id;
    delete from bazaar_private.registration_tokens where profile_id=target_id;
    update bazaar_private.registration_mail set state='cancelled',claim_id=null,lease_until=null
      where profile_id=target_id and kind='request' and state in ('queued','sending','failed');
    insert into bazaar_private.registration_mail(profile_id,kind) values (target_id,email_kind);
  when 'suspend' then
    if target.approval_status<>'approved' then raise exception 'Only approved accounts can be suspended.'; end if;
    update public.profiles set approval_status='suspended',active=false,sessions_revoked_at=stamp where id=target_id;
    delete from auth.sessions where user_id=target_id;
  when 'reactivate' then
    if target.approval_status<>'suspended' then raise exception 'Only suspended accounts can be reactivated.'; end if;
    update public.profiles set approval_status='approved',active=true,sessions_revoked_at=stamp where id=target_id;
    delete from auth.sessions where user_id=target_id;
  when 'role' then
    if target.approval_status<>'approved' or p_role is null or p_role not in ('staff','admin','super_admin') then
      raise exception 'Choose a valid role for an approved account.';
    end if;
    if p_role='super_admin' and not exists (
      select 1 from auth.users where id=target_id and deleted_at is null and not is_anonymous
        and email_confirmed_at is not null and lower(email) not like '%@accounts.kkcbazaar.invalid'
    ) then raise exception 'A super administrator must verify their email first.'; end if;
    update public.profiles set role=case when p_role='staff' then 'staff' else 'admin' end,
      is_super_admin=(p_role='super_admin') where id=target_id;
  when 'resend' then
    if target.approval_status='suspended' then raise exception 'Approval emails are unavailable for suspended accounts.'; end if;
    email_kind := case when target.approval_status='pending' then 'request' else target.approval_status end;
    select * into previous_mail from bazaar_private.registration_mail where profile_id=target_id and kind=email_kind for update;
    if found and (greatest(previous_mail.attempted_at,previous_mail.requested_at)>stamp-interval '1 minute'
      or (previous_mail.state='sending' and previous_mail.lease_until>stamp)) then
      raise exception 'Please wait before requesting another approval email.';
    end if;
    if email_kind='request' then delete from bazaar_private.registration_tokens where profile_id=target_id; end if;
    insert into bazaar_private.registration_mail(profile_id,kind,requested_at,available_at) values (target_id,email_kind,stamp,stamp)
    on conflict (profile_id,kind) do update set state='queued',attempts=0,
      requested_at=stamp,available_at=stamp,sent_at=null,claim_id=null,lease_until=null;
  else
    raise exception 'Choose a valid account action.';
  end case;
end $$;

-- Only the server worker can reserve email jobs or write token hashes.
create function public.claim_registration_email(p_admin_email text,p_token_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  job bazaar_private.registration_mail%rowtype;
  target public.profiles%rowtype;
  recipient uuid;
  stamp timestamptz := clock_timestamp();
begin
  perform pg_advisory_xact_lock(431003);
  if p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}$' then raise exception 'Invalid approval hash.'; end if;
  if (select count(*) from bazaar_private.registration_mail where attempted_at>stamp-interval '1 minute')>=10 then return null; end if;

  select p.id into recipient from public.profiles p join auth.users u on u.id=p.id
  where p.is_super_admin and p.active and p.approval_status='approved' and p.deleted_at is null
    and u.deleted_at is null and u.email_confirmed_at is not null and not u.is_anonymous
    and lower(u.email)=lower(btrim(p_admin_email));

  update bazaar_private.registration_mail set state='failed',lease_until=null,claim_id=null
    where state='sending' and lease_until<=stamp and attempts>=3;

  select m.* into job from bazaar_private.registration_mail m join public.profiles p on p.id=m.profile_id
  where p.deleted_at is null and p.account_email is not null and m.available_at<=stamp and m.attempts<3
    and (m.state='queued' or (m.state='sending' and m.lease_until<=stamp))
    and (case when m.kind='request' then p.approval_status='pending' and recipient is not null else p.approval_status=m.kind end)
  order by m.available_at,m.id limit 1 for update of m skip locked;
  if not found then return null; end if;

  select * into target from public.profiles where id=job.profile_id for share;
  if target.account_email is null or target.deleted_at is not null
    or target.approval_status<>(case when job.kind='request' then 'pending' else job.kind end) then
    return null;
  end if;
  if job.kind='request' then
    insert into bazaar_private.registration_tokens(profile_id,recipient_id,applicant_email,token_hash,expires_at)
    values (job.profile_id,recipient,target.account_email,decode(p_token_hash,'hex'),stamp+interval '24 hours')
    on conflict (profile_id) do update set recipient_id=excluded.recipient_id,applicant_email=excluded.applicant_email,
      token_hash=excluded.token_hash,expires_at=excluded.expires_at;
  end if;
  update bazaar_private.registration_mail set state='sending',claim_id=gen_random_uuid(),
    attempted_at=stamp,lease_until=stamp+interval '2 minutes',attempts=attempts+1
  where id=job.id returning * into job;
  return jsonb_build_object('id',job.id,'claim_id',job.claim_id,'kind',job.kind,'name',target.display_name,
    'email',target.account_email,'created_at',target.created_at,'reason',target.rejection_reason);
end $$;

create function public.finish_registration_email(p_id uuid,p_claim uuid,p_sent boolean) returns void
language sql security definer set search_path='' as $$
  update bazaar_private.registration_mail set
    state=case when p_sent then 'sent' when attempts<3 then 'queued' else 'failed' end,
    sent_at=case when p_sent then clock_timestamp() end,
    available_at=clock_timestamp()+case when attempts=1 then interval '5 minutes' else interval '15 minutes' end,
    claim_id=null,lease_until=null
  where id=p_id and claim_id=p_claim and state='sending'
$$;

revoke all on function bazaar_private.approval_token_profile(text) from public,anon,authenticated;
revoke all on function public.pending_registration_count(),public.review_registration_token(text),public.registration_delivery_status(uuid),
  public.manage_registration(text,uuid,text,text,text),public.claim_registration_email(text,text),public.finish_registration_email(uuid,uuid,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.pending_registration_count(),public.review_registration_token(text),
  public.registration_delivery_status(uuid),public.manage_registration(text,uuid,text,text,text) to authenticated;
grant execute on function public.claim_registration_email(text,text),public.finish_registration_email(uuid,uuid,boolean) to service_role;

notify pgrst,'reload schema';
commit;
