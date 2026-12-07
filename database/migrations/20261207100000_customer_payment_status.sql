begin;

alter table bazaar_private.payment_submissions add column customer_rejection_reason text
  check (customer_rejection_reason in ('unverified','amount_mismatch','unreadable','duplicate'));

create function public.reject_gcash_payment(p_id uuid,p_note text,p_customer_reason text) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform bazaar_private.require_member(true);
  if p_customer_reason is null or p_customer_reason not in ('unverified','amount_mismatch','unreadable','duplicate') then
    raise exception 'Choose a valid customer-facing reason.';
  end if;
  perform public.review_gcash_payment(p_id,'reject',false,null,null,null,p_note,null);
  update bazaar_private.payment_submissions set customer_rejection_reason=p_customer_reason
    where id=p_id and deleted_at is null and status='rejected' and customer_rejection_reason is null;
end $$;

create function public.get_gcash_status_recovery(p_id uuid) returns uuid
language plpgsql stable security definer set search_path='' as $$
declare receipt_key uuid;
begin
  perform bazaar_private.require_member(true);
  select status_key into receipt_key from bazaar_private.payment_submissions
    where id=p_id and deleted_at is null and created_at>statement_timestamp()-interval '90 days';
  if receipt_key is null then raise exception 'The payment status link is invalid or expired.'; end if;
  return receipt_key;
end $$;

-- Keep existing receipt links redeemable during their original lifetime.
create or replace function public.gcash_payment_status(p_key uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare problem text := bazaar_private.balance_request_error('gcash-status');
begin
  if problem is not null then return jsonb_build_object('error',problem); end if;
  return (select jsonb_build_object('status',status,'amount',amount,'created_at',created_at)
    from bazaar_private.payment_submissions where status_key=p_key and created_at>statement_timestamp()-interval '90 days');
end $$;

create function public.get_customer_payment_submissions(p_selection uuid,p_keys uuid[]) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  problem text := bazaar_private.balance_request_error('gcash-history');
  customer uuid;
begin
  if problem is not null then return jsonb_build_object('error',problem); end if;
  if coalesce(cardinality(p_keys),0) not between 1 and 48 then return jsonb_build_object('rows','[]'::jsonb); end if;
  select customer_id into customer from bazaar_private.balance_selections
    where token=p_selection and expires_at>statement_timestamp();
  if not found then return jsonb_build_object('rows','[]'::jsonb); end if;
  return (select jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('method','GCash','status',s.status,
    'amount',s.amount,'submitted_at',s.created_at,'confirmed_at',case when s.status='approved' then s.reviewed_at end,
    'rejection_reason',case when s.status='rejected' then coalesce(s.customer_rejection_reason,'unverified') end)
    order by s.created_at desc,s.id desc),'[]'::jsonb))
    from bazaar_private.payment_submissions s
    where s.customer_id=customer and s.status_key=any(p_keys) and s.status in ('pending','approved','rejected')
      and s.created_at>statement_timestamp()-interval '90 days');
end $$;

revoke all on function public.reject_gcash_payment(uuid,text,text) from public,anon;
grant execute on function public.reject_gcash_payment(uuid,text,text) to authenticated;
revoke all on function public.get_gcash_status_recovery(uuid) from public,anon;
grant execute on function public.get_gcash_status_recovery(uuid) to authenticated;
revoke all on function public.get_customer_payment_submissions(uuid,uuid[]) from public;
grant execute on function public.get_customer_payment_submissions(uuid,uuid[]) to anon,authenticated;

notify pgrst, 'reload schema';

commit;
