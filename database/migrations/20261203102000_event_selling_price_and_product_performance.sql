begin;

-- Keep the regular price on the product for templates, copied lineups and transfers.
alter table public.products add column adjusted_price numeric(14,2)
  check (adjusted_price is null or (adjusted_price >= 0 and event_id is not null));
grant select(adjusted_price) on public.products to authenticated;

create function public.adjust_bazaar_selling_price(
  p_event uuid, p_product text, p_expected_price numeric, p_new_price numeric, p_confirm_below_cost boolean
) returns void language plpgsql security definer set search_path='' as $$
declare item public.products%rowtype;
begin
  perform bazaar_private.require_member(true);
  if p_new_price is null or p_new_price not between 0 and 999999999999.99
    or p_new_price <> round(p_new_price,2) then
    raise exception 'Enter a valid selling price with up to two decimal places.';
  end if;
  perform pg_advisory_xact_lock_shared(431002);
  perform 1 from public.bazaar_events where id=p_event and status='active' and inventory_isolated for share;
  if not found then raise exception 'Only products from the active bazaar can have an adjusted price.'; end if;
  select * into item from public.products where id::text=p_product and event_id=p_event for update;
  if not found then raise exception 'This product does not belong to the active bazaar.'; end if;
  if p_new_price=coalesce(item.adjusted_price,item.price) then return; end if;
  if p_expected_price is distinct from coalesce(item.adjusted_price,item.price) then
    raise exception 'Another user changed this price. Close and reopen the adjustment before updating it.';
  end if;
  if p_confirm_below_cost is not true and (
    case when item.stock>0 and item.stock_value is not null then p_new_price*item.stock<item.stock_value
      else p_new_price<item.cost_per_serving end
  ) then raise exception 'Confirm the below-cost selling price before updating it.'; end if;
  -- The existing product audit and Realtime triggers record and publish this update.
  update public.products set adjusted_price=nullif(p_new_price,price) where id=item.id;
end $$;

revoke all on function public.adjust_bazaar_selling_price(uuid,text,numeric,numeric,boolean) from public,anon,authenticated;
grant execute on function public.adjust_bazaar_selling_price(uuid,text,numeric,numeric,boolean) to authenticated;

create function public.bazaar_product_performance(p_event uuid) returns jsonb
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
    join orders o on o.id=p.sale_id where p.amount<0 group by p.sale_id
  ), lines as (
    select i.product_id,i.sale_id,i.quantity,i.subtotal,coalesce(i.allocated_cost,i.quantity*i.unit_cost) as cost,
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
      coalesce(s.units_sold,0) as units_sold,coalesce(s.sales_revenue,0) as sales_revenue,
      case when s.product_id is null then 0 else s.cogs end as cogs,
      coalesce(i.waste_units,0) as waste_units, coalesce(i.donated_units,0) as donated_units, coalesce(i.deducted_units,0) as deducted_units,
      case when i.product_id is null then 0 else i.waste_cost end as waste_cost,
      case when i.product_id is null then 0 else i.donated_cost end as donated_cost,
      case when i.product_id is null then 0 else i.deducted_cost end as deducted_cost,
      case when i.product_id is null then 0 else i.carried_in_value end as carried_in_value,
      case when i.product_id is null then 0 else i.carried_out_value end as carried_out_value,
      coalesce(e.direct_expenses,0) as direct_expenses,coalesce(e.purchase_corrections,0) as purchase_corrections
    from public.products p left join sold s on s.product_id=p.id
    left join inventory i on i.product_id=p.id left join expense e on e.product_id=p.id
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

revoke all on function public.bazaar_product_performance(uuid) from public,anon,authenticated;
grant execute on function public.bazaar_product_performance(uuid) to authenticated;

-- Compare quoted prices under the existing inventory locks before checking payment.
CREATE OR REPLACE FUNCTION public.create_bazaar_order(p_request uuid, p_items jsonb, p_event uuid, p_customer uuid, p_customer_name text, p_contact text, p_notes text, p_method text, p_payment numeric, p_tendered numeric, p_reference text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := auth.uid(); order_id uuid; customer_name text; active_customer uuid := p_customer;
  stamp timestamptz := clock_timestamp(); item record; product public.products%rowtype;
  total numeric := 0; line_cost numeric; qty integer; target public.products.id%type;
begin
  perform bazaar_private.require_member();
  if p_request is null then raise exception 'An order request ID is required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text || p_request::text,0));
  select id into order_id from public.sales where recorded_by=actor and request_id=p_request;
  if found then return order_id; end if;
  perform pg_advisory_xact_lock_shared(431002);
  perform 1 from public.bazaar_events where id=p_event and status='active' for share;
  if not found then raise exception 'An active bazaar is required. Refresh the active event and try again.'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' then raise exception 'Add products before submitting the order.'; end if;
  if jsonb_array_length(p_items) not between 1 and 100 then raise exception 'An order needs between 1 and 100 different products.'; end if;
  if exists (select 1 from jsonb_array_elements(p_items) as entry(value)
    where value->>'id' is null or value->>'quantity' is null or (value->>'quantity') !~ '^[1-9][0-9]{0,8}$')
    or (select count(distinct value->>'id') from jsonb_array_elements(p_items) as entry(value)) <> jsonb_array_length(p_items) then
    raise exception 'Choose a positive whole quantity for every product.';
  end if;
  if p_payment is null or p_tendered is null or p_payment not between 0 and 99999999999999.99
    or p_tendered not between 0 and 99999999999999.99 or p_payment <> round(p_payment,2) or p_tendered <> round(p_tendered,2)
    or p_method is null or p_method not in ('Cash','GCash') then raise exception 'Enter a valid payment amount and method.'; end if;
  if active_customer is not null then
    select name into customer_name from public.customers where id=active_customer and not archived for share;
    if not found then raise exception 'Choose an available customer.'; end if;
  elsif nullif(btrim(p_customer_name),'') is not null then
    insert into public.customers(name,contact) values(btrim(p_customer_name),coalesce(btrim(p_contact),''))
    returning id,name into active_customer,customer_name;
  else
    customer_name := 'Walk-in';
  end if;
  -- Both order creation and cancellation lock the same product IDs in primary-key order.
  for item in
    select p.id,p.stock,p.product_name,coalesce(p.adjusted_price,p.price) as price,p.is_active,p.event_id,
      (entry.value->>'quantity')::integer as wanted,(entry.value->>'unit_price')::numeric as expected_price
    from jsonb_array_elements(p_items) as entry(value)
    join public.products p on p.id=(jsonb_populate_record(null::public.products,jsonb_build_object('id',entry.value->>'id'))).id
    order by p.id for update of p
  loop
    perform bazaar_private.assert_product_event(item.event_id,p_event);
    if not item.is_active or item.stock < item.wanted then raise exception 'Insufficient stock for %.',item.product_name; end if;
    if item.expected_price is distinct from item.price then
      raise exception using errcode='BZ001', message='A product price changed. Refresh and confirm the updated order total.';
    end if;
    total := total + item.price * item.wanted;
  end loop;
  if (select count(*) from public.products p where p.id::text in (select value->>'id' from jsonb_array_elements(p_items))) <> jsonb_array_length(p_items) then
    raise exception 'One or more products are unavailable.';
  end if;
  if total > 99999999999999.99 then raise exception 'Order total exceeds the supported limit.'; end if;
  if p_payment > total or p_tendered < p_payment
    or (p_tendered <> p_payment and (p_method <> 'Cash' or p_payment <> total)) then
    raise exception 'The total or payment has changed. Review the cart and payment amounts.';
  end if;
  insert into public.sales(customer_id,customer_name,event_id,recorded_by,request_id,notes,total,amount_paid,change_due,created_at)
  values(active_customer,customer_name,p_event,actor,p_request,coalesce(p_notes,''),total,p_payment,p_tendered-p_payment,stamp)
  returning id into order_id;
  for item in select value from jsonb_array_elements(p_items) order by value->>'id' loop
    target := (jsonb_populate_record(null::public.products,jsonb_build_object('id',item.value->>'id'))).id;
    qty := (item.value->>'quantity')::integer;
    update public.products set stock=stock-qty where id=target returning * into product;
    insert into public.inventory_movements(product_id,event_id,sale_id,kind,quantity,delta,stock_after,reason,recorded_by)
    values(target,p_event,order_id,'sale',qty,-qty,product.stock,'Order fulfilled',actor)
    returning allocated_cost into line_cost;
    insert into public.sale_items(sale_id,product_id,product_name,serving_size,quantity,unit_price,unit_cost,allocated_cost)
    values(order_id,target,product.product_name,product.serving_size,qty,coalesce(product.adjusted_price,product.price),product.cost_per_serving,line_cost);
  end loop;
  if p_payment > 0 then
    insert into public.payments(sale_id,event_id,collection_event_id,amount,method,reference,paid_at,recorded_by)
    values(order_id,p_event,p_event,p_payment,p_method,coalesce(btrim(p_reference),''),stamp,actor);
  end if;
  return order_id;
end $function$;

notify pgrst,'reload schema';
commit;
