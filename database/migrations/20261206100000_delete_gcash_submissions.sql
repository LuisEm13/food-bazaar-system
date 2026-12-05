begin;

alter table bazaar_private.payment_submissions
  add column deleted_at timestamptz,
  drop constraint payment_submissions_status_check,
  add constraint payment_submissions_status_check check (
    (deleted_at is null and status in ('pending','approved','rejected'))
    or (deleted_at is not null and status in ('removed','approved'))
  );

create function public.delete_gcash_submission(p_id uuid,p_expected_status text) returns void
language plpgsql security definer set search_path='' as $$
declare
  submission bazaar_private.payment_submissions%rowtype;
  removed_at timestamptz;
begin
  perform bazaar_private.require_member(true);
  select * into submission from bazaar_private.payment_submissions where id=p_id for update;
  if not found then raise exception 'The payment submission is unavailable.'; end if;
  if submission.deleted_at is not null then return; end if;
  if submission.status is distinct from p_expected_status then
    raise exception 'The submission status changed. Reopen it before deleting.';
  end if;

  -- Keep approval evidence, credited payments, and the receipt of a confirmed payment.
  removed_at := clock_timestamp();
  update bazaar_private.payment_submissions
    set deleted_at=removed_at,status=case when status='approved' then status else 'removed' end
    where id=p_id;
  update bazaar_private.payment_notifications set status='disabled',claim=null,last_error=null
    where submission_id=p_id and status in ('pending','failed');
  insert into public.audit_logs(actor_id,table_name,record_id,action,before_values,after_values)
    values(auth.uid(),'payment_submissions',p_id::text,'DELETE',jsonb_build_object('status',submission.status),
      jsonb_build_object('deleted_at',removed_at));
end $$;

revoke all on function public.delete_gcash_submission(uuid,text) from public,anon;
grant execute on function public.delete_gcash_submission(uuid,text) to authenticated;

create or replace function public.list_gcash_submissions(p_status text,p_search text,p_bazaar date,p_from date,p_to date,p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform bazaar_private.require_member(true);
  return jsonb_build_object('pending',(select count(*) from bazaar_private.payment_submissions where status='pending'),'rows',(
    select coalesce(jsonb_agg(to_jsonb(r) order by (r.status='pending') desc,r.created_at desc,r.id desc),'[]'::jsonb) from (
      select s.id,c.name,s.amount,s.status,s.created_at,s.duplicate_proof,n.status as notification_status,
        (bazaar_private.gcash_plan(s.customer_id,0,null)->>'outstanding')::numeric outstanding,
        array(select distinct x.date from jsonb_to_recordset(s.original_plan) as x(date date) order by x.date) as dates
      from bazaar_private.payment_submissions s join public.customers c on c.id=s.customer_id
      join bazaar_private.payment_notifications n on n.submission_id=s.id
      where s.deleted_at is null and (p_status is null or s.status=p_status)
        and (coalesce(p_search,'')='' or strpos(lower(c.name),lower(left(btrim(p_search),160)))=1)
        and (p_bazaar is null or exists(select 1 from jsonb_to_recordset(s.original_plan) as x(date date) where x.date=p_bazaar))
        and (p_from is null or s.created_at>=(p_from::timestamp at time zone 'Asia/Manila'))
        and (p_to is null or s.created_at<((p_to+1)::timestamp at time zone 'Asia/Manila'))
      order by (s.status='pending') desc,s.created_at desc,s.id desc
      limit 25 offset greatest(coalesce(p_offset,0),0)
    ) r
  ));
end $$;

create or replace function public.get_gcash_submission(p_id uuid,p_amount numeric default null,p_received timestamptz default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform bazaar_private.require_member(true);
  return (select (to_jsonb(s)-'status_key'-'proof_hash'-'idempotency_key'-'eligible_balances'-'deleted_at')
    || jsonb_build_object('name',c.name,'notification_status',n.status,'notification_error',n.last_error,
      'plan',bazaar_private.gcash_plan(s.customer_id,coalesce(p_amount,s.amount),p_received,s.eligible_balances)-'eligible')
    from bazaar_private.payment_submissions s join public.customers c on c.id=s.customer_id
    join bazaar_private.payment_notifications n on n.submission_id=s.id where s.id=p_id and s.deleted_at is null);
end $$;

notify pgrst, 'reload schema';

commit;
