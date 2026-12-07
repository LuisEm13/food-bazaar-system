begin;

create or replace function public.manage_registration(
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
      sessions_revoked_at=case when p_action='reject' then stamp else target.sessions_revoked_at end
    where id=target_id;
    -- Approval grants access through the verified profile and keeps valid Auth sessions.
    if p_action='reject' then delete from auth.sessions where user_id=target_id; end if;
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

commit;
