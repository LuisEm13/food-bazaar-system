begin;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values
  ('payment-proofs','payment-proofs',false,5242880,array['image/jpeg','image/png','image/webp']),
  ('payment-qr','payment-qr',false,5242880,array['image/jpeg','image/png','image/webp']);
create policy bazaar_gcash_service_only on storage.objects as restrictive for all to anon,authenticated
  using (bucket_id not in ('payment-proofs','payment-qr'))
  with check (bucket_id not in ('payment-proofs','payment-qr'));

create table bazaar_private.payment_settings (
  singleton boolean primary key default true check (singleton),
  qr_path text,
  account_name text not null default '' check (length(account_name)<=160),
  enabled boolean not null default false,
  instructions text not null default '' check (length(instructions)<=1500),
  email_enabled boolean not null default true,
  recipient text check (length(recipient)<=254 and recipient ~ '^[^[:space:]@,;<>]+@[^[:space:]@,;<>]+\.[^[:space:]@,;<>]+$'),
  check (not enabled or (qr_path is not null and account_name<>''))
);
insert into bazaar_private.payment_settings(singleton) values(true);

create table bazaar_private.payment_access_codes (
  customer_id uuid primary key references public.customers(id) on delete cascade,
  code_hash bytea unique not null,
  expires_at timestamptz not null
);
create table bazaar_private.payment_upload_tokens (
  token uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete cascade,
  code_hash bytea not null,
  qr_path text not null,
  expires_at timestamptz not null
);
create index bazaar_payment_token_expiry on bazaar_private.payment_upload_tokens(expires_at);
create table bazaar_private.payment_submissions (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id),
  idempotency_key uuid not null,
  amount numeric(16,2) not null check (amount>0),
  outstanding_at_submission numeric(24,2) not null,
  original_plan jsonb not null,
  eligible_balances jsonb not null,
  proof_path text unique not null,
  proof_hash text not null check (proof_hash ~ '^[0-9a-f]{64}$'),
  duplicate_proof boolean not null default false,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default clock_timestamp(),
  status_key uuid unique not null default gen_random_uuid(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.profiles(id),
  review_note text,
  received_at timestamptz,
  verified_amount numeric(16,2),
  verified_reference text,
  posted_plan jsonb,
  unique(customer_id,idempotency_key)
);
create index bazaar_payment_submissions_review on bazaar_private.payment_submissions(status,created_at desc,id);
create index bazaar_payment_submissions_customer on bazaar_private.payment_submissions(customer_id,status);
create index bazaar_payment_submissions_proof_hash on bazaar_private.payment_submissions(proof_hash);
create table bazaar_private.payment_notifications (
  submission_id uuid primary key references bazaar_private.payment_submissions(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','sent','failed','disabled')),
  attempts integer not null default 0,
  next_attempt timestamptz not null default clock_timestamp(),
  claim uuid,
  last_error text
);
create table bazaar_private.gcash_transaction_references (
  reference text primary key
);

alter table bazaar_private.payment_settings enable row level security;
alter table bazaar_private.payment_access_codes enable row level security;
alter table bazaar_private.payment_upload_tokens enable row level security;
alter table bazaar_private.payment_submissions enable row level security;
alter table bazaar_private.payment_notifications enable row level security;
alter table bazaar_private.gcash_transaction_references enable row level security;
revoke all on bazaar_private.payment_settings,bazaar_private.payment_access_codes,bazaar_private.payment_upload_tokens,
  bazaar_private.payment_submissions,bazaar_private.payment_notifications,bazaar_private.gcash_transaction_references
from public,anon,authenticated;

create function bazaar_private.gcash_reference(p_reference text) returns text
language sql immutable set search_path='' as $$
  select nullif(lower(regexp_replace(coalesce(p_reference,''),'[[:space:]-]+','','g')),'')
$$;
lock table public.payments,public.previous_bazaar_receipts in share row exclusive mode;
insert into bazaar_private.gcash_transaction_references(reference)
select distinct bazaar_private.gcash_reference(reference) from (
  select reference from public.payments where method='GCash' and amount>0
  union all select reference from public.previous_bazaar_receipts where method='GCash'
) existing where bazaar_private.gcash_reference(reference) is not null;

create function bazaar_private.claim_gcash_reference(p_reference text) returns void
language plpgsql set search_path='' as $$
declare normalized text := bazaar_private.gcash_reference(p_reference);
begin
  if normalized is null then return; end if;
  insert into bazaar_private.gcash_transaction_references(reference) values(normalized) on conflict do nothing;
  if not found then raise exception 'This GCash transaction reference has already been recorded.'; end if;
end $$;
create function bazaar_private.guard_gcash_reference() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.method='GCash' and new.amount>0 then perform bazaar_private.claim_gcash_reference(new.reference); end if;
  return new;
end $$;
create trigger bazaar_guard_order_reference before insert on public.payments
  for each row execute function bazaar_private.guard_gcash_reference();
create trigger bazaar_guard_previous_reference before insert on public.previous_bazaar_receipts
  for each row execute function bazaar_private.guard_gcash_reference();

create function public.get_gcash_payment_settings() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform bazaar_private.require_member(true);
  return (select to_jsonb(s)-'singleton' from bazaar_private.payment_settings s);
end $$;

create function public.save_gcash_payment_settings(p_settings jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare path text;
begin
  perform bazaar_private.require_member(true);
  lock table bazaar_private.payment_settings in share row exclusive mode;
  select case when p_settings ? 'qr_path' then nullif(p_settings->>'qr_path','') else qr_path end into path
    from bazaar_private.payment_settings;
  if path is not null and not exists (select 1 from storage.objects o where o.bucket_id='payment-qr' and o.name=path) then
    raise exception 'Upload the official GCash QR image first.';
  end if;
  if coalesce((p_settings->>'enabled')::boolean,false) and nullif(btrim(p_settings->>'account_name'),'') is null then
    raise exception 'Enter the official GCash account name.';
  end if;
  update bazaar_private.payment_settings set qr_path=path,account_name=btrim(coalesce(p_settings->>'account_name','')),
    enabled=coalesce((p_settings->>'enabled')::boolean,false) and path is not null,
    instructions=btrim(coalesce(p_settings->>'instructions','')),
    email_enabled=coalesce((p_settings->>'email_enabled')::boolean,false),
    recipient=nullif(lower(btrim(p_settings->>'recipient')),'');
  update bazaar_private.payment_notifications n
    set status=case when not s.email_enabled then 'disabled' else 'failed' end,
      last_error=case when s.email_enabled then 'Missing notification recipient' end
    from bazaar_private.payment_settings s where n.status='pending' and n.claim is null
      and (not s.email_enabled or s.recipient is null);
  return public.get_gcash_payment_settings();
end $$;

create function public.issue_gcash_payment_code(p_customer uuid) returns text
language plpgsql security definer set search_path='' as $$
declare access_code text := left(replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-',''),24);
begin
  perform bazaar_private.require_member(true);
  insert into bazaar_private.payment_access_codes as codes(customer_id,code_hash,expires_at)
  values(p_customer,sha256(convert_to(access_code,'UTF8')),clock_timestamp()+interval '30 days')
  on conflict (customer_id) do update set code_hash=excluded.code_hash,expires_at=excluded.expires_at;
  insert into public.audit_logs(actor_id,table_name,record_id,action)
  values(auth.uid(),'payment_access_codes',p_customer::text,'UPDATE');
  return access_code;
end $$;

create function bazaar_private.gcash_plan(p_customer uuid,p_amount numeric,p_received timestamptz,p_eligible jsonb default null) returns jsonb
language sql stable set search_path='' as $$
  with dues as (
    select 'order'::text kind,s.id,e.event_date,s.created_at,s.balance
    from public.sales s join public.bazaar_events e on e.id=s.event_id
    where s.customer_id=p_customer and s.voided_at is null and s.balance>0
      and (p_received is null or date_trunc('minute',s.created_at)<=p_received)
      and (p_eligible is null or p_eligible @> jsonb_build_array(jsonb_build_object('kind','order','id',s.id)))
    union all
    select 'previous',b.id,b.bazaar_date,b.created_at,b.balance
    from public.bazaar_previous_receivables b where b.customer_id=p_customer and b.voided_at is null and b.balance>0
      and (p_received is null or b.bazaar_date<=(p_received at time zone 'Asia/Manila')::date)
      and (p_eligible is null or p_eligible @> jsonb_build_array(jsonb_build_object('kind','previous','id',b.id)))
  ), ordered as (
    select *,greatest(0,least(balance,p_amount-coalesce(sum(balance) over(
      order by event_date,date_trunc('milliseconds',created_at),kind,id rows between unbounded preceding and 1 preceding),0))) as applied from dues
  )
  select jsonb_build_object('outstanding',coalesce(sum(balance),0),'applied',coalesce(sum(applied),0),
    'allocations',coalesce(jsonb_agg(jsonb_build_object('kind',kind,'id',id,'date',event_date,'balance',balance,'amount',applied)
      order by event_date,date_trunc('milliseconds',created_at),kind,id) filter (where applied>0),'[]'::jsonb),
    'eligible',coalesce(jsonb_agg(jsonb_build_object('kind',kind,'id',id)),'[]'::jsonb))
  from ordered
$$;

create function public.open_gcash_payment(p_selection uuid,p_code text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  problem text := bazaar_private.balance_request_error('gcash-open');
  customer uuid;
  code_hash bytea;
  settings bazaar_private.payment_settings%rowtype;
  issued uuid;
  plan jsonb;
begin
  if problem is not null then return jsonb_build_object('error',problem); end if;
  select * into settings from bazaar_private.payment_settings;
  if not settings.enabled then return jsonb_build_object('error','Online GCash payments are unavailable.'); end if;
  select cs.customer_id,a.code_hash into customer,code_hash
  from bazaar_private.balance_selections cs join bazaar_private.payment_access_codes a using(customer_id)
  where cs.token=p_selection and cs.expires_at>statement_timestamp() and a.expires_at>statement_timestamp()
    and p_code ~ '^[0-9a-fA-F]{24}$' and a.code_hash=sha256(convert_to(lower(p_code),'UTF8'));
  if not found then return jsonb_build_object('error','The payment access code or balance selection is invalid or expired.'); end if;
  plan := bazaar_private.gcash_plan(customer,0,null);
  if (plan->>'outstanding')::numeric<=0 then return jsonb_build_object('error','There is no outstanding balance.'); end if;
  delete from bazaar_private.payment_upload_tokens where expires_at<statement_timestamp();
  if (select count(*) from bazaar_private.payment_upload_tokens where customer_id=customer)>=10 then
    return jsonb_build_object('error','Too many requests. Please wait a minute and try again.');
  end if;
  insert into bazaar_private.payment_upload_tokens(customer_id,code_hash,qr_path,expires_at)
  values(customer,code_hash,settings.qr_path,clock_timestamp()+interval '15 minutes') returning token into issued;
  return jsonb_build_object('token',issued,'account_name',settings.account_name,'instructions',settings.instructions,
    'outstanding',plan->'outstanding');
end $$;

create function public.gcash_payment_enabled() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from bazaar_private.payment_settings where enabled)
     and exists(select 1 from public.system_settings where id and public_balance_checker_enabled)
$$;

create function bazaar_private.valid_gcash_token(p_token uuid) returns uuid
language sql stable set search_path='' as $$
  select t.customer_id from bazaar_private.payment_upload_tokens t join bazaar_private.payment_access_codes a using(customer_id)
  join bazaar_private.payment_settings s on s.enabled and s.qr_path=t.qr_path
  where t.token=p_token and t.expires_at>statement_timestamp() and a.expires_at>statement_timestamp() and a.code_hash=t.code_hash
    and exists(select 1 from public.system_settings where id and public_balance_checker_enabled)
$$;

create function public.gcash_upload_gate(p_token uuid,p_ip text,p_upload boolean) returns text
language plpgsql security definer set search_path='' as $$
declare
  customer uuid := bazaar_private.valid_gcash_token(p_token);
  rate_key text;
  counted integer;
  minute_start timestamptz := date_trunc('minute',statement_timestamp());
begin
  if customer is null then raise exception 'The payment session expired. Open the payment form again.'; end if;
  foreach rate_key in array array['global','customer:'||customer::text,
    'ip:'||encode(sha256(convert_to(left(coalesce(p_ip,'unknown'),128),'UTF8')),'hex')]
  loop
    insert into bazaar_private.balance_request_windows as w(window_start,bucket)
    values(minute_start,(case when p_upload then 'gcash-upload:' else 'gcash-qr:' end)||rate_key)
    on conflict (window_start,bucket) do update set hits=w.hits+1 where w.hits<case
      when rate_key='global' then 60 when rate_key like 'customer:%' then 4 else 12 end
    returning hits into counted;
    if counted is null then raise exception 'Too many requests. Please wait a minute and try again.'; end if;
  end loop;
  return (select qr_path from bazaar_private.payment_upload_tokens where token=p_token);
end $$;

create function public.submit_gcash_proof(p_token uuid,p_request uuid,p_amount numeric,p_path text,p_hash text) returns jsonb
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
    if (existing.amount,existing.proof_hash) is distinct from (p_amount,p_hash) then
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

create function public.gcash_payment_status(p_key uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare problem text := bazaar_private.balance_request_error('gcash-status');
begin
  if problem is not null then return jsonb_build_object('error',problem); end if;
  return (select jsonb_build_object('id',id,'status',status,'amount',amount,'created_at',created_at,
    'reason',case when status='rejected' then review_note end)
    from bazaar_private.payment_submissions where status_key=p_key and created_at>statement_timestamp()-interval '90 days');
end $$;

create function public.list_gcash_submissions(p_status text,p_search text,p_bazaar date,p_from date,p_to date,p_offset integer default 0) returns jsonb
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
      where (p_status is null or s.status=p_status)
        and (coalesce(p_search,'')='' or strpos(lower(c.name),lower(left(btrim(p_search),160)))=1)
        and (p_bazaar is null or exists(select 1 from jsonb_to_recordset(s.original_plan) as x(date date) where x.date=p_bazaar))
        and (p_from is null or s.created_at>=(p_from::timestamp at time zone 'Asia/Manila'))
        and (p_to is null or s.created_at<((p_to+1)::timestamp at time zone 'Asia/Manila'))
      order by (s.status='pending') desc,s.created_at desc,s.id desc
      limit 25 offset greatest(coalesce(p_offset,0),0)
    ) r
  ));
end $$;

create function public.count_pending_gcash_payments() returns integer
language plpgsql stable security definer set search_path='' as $$
begin
  perform bazaar_private.require_member(true);
  return (select count(*)::integer from bazaar_private.payment_submissions where status='pending');
end $$;

create function public.get_gcash_submission(p_id uuid,p_amount numeric default null,p_received timestamptz default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform bazaar_private.require_member(true);
  return (select (to_jsonb(s)-'status_key'-'proof_hash'-'idempotency_key'-'eligible_balances')
    || jsonb_build_object('name',c.name,'notification_status',n.status,'notification_error',n.last_error,
      'plan',bazaar_private.gcash_plan(s.customer_id,coalesce(p_amount,s.amount),p_received,s.eligible_balances)-'eligible')
    from bazaar_private.payment_submissions s join public.customers c on c.id=s.customer_id
    join bazaar_private.payment_notifications n on n.submission_id=s.id where s.id=p_id);
end $$;

create function public.review_gcash_payment(p_id uuid,p_decision text,p_verified boolean,p_amount numeric,p_received timestamptz,
  p_reference text,p_note text,p_expected jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare
  s bazaar_private.payment_submissions%rowtype;
  plan jsonb;
  entry record;
  historical jsonb;
  historical_total numeric;
  first_previous uuid;
  posted jsonb := '[]'::jsonb;
  receipt uuid;
begin
  perform bazaar_private.require_member(true);
  select * into s from bazaar_private.payment_submissions where id=p_id for update;
  if not found then raise exception 'The payment submission is unavailable.'; end if;
  if s.status<>'pending' then
    if s.status='approved' and p_decision='approve'
      and (s.verified_amount,s.received_at,bazaar_private.gcash_reference(s.verified_reference))
        is not distinct from (p_amount,p_received,bazaar_private.gcash_reference(p_reference)) then return; end if;
    if s.status='rejected' and p_decision='reject' and s.review_note=btrim(p_note) then return; end if;
    raise exception 'This payment submission has already been reviewed.';
  end if;
  if p_decision is null or p_decision not in ('approve','reject','reconcile') or length(coalesce(p_note,''))>500
    or length(coalesce(p_reference,''))>160 then raise exception 'Enter valid payment review details.'; end if;
  if p_decision in ('reject','reconcile') and nullif(btrim(p_note),'') is null then raise exception 'Enter a reason for the payment review.'; end if;
  if p_decision='reject' then
    update bazaar_private.payment_submissions set status='rejected',reviewed_at=clock_timestamp(),reviewed_by=auth.uid(),review_note=btrim(p_note) where id=p_id;
    insert into public.audit_logs(actor_id,table_name,record_id,action,after_values)
    values(auth.uid(),'payment_submissions',p_id::text,'REJECT',jsonb_build_object('reason',btrim(p_note)));
    return;
  end if;
  if p_verified is not true or p_received is null or p_received>clock_timestamp()
    or p_amount is null or p_amount not between 0.01 and 99999999999999.99 or p_amount<>round(p_amount,2) then
    raise exception 'Verify the actual GCash amount and receipt date before continuing.';
  end if;
  if p_decision='reconcile' then
    update bazaar_private.payment_submissions set verified_amount=p_amount,received_at=p_received,
      verified_reference=nullif(btrim(p_reference),''),review_note=btrim(p_note),reviewed_by=auth.uid(),reviewed_at=clock_timestamp() where id=p_id;
    insert into public.audit_logs(actor_id,table_name,record_id,action,after_values)
    values(auth.uid(),'payment_submissions',p_id::text,'RECONCILE',jsonb_build_object('reason',btrim(p_note),'received_at',p_received,
      'verified_amount',p_amount,'verified_reference',nullif(btrim(p_reference),'')));
    return;
  end if;
  if (p_amount<>s.amount or p_amount<>coalesce(s.verified_amount,p_amount)) and nullif(btrim(p_note),'') is null then
    raise exception 'Enter a reason for the change in payment amount.';
  end if;
  perform pg_advisory_xact_lock_shared(431002);
  perform pg_advisory_xact_lock(431007);
  perform 1 from public.sales where customer_id=s.customer_id and voided_at is null order by id for update;
  plan := bazaar_private.gcash_plan(s.customer_id,p_amount,p_received,s.eligible_balances);
  if (plan->>'applied')::numeric<>p_amount then raise exception 'The payment exceeds the eligible balance. Save a reconciliation note before crediting funds.'; end if;
  if (plan->'allocations') is distinct from p_expected then raise exception 'The balances changed. Refresh and confirm the new allocation.'; end if;
  if s.verified_amount is null and exists (
    select 1 from jsonb_to_recordset(s.original_plan) as original(kind text,id uuid,balance numeric)
    where not exists (select 1 from jsonb_to_recordset(
      bazaar_private.gcash_plan(s.customer_id,s.amount,null,s.eligible_balances)->'allocations'
    ) as current_due(kind text,id uuid,balance numeric)
      where (current_due.kind,current_due.id,current_due.balance)=(original.kind,original.id,original.balance))
  ) then raise exception 'A balance was paid or changed after submission. Reconcile the payment before approval.'; end if;
  perform bazaar_private.claim_gcash_reference(p_reference);
  for entry in select * from jsonb_to_recordset(plan->'allocations') as x(kind text,id uuid,amount numeric) loop
    if entry.kind<>'order' then continue; end if;
    receipt := public.record_bazaar_payment(entry.id,gen_random_uuid(),entry.amount,'GCash','',p_received,false);
    posted := posted||jsonb_build_array(jsonb_build_object('kind','order','id',entry.id,'receipt',receipt,'amount',entry.amount));
  end loop;
  select coalesce(jsonb_agg(jsonb_build_object('id',v->'id','amount',v->'amount') order by i),'[]'::jsonb),
    coalesce(sum((v->>'amount')::numeric),0)
  into historical,historical_total from jsonb_array_elements(plan->'allocations') with ordinality a(v,i) where v->>'kind'='previous';
  if historical_total>0 then
    first_previous := (historical->0->>'id')::uuid;
    receipt := public.record_previous_bazaar_payment(gen_random_uuid(),first_previous,historical_total,'GCash','',p_received,true,historical);
    posted := posted||jsonb_build_array(jsonb_build_object('kind','previous','receipt',receipt,'allocations',historical,'amount',historical_total));
  end if;
  update bazaar_private.payment_submissions set status='approved',reviewed_at=clock_timestamp(),reviewed_by=auth.uid(),review_note=nullif(btrim(p_note),''),
    received_at=p_received,verified_amount=p_amount,verified_reference=nullif(btrim(p_reference),''),
    posted_plan=jsonb_build_object('allocations',plan->'allocations','receipts',posted) where id=p_id;
  insert into public.audit_logs(actor_id,table_name,record_id,action,after_values)
  values(auth.uid(),'payment_submissions',p_id::text,'APPROVE',jsonb_build_object('reason',nullif(btrim(p_note),''),'amount',p_amount,
    'received_at',p_received,'verified_reference',nullif(btrim(p_reference),''),'payments',posted));
end $$;

create function bazaar_private.broadcast_gcash_submission() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform realtime.send('{}'::jsonb,'finance','kkc-bazaar-admin',true);
  return null;
end $$;
create trigger bazaar_gcash_private_signal after insert or update on bazaar_private.payment_submissions
  for each row execute function bazaar_private.broadcast_gcash_submission();

create function public.claim_gcash_notification() returns jsonb
language plpgsql security definer set search_path='' as $$
declare job bazaar_private.payment_notifications%rowtype;
begin
  if not exists(select 1 from bazaar_private.payment_settings where email_enabled and recipient is not null) then return null; end if;
  update bazaar_private.payment_notifications set status='failed',last_error='Notification worker stopped before confirming acceptance'
  where status='pending' and claim is not null and next_attempt<=clock_timestamp();
  select * into job from bazaar_private.payment_notifications
    where status='pending' and attempts<4 and next_attempt<=clock_timestamp() order by next_attempt
    for update skip locked limit 1;
  if not found then return null; end if;
  update bazaar_private.payment_notifications set attempts=attempts+1,claim=gen_random_uuid(),
    next_attempt=clock_timestamp()+interval '5 minutes' where submission_id=job.submission_id returning * into job;
  return (select jsonb_build_object('id',s.id,'claim',job.claim,'name',c.name,'amount',s.amount,'outstanding',
    s.outstanding_at_submission,'created_at',s.created_at,'recipient',cfg.recipient,'dates',(
      select array_agg(distinct x.date order by x.date) from jsonb_to_recordset(s.original_plan) as x(date date)))
    from bazaar_private.payment_submissions s join public.customers c on c.id=s.customer_id
    cross join bazaar_private.payment_settings cfg where s.id=job.submission_id);
end $$;

create function public.finish_gcash_notification(p_id uuid,p_claim uuid,p_sent boolean) returns void
language sql security definer set search_path='' as $$
  update bazaar_private.payment_notifications set status=case when p_sent then 'sent' when attempts>=4 then 'failed' else 'pending' end,
    last_error=case when not p_sent then 'SMTP did not confirm acceptance' end,
    next_attempt=clock_timestamp()+make_interval(mins=>5*attempts),claim=null
  where submission_id=p_id and claim=p_claim and status='pending'
$$;

create function public.retry_gcash_notification(p_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform bazaar_private.require_member(true);
  if not exists(select 1 from bazaar_private.payment_settings where email_enabled and recipient is not null) then
    raise exception 'Configure payment notification email in Payment Settings.';
  end if;
  update bazaar_private.payment_notifications set status='pending',attempts=0,next_attempt=clock_timestamp(),last_error=null,claim=null
    where submission_id=p_id and (status='failed' or status='pending' and attempts>=4 and next_attempt<=clock_timestamp());
end $$;

create function public.orphaned_gcash_proofs() returns text[]
language sql stable security definer set search_path='' as $$
  select coalesce(array_agg(name),'{}') from (
    select o.name from storage.objects o where o.bucket_id='payment-proofs'
      and o.created_at<clock_timestamp()-interval '1 day'
      and not exists(select 1 from bazaar_private.payment_submissions s where s.proof_path=o.name)
    order by o.created_at limit 100
  ) expired
$$;

create function public.orphaned_gcash_qr_images() returns text[]
language sql stable security definer set search_path='' as $$
  select coalesce(array_agg(name),'{}') from (
    select o.name from storage.objects o where o.bucket_id='payment-qr'
      and o.created_at<clock_timestamp()-interval '1 day'
      and not exists(select 1 from bazaar_private.payment_settings s where s.qr_path=o.name)
    order by o.created_at limit 40
  ) expired
$$;

-- Default privileges for public RPCs are open unless explicitly revoked.
do $$
declare signature text;
begin
  foreach signature in array array[
    'get_gcash_payment_settings()','save_gcash_payment_settings(jsonb)','issue_gcash_payment_code(uuid)',
    'list_gcash_submissions(text,text,date,date,date,integer)','get_gcash_submission(uuid,numeric,timestamptz)','count_pending_gcash_payments()',
    'review_gcash_payment(uuid,text,boolean,numeric,timestamptz,text,text,jsonb)','retry_gcash_notification(uuid)'
  ] loop
    execute 'revoke all on function public.'||signature||' from public,anon,authenticated';
    execute 'grant execute on function public.'||signature||' to authenticated';
  end loop;
  foreach signature in array array['open_gcash_payment(uuid,text)','gcash_payment_status(uuid)','gcash_payment_enabled()'] loop
    execute 'revoke all on function public.'||signature||' from public,anon,authenticated';
    execute 'grant execute on function public.'||signature||' to anon,authenticated';
  end loop;
  foreach signature in array array['gcash_upload_gate(uuid,text,boolean)','submit_gcash_proof(uuid,uuid,numeric,text,text)',
    'claim_gcash_notification()','finish_gcash_notification(uuid,uuid,boolean)','orphaned_gcash_proofs()','orphaned_gcash_qr_images()'
  ] loop
    execute 'revoke all on function public.'||signature||' from public,anon,authenticated';
    execute 'grant execute on function public.'||signature||' to service_role';
  end loop;
end $$;
revoke all on function bazaar_private.gcash_reference(text),bazaar_private.claim_gcash_reference(text),
  bazaar_private.guard_gcash_reference(),bazaar_private.gcash_plan(uuid,numeric,timestamptz,jsonb),bazaar_private.valid_gcash_token(uuid),
  bazaar_private.broadcast_gcash_submission() from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
