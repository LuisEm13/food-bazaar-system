begin;

alter table bazaar_private.payment_upload_tokens
  alter column code_hash drop not null,
  add column selection_token uuid,
  add constraint payment_upload_token_scope check (num_nonnulls(code_hash,selection_token)=1);

-- The selection from the public checker determines which account can receive a proof.
-- Keep the two-argument RPC available for clients loaded before this migration.
create function public.open_gcash_payment(p_selection uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  problem text := bazaar_private.balance_request_error('gcash-open');
  customer uuid;
  settings bazaar_private.payment_settings%rowtype;
  issued uuid;
  plan jsonb;
begin
  if problem is not null then return jsonb_build_object('error',problem); end if;
  select * into settings from bazaar_private.payment_settings;
  if not found or not settings.enabled then
    return jsonb_build_object('error','Online GCash payments are unavailable.');
  end if;

  select cs.customer_id into customer
  from bazaar_private.balance_selections cs
  where cs.token=p_selection and cs.expires_at>statement_timestamp();
  if not found then
    return jsonb_build_object('error','The balance selection is invalid or expired. Search for your name again.');
  end if;

  plan := bazaar_private.gcash_plan(customer,0,null);
  if (plan->>'outstanding')::numeric<=0 then
    return jsonb_build_object('error','There is no outstanding balance.');
  end if;

  delete from bazaar_private.payment_upload_tokens where expires_at<=statement_timestamp();
  select t.token into issued
  from bazaar_private.payment_upload_tokens t
  where t.customer_id=customer and t.selection_token=p_selection and t.qr_path=settings.qr_path
    and t.expires_at>statement_timestamp()
  order by t.expires_at desc limit 1;
  if issued is null then
    if (select count(*) from bazaar_private.payment_upload_tokens where customer_id=customer)>=10 then
      return jsonb_build_object('error','Too many requests. Please wait a minute and try again.');
    end if;
    insert into bazaar_private.payment_upload_tokens(customer_id,selection_token,qr_path,expires_at)
    values(customer,p_selection,settings.qr_path,clock_timestamp()+interval '15 minutes') returning token into issued;
  end if;
  return jsonb_build_object('token',issued,'account_name',settings.account_name,'instructions',settings.instructions,
    'outstanding',plan->'outstanding');
end $$;

revoke all on function public.open_gcash_payment(uuid) from public;
grant execute on function public.open_gcash_payment(uuid) to anon,authenticated;

create or replace function bazaar_private.valid_gcash_token(p_token uuid) returns uuid
language sql stable set search_path='' as $$
  select t.customer_id from bazaar_private.payment_upload_tokens t
  join bazaar_private.payment_settings s on s.enabled and s.qr_path=t.qr_path
  left join bazaar_private.payment_access_codes a
    on a.customer_id=t.customer_id and a.code_hash=t.code_hash and a.expires_at>statement_timestamp()
  where t.token=p_token and t.expires_at>statement_timestamp()
    and (t.selection_token is not null or a.customer_id is not null)
    and exists(select 1 from public.system_settings where id and public_balance_checker_enabled)
$$;

create or replace function public.submit_gcash_proof(p_token uuid,p_request uuid,p_amount numeric,p_path text,p_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  customer uuid := bazaar_private.valid_gcash_token(p_token);
  existing bazaar_private.payment_submissions%rowtype;
  payment bazaar_private.payment_submissions%rowtype;
  settings bazaar_private.payment_settings%rowtype;
  plan jsonb;
begin
  if customer is null then raise exception 'The payment session expired. Open the payment form again.'; end if;
  if p_request is null or p_amount is null or p_amount not between 0.01 and 99999999999999.99
    or p_amount<>round(p_amount,2) or p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Enter a valid payment amount.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(customer::text,431031));
  select * into existing from bazaar_private.payment_submissions where customer_id=customer and
    (idempotency_key=p_request or (proof_hash=p_hash and amount=p_amount and status in ('pending','approved')))
    order by (idempotency_key=p_request) desc limit 1;
  if found then
    -- Only a retry of the original request can retrieve its private status link.
    if (existing.idempotency_key,existing.amount,existing.proof_hash) is distinct from (p_request,p_amount,p_hash) then
      raise exception 'This submission request was already used.';
    end if;
    return jsonb_build_object('id',existing.id,'status_key',existing.status_key,'used_upload',false);
  end if;
  if (select count(*) from bazaar_private.payment_submissions where customer_id=customer and status='pending')>=3
    or (select count(*) from bazaar_private.payment_submissions where customer_id=customer and created_at>clock_timestamp()-interval '1 day')>=8 then
    raise exception 'Too many payment submissions. Check the status of your previous submissions.';
  end if;
  plan := bazaar_private.gcash_plan(customer,p_amount,null);
  if (plan->>'applied')::numeric<>p_amount then raise exception 'The payment amount exceeds the current outstanding balance.'; end if;
  if not exists(select 1 from storage.objects where bucket_id='payment-proofs' and name=p_path) then
    raise exception 'The payment screenshot could not be verified.';
  end if;
  select * into settings from bazaar_private.payment_settings;
  perform pg_advisory_xact_lock(hashtextextended(p_hash,431032));
  insert into bazaar_private.payment_submissions(customer_id,idempotency_key,amount,outstanding_at_submission,original_plan,eligible_balances,proof_path,proof_hash,duplicate_proof)
  values(customer,p_request,p_amount,(plan->>'outstanding')::numeric,plan->'allocations',plan->'eligible',p_path,p_hash,
    exists(select 1 from bazaar_private.payment_submissions where proof_hash=p_hash and status<>'rejected'))
  returning * into payment;
  insert into bazaar_private.payment_notifications(submission_id,status,last_error)
  values(payment.id,case when not settings.email_enabled then 'disabled' when settings.recipient is null then 'failed' else 'pending' end,
    case when settings.email_enabled and settings.recipient is null then 'Missing notification recipient' end);
  return jsonb_build_object('id',payment.id,'status_key',payment.status_key,'used_upload',true);
end $$;

notify pgrst, 'reload schema';

commit;
