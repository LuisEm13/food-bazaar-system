begin;

-- A receipt groups existing collections. Only the individual ledger rows move money.
create table public.bazaar_customer_payment_receipts (
  id uuid primary key,
  customer_id uuid not null references public.customers(id),
  customer_name text not null,
  scoped_event_id uuid references public.bazaar_events(id) on delete set null,
  amount numeric(16,2) not null check (amount>0),
  method text not null check (method in ('Cash','GCash')),
  reference text not null check (char_length(reference)<=160),
  paid_at timestamptz not null,
  requested_at timestamptz,
  recorded_by uuid not null,
  recorded_by_name text not null,
  created_at timestamptz not null default clock_timestamp(),
  remaining numeric not null check (remaining>=0),
  reviewed_plan jsonb not null,
  allocations jsonb not null,
  reversed_at timestamptz,
  reversed_by uuid,
  reversal_reason text
);
alter table public.bazaar_customer_payment_receipts enable row level security;
revoke all on public.bazaar_customer_payment_receipts from public,anon,authenticated;
grant select on public.bazaar_customer_payment_receipts to authenticated;
create policy bazaar_customer_payment_receipt_read on public.bazaar_customer_payment_receipts
  for select to authenticated using ((select bazaar_private.member()));
create trigger bazaar_customer_receipt_audit after insert or update on public.bazaar_customer_payment_receipts
  for each row execute function bazaar_private.audit();
create index bazaar_customer_receipt_customer on public.bazaar_customer_payment_receipts(customer_id);
create index bazaar_customer_receipt_paid_at on public.bazaar_customer_payment_receipts(paid_at);

alter table public.payments add column customer_payment_id uuid references public.bazaar_customer_payment_receipts(id);
grant select(customer_payment_id) on public.payments to authenticated;
alter table public.previous_bazaar_receipts add column customer_payment_id uuid references public.bazaar_customer_payment_receipts(id);
create index bazaar_consolidated_order_payment on public.payments(customer_payment_id) where customer_payment_id is not null;
create index bazaar_consolidated_previous_payment on public.previous_bazaar_receipts(customer_payment_id) where customer_payment_id is not null;

-- The historical ledger accepts a compensating entry tied to a consolidated receipt.
alter table public.previous_bazaar_receipts drop constraint previous_bazaar_receipts_amount_check,
  add constraint previous_bazaar_receipts_amount_check check (amount>0 or (amount<0 and customer_payment_id is not null));
alter table public.previous_bazaar_allocations drop constraint previous_bazaar_allocations_amount_check,
  add constraint previous_bazaar_allocations_amount_check check (amount<>0);

create or replace view public.bazaar_previous_collections with (security_invoker=true) as
select r.id::text||':'||a.balance_id::text as id,r.id as receipt_id,a.balance_id,r.customer_id,b.event_id,b.bazaar_date,
  r.collection_event_id,a.amount,r.method,r.reference,r.paid_at,r.recorded_by,r.customer_payment_id
from public.previous_bazaar_receipts r join public.previous_bazaar_allocations a on a.receipt_id=r.id
join public.previous_bazaar_balances b on b.id=a.balance_id;

create function public.record_customer_debt_payment(
  p_request uuid,p_customer uuid,p_event uuid,p_amount numeric,p_method text,p_reference text,p_paid_at timestamptz,p_expected jsonb
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  receipt public.bazaar_customer_payment_receipts%rowtype;
  customer_name text;
  reference text := btrim(coalesce(p_reference,''));
  stamp timestamptz := coalesce(p_paid_at,clock_timestamp());
  history_allowed boolean := bazaar_private.admin();
  eligible jsonb;
  plan jsonb;
  snapshot jsonb;
  entry record;
  credited uuid;
  historical uuid := gen_random_uuid();
  historical_amount numeric;
begin
  perform bazaar_private.require_member();
  if p_request is null or p_customer is null or p_amount is null or p_amount not between 0.01 and 99999999999999.99
    or p_amount<>round(p_amount,2) or p_method is null or p_method not in ('Cash','GCash') or char_length(reference)>160
    or jsonb_typeof(p_expected) is distinct from 'array' then
    raise exception 'Enter a valid payment and confirm its allocation.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request::text,431018));
  select r.* into receipt from public.bazaar_customer_payment_receipts r where r.id=p_request;
  if found then
    if (receipt.recorded_by,receipt.customer_id,receipt.scoped_event_id,receipt.amount,receipt.method,receipt.reference,receipt.requested_at,receipt.reviewed_plan)
      is not distinct from (auth.uid(),p_customer,p_event,p_amount,p_method,reference,p_paid_at,p_expected) then
      return to_jsonb(receipt);
    end if;
    raise exception 'This payment request was already used.';
  end if;
  if stamp>clock_timestamp() or not isfinite(stamp) then raise exception 'Enter a valid payment date and time.'; end if;
  select c.name into customer_name from public.customers c where c.id=p_customer;
  if not found then raise exception 'Customer was not found.'; end if;
  if p_event is not null and not exists (select 1 from public.bazaar_events where id=p_event) then
    raise exception 'Choose an available bazaar.';
  end if;

  perform pg_advisory_xact_lock_shared(431002);
  perform pg_advisory_xact_lock(431007);
  -- Ordinary payments may already hold the order lock while waiting on the ledger.
  begin
    perform 1 from public.sales s where s.customer_id=p_customer and s.voided_at is null
      and (p_event is null or s.event_id=p_event) order by s.id for update nowait;
  exception when lock_not_available then
    raise exception 'Another payment is being recorded. Refresh the balances and try again.';
  end;
  if p_event is not null or not history_allowed then
    select coalesce(jsonb_agg(jsonb_build_object('kind',d.kind,'id',d.id)),'[]'::jsonb) into eligible
    from (
      select 'order' kind,s.id from public.sales s where s.customer_id=p_customer and s.balance>0
        and s.voided_at is null and (p_event is null or s.event_id=p_event)
      union all
      select 'previous',b.id from public.previous_bazaar_balances b where history_allowed
        and b.customer_id=p_customer and b.voided_at is null and (p_event is null or b.event_id=p_event)
    ) d;
  end if;
  plan := bazaar_private.gcash_plan(p_customer,p_amount,stamp,eligible);
  if plan->'allocations' is distinct from p_expected or (plan->>'applied')::numeric<>p_amount then
    raise exception 'The balances changed. Refresh and confirm the new allocation.';
  end if;
  select greatest(stamp,max(s.created_at)) into stamp
    from jsonb_to_recordset(p_expected) as d(kind text,id uuid) join public.sales s on d.kind='order' and s.id=d.id;
  select jsonb_agg(e.allocation || jsonb_build_object('order_no',s.order_no,'event_id',coalesce(s.event_id,b.event_id))
      order by e.position) into snapshot
    from jsonb_array_elements(p_expected) with ordinality e(allocation,position)
    left join public.sales s on e.allocation->>'kind'='order' and s.id=(e.allocation->>'id')::uuid
    left join public.previous_bazaar_balances b on e.allocation->>'kind'='previous' and b.id=(e.allocation->>'id')::uuid;

  if p_method='GCash' then perform bazaar_private.claim_gcash_reference(reference); end if;
  insert into public.bazaar_customer_payment_receipts
    (id,customer_id,customer_name,scoped_event_id,amount,method,reference,paid_at,requested_at,recorded_by,recorded_by_name,remaining,reviewed_plan,allocations)
  values(p_request,p_customer,customer_name,p_event,p_amount,p_method,reference,stamp,p_paid_at,auth.uid(),
    (select display_name from public.profiles where id=auth.uid()),(plan->>'outstanding')::numeric-p_amount,p_expected,snapshot)
  returning * into receipt;

  for entry in select * from jsonb_to_recordset(p_expected) as x(kind text,id uuid,amount numeric) where x.kind='order' loop
    credited := public.record_bazaar_payment(entry.id,gen_random_uuid(),entry.amount,p_method,'',stamp,false);
    update public.payments set customer_payment_id=p_request where id=credited;
  end loop;
  select sum(x.amount) into historical_amount from jsonb_to_recordset(p_expected) as x(kind text,amount numeric) where x.kind='previous';
  if historical_amount>0 then
    insert into public.previous_bazaar_receipts(id,customer_id,collection_event_id,amount,method,paid_at,request_payload,customer_payment_id)
    values(historical,p_customer,bazaar_private.collection_event(stamp),historical_amount,p_method,stamp,
      jsonb_build_object('customer_receipt',p_request),p_request);
    insert into public.previous_bazaar_allocations(receipt_id,balance_id,amount)
    select historical,x.id,x.amount from jsonb_to_recordset(p_expected) as x(kind text,id uuid,amount numeric) where x.kind='previous';
  end if;
  return to_jsonb(receipt);
end $$;

create function public.reverse_customer_debt_payment(p_receipt uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  receipt public.bazaar_customer_payment_receipts%rowtype;
  stamp timestamptz;
  collection_event uuid;
  reason text := btrim(coalesce(p_reason,''));
  original public.previous_bazaar_receipts%rowtype;
  entry record;
  historical uuid := gen_random_uuid();
begin
  perform bazaar_private.require_member(true);
  if char_length(reason) not between 1 and 160 then raise exception 'Enter a reason for reversing the payment.'; end if;
  perform pg_advisory_xact_lock_shared(431002);
  perform pg_advisory_xact_lock(431007);
  select * into receipt from public.bazaar_customer_payment_receipts where id=p_receipt for update;
  if not found then raise exception 'Payment receipt was not found.'; end if;
  if receipt.reversed_at is not null then return to_jsonb(receipt); end if;
  begin
    perform 1 from public.sales s where exists (
      select 1 from public.payments p where p.sale_id=s.id and p.customer_payment_id=p_receipt
    ) order by s.id for update nowait;
  exception when lock_not_available then
    raise exception 'Another payment is being recorded. Refresh the balances and try again.';
  end;
  stamp := clock_timestamp();
  collection_event := bazaar_private.collection_event(stamp);
  select * into original from public.previous_bazaar_receipts where customer_payment_id=p_receipt and amount>0;
  if (select coalesce(sum(p.amount),0) from public.payments p where p.customer_payment_id=p_receipt)+coalesce(original.amount,0)
    <> receipt.amount then raise exception 'The original allocations have changed. This receipt cannot be reversed as a group.'; end if;
  for entry in
    select p.sale_id,p.amount,s.customer_id,s.event_id,s.amount_paid,s.voided_at
    from public.payments p join public.sales s on s.id=p.sale_id where p.customer_payment_id=p_receipt and p.amount>0
  loop
    if entry.voided_at is not null or entry.customer_id is distinct from receipt.customer_id or entry.amount_paid<entry.amount or exists (
      select 1 from public.payments p where p.sale_id=entry.sale_id and p.amount<0
        and p.customer_payment_id is null and p.created_at>=receipt.created_at
    ) or (select coalesce(sum(p.amount),0) from public.payments p where p.sale_id=entry.sale_id and p.method=receipt.method)<entry.amount then
      raise exception 'An order was reassigned, refunded, or voided. This receipt cannot be reversed as a group.';
    end if;
    insert into public.payments(sale_id,event_id,collection_event_id,amount,method,reference,paid_at,recorded_by,customer_payment_id)
    values(entry.sale_id,entry.event_id,collection_event,-entry.amount,receipt.method,reason,stamp,auth.uid(),p_receipt);
    update public.sales set amount_paid=amount_paid-entry.amount where id=entry.sale_id;
  end loop;
  if original.id is not null then
    insert into public.previous_bazaar_receipts(id,customer_id,collection_event_id,amount,method,reference,paid_at,request_payload,customer_payment_id)
    values(historical,receipt.customer_id,collection_event,-original.amount,receipt.method,reason,stamp,
      jsonb_build_object('reverses',original.id),p_receipt);
    insert into public.previous_bazaar_allocations(receipt_id,balance_id,amount)
    select historical,a.balance_id,-a.amount from public.previous_bazaar_allocations a where a.receipt_id=original.id;
  end if;
  update public.bazaar_customer_payment_receipts set reversed_at=stamp,reversed_by=auth.uid(),reversal_reason=reason
    where id=p_receipt returning * into receipt;
  return to_jsonb(receipt);
end $$;

revoke all on function public.record_customer_debt_payment(uuid,uuid,uuid,numeric,text,text,timestamptz,jsonb),
  public.reverse_customer_debt_payment(uuid,text) from public,anon,authenticated;
grant execute on function public.record_customer_debt_payment(uuid,uuid,uuid,numeric,text,text,timestamptz,jsonb),
  public.reverse_customer_debt_payment(uuid,text) to authenticated;

-- A debt reversal restores the receivable. Only merchandise refunds reduce product revenue.
create or replace function public.bazaar_product_performance(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare event public.bazaar_events%rowtype; report jsonb;
begin
  perform bazaar_private.require_member(true);
  select * into event from public.bazaar_events where id=p_event;
  if not found then raise exception 'Choose a bazaar to view product performance.'; end if;

  with orders as (
    select id,total from public.sales where event_id=p_event and voided_at is null
  ), refunds as (
    select p.sale_id,-sum(p.amount) as refund from public.payments p
    join orders o on o.id=p.sale_id where p.amount<0 and p.customer_payment_id is null group by p.sale_id
  ), lines as (
    select i.product_id,i.sale_id,i.quantity,i.subtotal,i.unit_price,i.pricing_snapshot,coalesce(i.allocated_cost,i.quantity*i.unit_cost) as cost,
      coalesce(r.refund,0) as refund,
      sum(i.subtotal) over (partition by i.sale_id) as order_subtotal,
      sum(i.subtotal) over (partition by i.sale_id order by i.id rows unbounded preceding) as running_subtotal
    from public.sale_items i join orders o on o.id=i.sale_id left join refunds r on r.sale_id=o.id
  ), sold as (
    -- Refunds are recorded against the order. Split them by recorded line revenue,
    -- with cumulative rounding so every cent is assigned exactly once.
    select product_id,sum(quantity) as units_sold,
      sum(subtotal - coalesce(round(refund*running_subtotal/nullif(order_subtotal,0),2)
        - round(refund*(running_subtotal-subtotal)/nullif(order_subtotal,0),2),0)) as sales_revenue,
      case when bool_and(cost is not null) then sum(cost) end as cogs
    from lines group by product_id
  ), priced_units as (
    select product_id,1 as quantity,unit_price as price,
      coalesce((pricing_snapshot->>'regular_units')::integer,lines.quantity) as count
    from lines
    union all
    select l.product_id,b.quantity,b.price,b.count
    from lines l cross join lateral jsonb_to_recordset(l.pricing_snapshot->'bundles') b(quantity integer,price numeric,count integer)
  ), priced_groups as (
    select product_id,quantity,price,sum(count) as count from priced_units where count>0 group by product_id,quantity,price
  ), price_history as (
    select product_id,coalesce(sum(count) filter(where quantity=1),0) as regular_units_sold,
      coalesce(sum(quantity*count) filter(where quantity>1),0) as bundle_units_sold,
      jsonb_agg(jsonb_build_object('quantity',quantity,'price',price,'count',count) order by quantity,price) as price_breakdown
    from priced_groups group by product_id
  ), inventory as (
    select m.product_id,
      sum(case when m.kind in ('opening','addition','transfer_in') then m.quantity
        when m.kind='purchase_void' then -m.quantity else 0 end) as prepared,
      coalesce(sum(b.purchase_cost+b.production_cost) filter (where b.reversal_movement_id is null),0) as batch_cost,
      count(b.id) as batches,
      coalesce(sum(m.quantity) filter (where m.kind='waste'),0) as waste_units,
      coalesce(sum(m.quantity) filter (where m.kind='donation'),0) as donated_units,
      coalesce(sum(m.quantity) filter (where m.kind='deduction'),0) as deducted_units,
      case when count(*) filter (where m.kind='waste' and m.allocated_cost is null)=0
        then coalesce(sum(m.allocated_cost) filter (where m.kind='waste'),0) end as waste_cost,
      case when count(*) filter (where m.kind='donation' and m.allocated_cost is null)=0
        then coalesce(sum(m.allocated_cost) filter (where m.kind='donation'),0) end as donated_cost,
      case when count(*) filter (where m.kind='deduction' and m.allocated_cost is null)=0
        then coalesce(sum(m.allocated_cost) filter (where m.kind='deduction'),0) end as deducted_cost,
      case when count(*) filter (where m.kind in ('transfer_in','carryover') and m.allocated_cost is null)=0
        then coalesce(sum(m.allocated_cost) filter (where m.kind in ('transfer_in','carryover')),0) end as carried_in_value,
      case when count(*) filter (where m.kind='transfer_out' and m.allocated_cost is null)=0
        then coalesce(sum(m.allocated_cost) filter (where m.kind='transfer_out'),0) end as carried_out_value
    from public.inventory_movements m left join public.inventory_purchase_batches b on b.movement_id=m.id
    where m.event_id=p_event group by m.product_id
  ), expense as (
    select purchase_product_id as product_id,
      coalesce(sum(amount) filter (where accounting_type='operating'),0) as direct_expenses,
      coalesce(sum(amount) filter (where accounting_type='stock_cost_adjustment'),0) as purchase_corrections
    from public.expenses where event_id=p_event and voided_at is null and purchase_product_id is not null
    group by purchase_product_id
  ), products as (
    select p.id::text as id,p.product_name,p.image_path,
      case when event.inventory_isolated then coalesce(i.prepared,0) end as prepared,
      case when event.inventory_isolated then case when event.status='completed' then p.closing_stock else p.stock end end as remaining,
      case when event.inventory_isolated then case when event.status='completed' then p.closing_stock_value else p.stock_value end end as remaining_value,
      case when event.inventory_isolated or i.batches>0
        then coalesce(i.batch_cost,0)+coalesce(e.purchase_corrections,0) end as purchase_cost,
      coalesce(s.units_sold,0) as units_sold,coalesce(h.regular_units_sold,0) as regular_units_sold,
      coalesce(h.bundle_units_sold,0) as bundle_units_sold,coalesce(h.price_breakdown,'[]'::jsonb) as price_breakdown,coalesce(s.sales_revenue,0) as sales_revenue,
      case when s.product_id is null then 0 else s.cogs end as cogs,
      coalesce(i.waste_units,0) as waste_units, coalesce(i.donated_units,0) as donated_units, coalesce(i.deducted_units,0) as deducted_units,
      case when i.product_id is null then 0 else i.waste_cost end as waste_cost,
      case when i.product_id is null then 0 else i.donated_cost end as donated_cost,
      case when i.product_id is null then 0 else i.deducted_cost end as deducted_cost,
      case when i.product_id is null then 0 else i.carried_in_value end as carried_in_value,
      case when i.product_id is null then 0 else i.carried_out_value end as carried_out_value,
      coalesce(e.direct_expenses,0) as direct_expenses,coalesce(e.purchase_corrections,0) as purchase_corrections
    from public.products p left join sold s on s.product_id=p.id
    left join price_history h on h.product_id=p.id left join inventory i on i.product_id=p.id left join expense e on e.product_id=p.id
    where p.event_id=p_event or s.product_id is not null or i.product_id is not null or e.product_id is not null
  ), profitability as (
    select *,sales_revenue-cogs as gross_profit,
      round(100*(sales_revenue-cogs)/nullif(sales_revenue,0),2) as margin,
      sales_revenue-cogs-waste_cost-donated_cost-deducted_cost-direct_expenses-purchase_corrections as profit_after_direct
    from products
  )
  select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(p) order by p.product_name,p.id) from profitability p),'[]'::jsonb),
    'shared_inventory',not event.inventory_isolated,
    'incomplete_orders',(select count(*) from orders o where (select sum(l.subtotal) from lines l where l.sale_id=o.id) is distinct from o.total),
    'unattributed_operating_expenses',exists(select 1 from public.expenses where event_id=p_event and voided_at is null
      and accounting_type='operating' and purchase_product_id is null)) into report;
  return report;
end $$;

commit;
