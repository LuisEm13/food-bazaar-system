begin;

create table public.previous_bazaar_balances (
  id uuid primary key,
  customer_id uuid not null references public.customers(id),
  event_id uuid references public.bazaar_events(id),
  bazaar_date date not null,
  original_amount numeric(16,2),
  previously_paid numeric(16,2) not null default 0,
  opening_balance numeric(16,2) not null check (opening_balance>0),
  notes text not null default '' check (char_length(notes)<=500),
  purchased_items text not null default '' check (char_length(purchased_items)<=300),
  recorded_by uuid not null default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  correction_reason text check (char_length(correction_reason)<=500),
  voided_at timestamptz,
  check ((original_amount is null and previously_paid=0) or
    (previously_paid>=0 and opening_balance=original_amount-previously_paid))
);
create unique index previous_bazaar_balance_duplicate on public.previous_bazaar_balances(customer_id,bazaar_date)
where voided_at is null;
create index previous_bazaar_balance_date on public.previous_bazaar_balances(bazaar_date);

create table public.previous_bazaar_receipts (
  id uuid primary key,
  customer_id uuid not null references public.customers(id),
  collection_event_id uuid references public.bazaar_events(id) on delete set null,
  amount numeric(16,2) not null check (amount>0),
  method text not null check (method in ('Cash','GCash')),
  reference text not null default '' check (char_length(reference)<=160),
  paid_at timestamptz not null,
  recorded_by uuid not null default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now(),
  request_payload jsonb not null
);
create index previous_bazaar_receipt_date on public.previous_bazaar_receipts(paid_at);

create table public.previous_bazaar_allocations (
  receipt_id uuid references public.previous_bazaar_receipts(id),
  balance_id uuid references public.previous_bazaar_balances(id),
  amount numeric(16,2) not null check (amount>0),
  primary key (receipt_id,balance_id)
);
create index previous_bazaar_allocation_balance on public.previous_bazaar_allocations(balance_id);

do $$
declare relation text;
begin
  foreach relation in array array['previous_bazaar_balances','previous_bazaar_receipts','previous_bazaar_allocations'] loop
    execute format('alter table public.%I enable row level security',relation);
    execute format('revoke all on public.%I from public,anon,authenticated',relation);
    execute format('grant select on public.%I to authenticated',relation);
    execute format('create policy previous_bazaar_member_read on public.%I for select to authenticated using ((select bazaar_private.member()))',relation);
  end loop;
end $$;

create trigger previous_bazaar_balance_touch before update on public.previous_bazaar_balances
for each row execute function bazaar_private.touch();
create trigger previous_bazaar_balance_audit after insert or update on public.previous_bazaar_balances
for each row execute function bazaar_private.audit();
create trigger previous_bazaar_receipt_audit after insert on public.previous_bazaar_receipts
for each row execute function bazaar_private.audit();

create view public.bazaar_previous_receivables with (security_invoker=true) as
select b.*,coalesce(p.collected,0) as collected,b.opening_balance-coalesce(p.collected,0) as balance,
  case when b.voided_at is not null then 'voided'
    when b.opening_balance=coalesce(p.collected,0) then 'paid'
    when b.previously_paid+coalesce(p.collected,0)>0 then 'partial' else 'unpaid' end as status
from public.previous_bazaar_balances b
left join lateral (select sum(a.amount) as collected from public.previous_bazaar_allocations a where a.balance_id=b.id) p on true;

create view public.bazaar_previous_collections with (security_invoker=true) as
select r.id::text||':'||a.balance_id::text as id,r.id as receipt_id,a.balance_id,r.customer_id,b.event_id,b.bazaar_date,
  r.collection_event_id,a.amount,r.method,r.reference,r.paid_at,r.recorded_by
from public.previous_bazaar_receipts r join public.previous_bazaar_allocations a on a.receipt_id=r.id
join public.previous_bazaar_balances b on b.id=a.balance_id;
revoke all on public.bazaar_previous_receivables,public.bazaar_previous_collections from public,anon,authenticated;
grant select on public.bazaar_previous_receivables,public.bazaar_previous_collections to authenticated;

create function public.save_previous_bazaar_balance(
  p_id uuid,p_customer uuid,p_customer_name text,p_event uuid,p_date date,
  p_original numeric,p_previously_paid numeric,p_opening numeric,p_notes text,p_items text,p_reason text default null
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  existing public.previous_bazaar_balances%rowtype;
  customer uuid := p_customer;
  selected_name text := regexp_replace(btrim(coalesce(p_customer_name,'')),'[[:space:]]+',' ','g');
  target_date date;
  today date := (now() at time zone 'Asia/Manila')::date;
  collected numeric;
  paid numeric := coalesce(p_previously_paid,0);
begin
  perform bazaar_private.require_member(true);
  perform pg_advisory_xact_lock(431007);
  if p_id is null or p_date is null or p_opening is null or p_opening<=0 or p_opening>99999999999999.99
    or p_opening<>round(p_opening,2) or paid<0 or paid<>round(paid,2) or paid>99999999999999.99
    or (p_original is null and paid<>0)
    or (p_original is not null and (p_original<>round(p_original,2) or p_original>99999999999999.99 or p_original-paid<>p_opening)) then
    raise exception 'Enter a positive outstanding balance with valid amounts to the nearest centavo.';
  end if;
  if p_event is not null then
    select event_date into target_date from public.bazaar_events where id=p_event and status='completed' for share;
    if not found or target_date<>p_date or p_date>today then raise exception 'Choose a completed bazaar with the original date.'; end if;
  elsif p_date>=today then raise exception 'Enter an original date before today or select a completed bazaar.'; end if;

  select * into existing from public.previous_bazaar_balances where id=p_id for update;
  if existing.id is not null then
    if existing.voided_at is not null then raise exception 'This previous balance was voided.'; end if;
    if p_reason is null then
      if existing.recorded_by=auth.uid() and (existing.event_id,existing.bazaar_date,existing.original_amount,
          existing.previously_paid,existing.opening_balance,existing.notes,existing.purchased_items)
        is not distinct from (p_event,p_date,p_original,paid,p_opening,coalesce(p_notes,''),coalesce(p_items,''))
        and (existing.customer_id=p_customer or (p_customer is null and exists (
          select 1 from public.customers where id=existing.customer_id and lower(name)=lower(selected_name)
        ))) then return existing.id; end if;
      raise exception 'This balance request was already used.';
    end if;
    if btrim(p_reason)='' or char_length(p_reason)>500 then raise exception 'Enter a correction reason of up to 500 characters.'; end if;
    if existing.customer_id is distinct from customer then raise exception 'The customer cannot be changed. Void and add a new balance if eligible.'; end if;
    select coalesce(sum(amount),0) into collected from public.previous_bazaar_allocations where balance_id=p_id;
    if p_opening<collected then raise exception 'The opening balance cannot be less than collections already recorded.'; end if;
    if collected>0 and (existing.event_id,existing.bazaar_date) is distinct from (p_event,p_date) then
      raise exception 'The original bazaar cannot be changed after a payment.';
    end if;
  elsif p_reason is not null then raise exception 'Previous balance not found.';
  end if;

  if customer is null then
    if char_length(selected_name) not between 1 and 160 then raise exception 'Enter a customer name.'; end if;
    if exists (select 1 from public.customers where lower(regexp_replace(btrim(name),'[[:space:]]+',' ','g'))=lower(selected_name)) then
      raise exception 'That name already exists. Select the customer from the suggestions.';
    end if;
    insert into public.customers(name) values(selected_name) returning id into customer;
  else
    select name into selected_name from public.customers where id=customer;
    if not found then raise exception 'Choose an existing customer.'; end if;
  end if;

  if exists (
    select 1 from public.sales s join public.bazaar_events e on e.id=s.event_id
    where s.voided_at is null and s.balance>0 and (e.event_date=p_date or (s.created_at at time zone 'Asia/Manila')::date=p_date)
      and (s.customer_id=customer or (s.customer_id is null and lower(regexp_replace(btrim(s.customer_name),'[[:space:]]+',' ','g'))=
        lower(regexp_replace(btrim(selected_name),'[[:space:]]+',' ','g'))))
  ) then raise exception 'This customer already has an unpaid order on that date. Collect it from the existing order.'; end if;

  insert into public.previous_bazaar_balances(id,customer_id,event_id,bazaar_date,original_amount,previously_paid,opening_balance,notes,purchased_items,correction_reason)
  values (p_id,customer,p_event,p_date,p_original,paid,p_opening,coalesce(p_notes,''),coalesce(p_items,''),nullif(btrim(p_reason),''))
  on conflict (id) do update set event_id=excluded.event_id,bazaar_date=excluded.bazaar_date,original_amount=excluded.original_amount,
    previously_paid=excluded.previously_paid,opening_balance=excluded.opening_balance,notes=excluded.notes,
    purchased_items=excluded.purchased_items,correction_reason=excluded.correction_reason;
  return p_id;
exception when unique_violation then
  raise exception 'A previous balance for this customer and bazaar date already exists. Open that record to correct the amount.';
end $$;

create function public.void_previous_bazaar_balance(p_id uuid,p_reason text) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform bazaar_private.require_member(true);
  perform pg_advisory_xact_lock(431007);
  if coalesce(btrim(p_reason),'')='' or char_length(p_reason)>500 then raise exception 'Enter a void reason of up to 500 characters.'; end if;
  if exists (select 1 from public.previous_bazaar_allocations where balance_id=p_id) then
    raise exception 'This balance has recorded payments and cannot be voided.';
  end if;
  update public.previous_bazaar_balances set voided_at=clock_timestamp(),correction_reason=btrim(p_reason) where id=p_id and voided_at is null;
  if not found then raise exception 'This previous balance is unavailable.'; end if;
end $$;

create function public.record_previous_bazaar_payment(
  p_request uuid,p_balance uuid,p_amount numeric,p_method text,p_reference text,p_paid_at timestamptz,p_oldest boolean,p_expected jsonb
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  target public.previous_bazaar_balances%rowtype;
  existing public.previous_bazaar_receipts%rowtype;
  entry record;
  plan jsonb := '[]'::jsonb;
  remainder numeric := p_amount;
  applied numeric;
  stamp timestamptz := coalesce(p_paid_at,clock_timestamp());
  payment_reference text := btrim(coalesce(p_reference,''));
  payload jsonb := jsonb_build_object('balance',p_balance,'amount',p_amount,'method',p_method,'reference',payment_reference,
    'date',p_paid_at,'oldest',p_oldest,'allocation',p_expected);
begin
  perform bazaar_private.require_member(true);
  perform pg_advisory_xact_lock(431007);
  if p_request is null or p_amount is null or p_amount<=0 or p_amount>99999999999999.99 or p_amount<>round(p_amount,2)
    or p_method is null or p_method not in ('Cash','GCash') or char_length(payment_reference)>160 or p_oldest is null
    or jsonb_typeof(p_expected) is distinct from 'array' then raise exception 'Enter a valid payment and confirm its allocation.'; end if;
  select * into existing from public.previous_bazaar_receipts where id=p_request;
  if found then
    if existing.recorded_by=auth.uid() and existing.request_payload=payload then return existing.id; end if;
    raise exception 'This payment request was already used.';
  end if;
  if stamp>clock_timestamp() then raise exception 'The payment date cannot be in the future.'; end if;
  select * into target from public.previous_bazaar_balances where id=p_balance and voided_at is null;
  if not found then raise exception 'This previous balance is unavailable.'; end if;

  for entry in select id,bazaar_date,balance from public.bazaar_previous_receivables
    where customer_id=target.customer_id and voided_at is null and balance>0 and (p_oldest or id=target.id)
      and bazaar_date<=(stamp at time zone 'Asia/Manila')::date
    order by bazaar_date,date_trunc('milliseconds',created_at),id
  loop
    exit when remainder=0;
    applied := least(entry.balance,remainder);
    plan := plan||jsonb_build_array(jsonb_build_object('id',entry.id,'amount',applied));
    remainder := remainder-applied;
  end loop;
  if remainder>0 then raise exception 'The payment exceeds the outstanding balance for the chosen payment date.'; end if;
  if plan<>p_expected then raise exception 'The balances changed. Refresh and confirm the new allocation.'; end if;
  insert into public.previous_bazaar_receipts(id,customer_id,collection_event_id,amount,method,reference,paid_at,request_payload)
  values(p_request,target.customer_id,bazaar_private.collection_event(stamp),p_amount,p_method,payment_reference,stamp,payload);
  insert into public.previous_bazaar_allocations(receipt_id,balance_id,amount)
  select p_request,allocation.id,allocation.amount from jsonb_to_recordset(plan) as allocation(id uuid,amount numeric);
  return p_request;
end $$;

revoke all on function public.save_previous_bazaar_balance(uuid,uuid,text,uuid,date,numeric,numeric,numeric,text,text,text),
  public.void_previous_bazaar_balance(uuid,text),public.record_previous_bazaar_payment(uuid,uuid,numeric,text,text,timestamptz,boolean,jsonb)
from public,anon,authenticated;
grant execute on function public.save_previous_bazaar_balance(uuid,uuid,text,uuid,date,numeric,numeric,numeric,text,text,text),
  public.void_previous_bazaar_balance(uuid,text),public.record_previous_bazaar_payment(uuid,uuid,numeric,text,text,timestamptz,boolean,jsonb)
to authenticated;

create or replace function public.bazaar_available_funds(p_from date default null,p_to date default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  snapshot public.bazaar_opening_funds%rowtype;
  through date := coalesce(p_to,(now() at time zone 'Asia/Manila')::date);
  output jsonb;
  obligations jsonb;
begin
  perform bazaar_private.require_member(true);
  if p_from>through then raise exception 'The end date must follow the start date.'; end if;
  select * into snapshot from public.bazaar_opening_funds where event_id is null;

  with movements as (
    select capital.record_date as date,capital.method,
      case when capital.opening_return_ledger_id is not null then 'opening returns'
        when capital.kind='return' then 'outflows' else 'capital' end as kind,
      case when capital.opening_return_ledger_id is not null then capital.amount
        when capital.kind='return' then -capital.amount else capital.amount end as value
    from public.capital_contributions capital
    where capital.voided_at is null and capital.opening_funds_id is null
      and (capital.kind in ('initial','additional','return') or (snapshot.id is null and capital.source_previous_id is not null))
      and (snapshot.id is null or capital.record_date>snapshot.effective_date) and capital.record_date<=through
    union all
    select opening.effective_date,funds.method,'opening allocations',-funds.amount
    from public.bazaar_opening_funds opening
    cross join lateral (values ('Cash'::text,opening.cash),('GCash'::text,opening.gcash)) funds(method,amount)
    where opening.event_id is not null and funds.amount>0
      and (snapshot.id is null or opening.effective_date>snapshot.effective_date) and opening.effective_date<=through
    union all
    select movement_date,payment_method,'capital',amount from public.bazaar_available_funds_ledger
    where kind='deposit' and payment_method is not null
      and (snapshot.id is null or movement_date>snapshot.effective_date) and movement_date<=through
    union all
    select (paid_at at time zone 'Asia/Manila')::date,method,'collected',amount
    from public.payments
    where (snapshot.id is null or paid_at>=((snapshot.effective_date+1)::timestamp at time zone 'Asia/Manila'))
      and paid_at<((through+1)::timestamp at time zone 'Asia/Manila')
    union all
    select (paid_at at time zone 'Asia/Manila')::date,method,'historical collections',amount
    from public.previous_bazaar_receipts
    where (snapshot.id is null or paid_at>=((snapshot.effective_date+1)::timestamp at time zone 'Asia/Manila'))
      and paid_at<((through+1)::timestamp at time zone 'Asia/Manila')
    union all
    select record_date,method,'expenses',-amount from public.expenses
    where voided_at is null and funding_source is distinct from 'personal'
      and (snapshot.id is null or record_date>snapshot.effective_date) and record_date<=through
    union all
    select payment_date,method,'reimbursements',-amount from public.bazaar_reimbursement_payments
    where (snapshot.id is null or payment_date>snapshot.effective_date) and payment_date<=through
    union all
    select adjustment.record_date,entry.method,case when adjustment.kind='transfer' then 'transfers' else 'adjustments' end,entry.delta
    from public.bazaar_funds_adjustments adjustment cross join lateral
      (values ('Cash',adjustment.cash_delta),('GCash',adjustment.gcash_delta)) entry(method,delta)
    where adjustment.record_date<=through and (snapshot.id is null or adjustment.record_date>=snapshot.effective_date)
  ), flow as (
    select kind,coalesce(sum(value) filter (where method='Cash'),0) as cash,
      coalesce(sum(value) filter (where method='GCash'),0) as gcash
    from movements where p_from is null or date>=p_from group by kind
  ), totals as (
    select coalesce(sum(value) filter (where method='Cash'),0) as current_cash,
      coalesce(sum(value) filter (where method='GCash'),0) as current_gcash,
      coalesce(sum(value) filter (where date<p_from and method='Cash'),0) as prior_cash,
      coalesce(sum(value) filter (where date<p_from and method='GCash'),0) as prior_gcash
    from movements
  ), base as (
    select case when snapshot.effective_date<=through then snapshot.cash else 0 end as seed_cash,
      case when snapshot.effective_date<=through then snapshot.gcash else 0 end as seed_gcash
  )
  select jsonb_build_object(
    'configured',snapshot.id is not null,'effective_date',snapshot.effective_date,'notes',snapshot.notes,'event_id',snapshot.event_id,
    'before_cutoff',coalesce(through<snapshot.effective_date,false),
    'opening_cash',seed_cash,'opening_gcash',seed_gcash,'opening_total',seed_cash+seed_gcash,
    'cash',seed_cash+current_cash,'gcash',seed_gcash+current_gcash,'available',seed_cash+seed_gcash+current_cash+current_gcash,
    'starting_cash',seed_cash+prior_cash,'starting_gcash',seed_gcash+prior_gcash,
    'movements',coalesce((select jsonb_object_agg(kind,jsonb_build_object('cash',flow.cash,'gcash',flow.gcash,'total',flow.cash+flow.gcash)) from flow),'{}'::jsonb)
  ) into output from totals cross join base;
  obligations := bazaar_private.reimbursement_totals(null,through);
  return output || jsonb_build_object('personal_advances',obligations->'advanced',
    'reimbursed',obligations->'reimbursed','outstanding_reimbursements',obligations->'outstanding',
    'funds_after_obligations',(output->>'available')::numeric-(obligations->>'outstanding')::numeric);
end $$;

create or replace function public.get_customer_balance(p_selection text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  problem text := bazaar_private.balance_request_error('balance');
  customer uuid;
  customer_name text;
  details jsonb;
begin
  if problem is not null then return jsonb_build_object('error',problem); end if;
  if p_selection ~ '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$' then
    select c.id,c.name into customer,customer_name
    from bazaar_private.balance_selections t join public.customers c on c.id=t.customer_id
    where t.token=p_selection::uuid and t.expires_at>statement_timestamp();
  end if;
  if customer is null then
    perform set_config('response.status','404',true);
    return jsonb_build_object('error','This selection has expired or is unavailable. Search for your name again.');
  end if;

  -- The order and payment RPCs maintain amount_paid and the generated balance.
  -- Keep item and payment rows separate from those totals so they never multiply them.
  with orders as (
    select s.id,s.event_id,e.event_date,s.total,s.amount_paid,s.balance,s.created_at
    from public.sales s join public.bazaar_events e on e.id=s.event_id
    where s.customer_id=customer and s.voided_at is null
  ), event_totals as (
    select event_id,event_date,sum(total) as total,sum(amount_paid) as paid,sum(balance) as balance
    from orders group by event_id,event_date
  ), event_items as (
    select o.event_id,jsonb_agg(jsonb_build_object(
      'product_name',i.product_name,'quantity',i.quantity,'unit_price',i.unit_price,'subtotal',i.subtotal
    ) order by o.created_at,o.id,i.created_at,i.id) as items
    from orders o join public.sale_items i on i.sale_id=o.id group by o.event_id
  ), historical as (
    select * from public.bazaar_previous_receivables where customer_id=customer and voided_at is null
  ), collections as (
    select p.id::text,p.paid_at,o.event_date,p.amount,p.method,false as historical
    from orders o join public.payments p on p.sale_id=o.id
    union all
    select p.id,p.paid_at,p.bazaar_date,p.amount,p.method,true
    from public.bazaar_previous_collections p join historical h on h.id=p.balance_id
  ), payment_history as (
    select coalesce(jsonb_agg(jsonb_build_object(
      'paid_at',p.paid_at,'event_date',p.event_date,'amount',p.amount,'method',p.method
    ) || case when p.historical then '{"historical":true}'::jsonb else '{}'::jsonb end
    order by p.paid_at desc,p.id),'[]'::jsonb) as payments
    from collections p
  ), totals as (
    select coalesce(sum(total),0) as total,coalesce(sum(paid),0) as paid,coalesce(sum(balance),0) as balance
    from event_totals
  ), historical_totals as (
    select coalesce(sum(balance),0) as balance,coalesce(sum(previously_paid+collected),0) as paid
    from historical
  )
  select jsonb_build_object(
    'name',customer_name,'total',t.total,'paid',t.paid,'balance',t.balance+h.balance,
    'status',case when t.balance+h.balance=0 then 'paid' when t.paid+h.paid=0 then 'unpaid' else 'partial' end,
    'events',coalesce((
      select jsonb_agg(jsonb_build_object(
        'event_date',e.event_date,'total',e.total,'paid',e.paid,'balance',e.balance,
        'status',case when e.balance=0 then 'paid' when e.paid=0 then 'unpaid' else 'partial' end,
        'items',coalesce(i.items,'[]'::jsonb)
      ) order by e.event_date desc,e.event_id)
      from event_totals e left join event_items i on i.event_id=e.event_id
    ),'[]'::jsonb),
    'previous_balances',coalesce((
      select jsonb_agg(jsonb_build_object('event_date',b.bazaar_date,'original_amount',b.original_amount,
        'opening_balance',b.opening_balance,'previously_paid',b.previously_paid,'collected',b.collected,
        'balance',b.balance,'status',b.status,'items',b.purchased_items)
        order by b.bazaar_date desc,b.created_at,b.id)
      from historical b
    ),'[]'::jsonb),
    'payments',p.payments
  ) into details from totals t cross join historical_totals h cross join payment_history p;
  return details;
end $$;

notify pgrst,'reload schema';
commit;
