begin;

-- Bundle rules share the product identity and the template's reusable configuration.
-- A null override inherits the reusable rules. An empty override disables them for this event.
create function bazaar_private.normalize_bundle_prices(p_rules jsonb) returns jsonb
language plpgsql immutable set search_path='' as $$
declare rule jsonb; units numeric; price numeric; seen integer[] := '{}'; result jsonb;
begin
  if jsonb_typeof(p_rules) is distinct from 'array' then raise exception 'Choose valid bundle prices.'; end if;
  if jsonb_array_length(p_rules)>12 then raise exception 'Choose up to 12 bundle prices.'; end if;
  for rule in select value from jsonb_array_elements(p_rules) loop
    if jsonb_typeof(rule->'quantity') is distinct from 'number' or jsonb_typeof(rule->'price') is distinct from 'number' then
      raise exception 'Enter a valid bundle quantity and price.';
    end if;
    units := (rule->>'quantity')::numeric;
    price := (rule->>'price')::numeric;
    if units not between 2 and 1000 or units<>trunc(units) then
      raise exception 'Bundle quantities must be whole numbers from 2 to 1,000.';
    end if;
    if price not between 0.01 and 999999999999.99 or price<>round(price,2) then
      raise exception 'Enter a positive bundle price with up to two decimal places.';
    end if;
    if units::integer=any(seen) then raise exception 'Each bundle quantity must be unique.'; end if;
    seen := array_append(seen,units::integer);
  end loop;
  select coalesce(jsonb_agg(jsonb_build_object('quantity',x.quantity::integer,'price',round(x.price,2))
    order by x.quantity),'[]'::jsonb) into result
  from jsonb_to_recordset(p_rules) x(quantity numeric,price numeric);
  return result;
end $$;

alter table public.products add column adjusted_bundle_prices jsonb,
  add constraint bazaar_adjusted_bundle_prices_valid check (adjusted_bundle_prices is null or
    (event_id is not null and adjusted_bundle_prices=bazaar_private.normalize_bundle_prices(adjusted_bundle_prices)));
grant select(adjusted_bundle_prices) on public.products to authenticated;

create or replace function bazaar_private.reusable_configuration(p_input jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  unit text := p_input->>'unit';
  per_pack integer := nullif(p_input->>'units_per_pack','')::integer;
  per_serving integer := nullif(p_input->>'units_per_serving','')::integer;
  cup numeric := nullif(p_input->>'cup_size_oz','')::numeric;
  purchase numeric := nullif(p_input->>'reference_purchase_cost','')::numeric;
  extra numeric := nullif(p_input->>'reference_additional_cost','')::numeric;
  ingredients jsonb := p_input->'ingredients';
  normalized jsonb;
  item jsonb;
  name text;
  cost numeric;
begin
  if (unit is not null and unit not in ('pieces','packs','cups','servings')) or per_pack<=0 or per_serving<=0
    or (cup is not null and (cup not between 0.01 and 999.99 or scale(cup)>2))
    or (purchase is not null and (purchase not between 0 and 999999999999.99 or scale(purchase)>2))
    or (extra is not null and (extra not between 0 and 999999999999.99 or scale(extra)>2)) then
    raise exception 'Enter valid reusable quantities and reference costs.';
  end if;
  if ingredients is not null and jsonb_typeof(ingredients)<>'null' then
    if jsonb_typeof(ingredients)<>'array' or jsonb_array_length(ingredients)>100 then
      raise exception 'Choose up to 100 reusable ingredients.';
    end if;
    normalized := '[]'::jsonb;
    for item in select value from jsonb_array_elements(ingredients) loop
      name := btrim(item->>'name');
      cost := nullif(item->>'reference_cost','')::numeric;
      if name is null or length(name) not between 1 and 120
        or (cost is not null and (cost not between 0 and 999999999999.99 or scale(cost)>2)) then
        raise exception 'Enter a valid ingredient name and reference cost.';
      end if;
      normalized := normalized || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('name',name,'reference_cost',cost)));
    end loop;
  end if;
  return jsonb_strip_nulls(jsonb_build_object('unit',unit,'units_per_pack',per_pack,'units_per_serving',per_serving,
    'cup_size_oz',cup,'reference_purchase_cost',purchase,'reference_additional_cost',extra,'ingredients',normalized,
    'bundle_prices',case when p_input ? 'bundle_prices' then bazaar_private.normalize_bundle_prices(p_input->'bundle_prices') end));
end
$$;

create or replace function bazaar_private.clean_product_configuration() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op='UPDATE' and not coalesce(new.configuration ? 'bundle_prices',false)
    and old.configuration ? 'bundle_prices' then
    new.configuration := coalesce(new.configuration,'{}'::jsonb) || jsonb_build_object('bundle_prices',old.configuration->'bundle_prices');
  end if;
  new.configuration := bazaar_private.reusable_configuration(new.configuration);
  return new;
end $$;

create function bazaar_private.confirm_bundle_cost(p_item public.products,p_rules jsonb,p_confirm boolean) returns void
language plpgsql set search_path='' as $$
begin
  if p_confirm is not true and exists (
    select 1 from jsonb_to_recordset(p_rules) r(quantity integer,price numeric)
    where case when p_item.stock>0 and p_item.stock_value is not null
      then r.price*p_item.stock < p_item.stock_value*r.quantity
      else r.price < p_item.cost_per_serving*r.quantity end
  ) then raise exception 'Confirm below-cost bundle pricing before saving.'; end if;
end $$;

CREATE OR REPLACE FUNCTION public.save_bazaar_product(p_values jsonb, p_id text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare input public.products%rowtype; stored public.products%rowtype; target public.products.id%type; prior_bundles jsonb := '[]'::jsonb;
begin
  perform bazaar_private.require_member(true);
  perform pg_advisory_xact_lock_shared(431002);
  input := jsonb_populate_record(null::public.products,p_values);
  if input.category_id is not null and not exists (
    select 1 from public.categories where id=input.category_id and kind='product' and active
  ) and not exists (select 1 from public.products where id::text=p_id and category_id=input.category_id)
  then raise exception 'Choose an active product category.'; end if;
  if p_id is null then
    insert into public.products(product_name,category_id,description,serving_size,price,cost_per_serving,image_path,low_stock_threshold,is_active,event_id,template_id,configuration,stock_value)
    values (btrim(input.product_name),input.category_id,coalesce(input.description,''),input.serving_size,input.price,
      case when input.event_id is null then input.cost_per_serving end,input.image_path,coalesce(input.low_stock_threshold,5),coalesce(input.is_active,true),
      input.event_id,input.template_id,coalesce(input.configuration,'{}'::jsonb),case when input.event_id is not null then 0 end)
    returning * into stored;
    if stored.event_id is null then
      insert into public.inventory_movements(product_id,kind,quantity,delta,stock_after,reason,recorded_by)
      values (stored.id,'opening',stored.stock,0,stored.stock,'Product created',auth.uid());
    end if;
  else
    target := (jsonb_populate_record(null::public.products,jsonb_build_object('id',p_id))).id;
    select coalesce(configuration->'bundle_prices','[]'::jsonb) into prior_bundles
    from public.products where id=target for update;
    update public.products set product_name=btrim(input.product_name),category_id=input.category_id,
      description=coalesce(input.description,description),serving_size=input.serving_size,price=input.price,cost_per_serving=case when event_id is null then input.cost_per_serving else cost_per_serving end,
      image_path=input.image_path,low_stock_threshold=coalesce(input.low_stock_threshold,low_stock_threshold),is_active=coalesce(input.is_active,is_active),
      configuration=coalesce(input.configuration,configuration),template_id=coalesce(input.template_id,template_id)
    where id=target returning * into stored;
    if not found then raise exception 'Product was not found.'; end if;
  end if;
  if coalesce(stored.configuration->'bundle_prices','[]'::jsonb) is distinct from prior_bundles then
    perform bazaar_private.confirm_bundle_cost(stored,stored.configuration->'bundle_prices',p_values->'confirm_bundle_below_cost' = 'true'::jsonb);
  end if;
  return stored.id::text;
end $function$;

CREATE OR REPLACE FUNCTION public.save_bazaar_catalog_product(p_values jsonb, p_product text, p_id uuid, p_batch jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare product_id text; prior_cost numeric; prior_bundles jsonb := '[]'::jsonb; stored public.products%rowtype;
begin
  perform bazaar_private.require_member(true);
  if p_batch is not null then
    if p_id is null then raise exception 'A batch request ID is required.'; end if;
    perform pg_advisory_xact_lock(hashtextextended(p_id::text,431004));
    select m.product_id::text into product_id from public.inventory_purchase_batches b
    join public.inventory_movements m on m.id=b.movement_id where b.id=p_id;
    if found then return product_id; end if;
  end if;
  perform pg_advisory_xact_lock_shared(431002);
  if p_product is not null then
    select cost_per_serving,coalesce(configuration->'bundle_prices','[]'::jsonb) into prior_cost,prior_bundles from public.products where id::text=p_product for update;
  end if;
  product_id := public.save_bazaar_product(p_values || jsonb_build_object('cost_per_serving',prior_cost),p_product);
  if p_batch is not null then
    perform public.receive_bazaar_purchase(p_id,product_id,p_batch);
    select * into stored from public.products where id::text=product_id;
    if coalesce(stored.configuration->'bundle_prices','[]'::jsonb) is distinct from prior_bundles then
      perform bazaar_private.confirm_bundle_cost(stored,stored.configuration->'bundle_prices',p_values->'confirm_bundle_below_cost' = 'true'::jsonb);
    end if;
  end if;
  perform bazaar_private.save_event_template(product_id,p_values);
  return product_id;
end $function$;

create function public.adjust_bazaar_product_pricing(
  p_event uuid, p_product text, p_expected_price numeric, p_new_price numeric,
  p_expected_bundles jsonb, p_new_bundles jsonb, p_confirm_below_cost boolean, p_confirm_bundle_below_cost boolean
) returns void language plpgsql security definer set search_path='' as $$
declare item public.products%rowtype; base jsonb; current_rules jsonb; next_rules jsonb;
begin
  perform bazaar_private.require_member(true);
  perform pg_advisory_xact_lock_shared(431002);
  perform 1 from public.bazaar_events where id=p_event and status='active' and inventory_isolated for share;
  if not found then raise exception 'Only products from the active bazaar can have an adjusted price.'; end if;
  select * into item from public.products where id::text=p_product and event_id=p_event for update;
  if not found then raise exception 'This product does not belong to the active bazaar.'; end if;
  base := coalesce(item.configuration->'bundle_prices','[]'::jsonb);
  current_rules := coalesce(item.adjusted_bundle_prices,base);
  if p_expected_price is distinct from coalesce(item.adjusted_price,item.price)
    or p_expected_bundles is distinct from current_rules then
    raise exception 'Another user changed this price. Close and reopen the adjustment before updating it.';
  end if;
  next_rules := bazaar_private.normalize_bundle_prices(p_new_bundles);
  if next_rules is distinct from current_rules then
    perform bazaar_private.confirm_bundle_cost(item,next_rules,p_confirm_bundle_below_cost);
  end if;
  perform public.adjust_bazaar_selling_price(p_event,p_product,p_expected_price,p_new_price,p_confirm_below_cost);
  if next_rules is distinct from current_rules then
    update public.products set adjusted_bundle_prices=nullif(next_rules,base) where id=item.id;
  end if;
end $$;

-- Preserve every recorded subtotal as stored. Future writes can record an exact mixed-price subtotal.
alter table public.sale_items add column pricing_snapshot jsonb, alter column subtotal drop expression;
grant select(pricing_snapshot) on public.sale_items to authenticated;

create function bazaar_private.set_sale_item_subtotal() returns trigger
language plpgsql set search_path='' as $$
begin
  new.subtotal := coalesce((new.pricing_snapshot->>'subtotal')::numeric,new.quantity*new.unit_price);
  return new;
end $$;

create trigger bazaar_sale_item_subtotal before insert or update of quantity,unit_price,pricing_snapshot,subtotal
  on public.sale_items for each row execute function bazaar_private.set_sale_item_subtotal();

-- The exact minimum is a recurrence over regular units and every eligible bundle.
-- Prefer regular units and smaller tiers on ties. Skip a proven repeating tail for large quantities.
create function bazaar_private.quote_bundle_price(p_quantity integer,p_price numeric,p_rules jsonb) returns jsonb
language plpgsql immutable set search_path='' as $$
declare
  sizes integer[]; prices numeric[]; counts integer[];
  best_prices numeric[] := array[0::numeric]; choices integer[] := array[0];
  tier_count integer; anchor integer := 1; period integer; dependency integer; run integer := 0;
  units integer; tier integer; chosen integer; remaining integer := p_quantity; regular_units integer := p_quantity;
  candidate numeric; best numeric; subtotal numeric := p_quantity*p_price; applied jsonb := '[]'::jsonb;
begin
  select array_agg(r.quantity order by r.quantity),array_agg(r.price order by r.quantity)
    into sizes,prices from jsonb_to_recordset(p_rules) r(quantity integer,price numeric)
    where r.quantity<=p_quantity and r.price<r.quantity*p_price;
  tier_count := coalesce(cardinality(sizes),0);
  if tier_count=1 then
    counts := array[p_quantity/sizes[1]];
    regular_units := p_quantity % sizes[1];
    subtotal := counts[1]*prices[1]+regular_units*p_price;
  elsif tier_count>1 then
    counts := array_fill(0,array[tier_count]);
    for tier in 2..tier_count loop
      if prices[tier]*sizes[anchor]<prices[anchor]*sizes[tier] then anchor := tier; end if;
    end loop;
    period := sizes[anchor];
    dependency := sizes[tier_count];
    for units in 1..p_quantity loop
      best := best_prices[units]+p_price;
      chosen := 0;
      for tier in 1..tier_count loop
        exit when sizes[tier]>units;
        candidate := best_prices[units-sizes[tier]+1]+prices[tier];
        if candidate<best then best := candidate; chosen := tier; end if;
      end loop;
      best_prices[units+1] := best;
      choices[units+1] := chosen;
      if units>=period and best=best_prices[units-period+1]+prices[anchor] then run := run+1; else run := 0; end if;
      if run>=dependency and (p_quantity-units)%period=0 then
        counts[anchor] := (p_quantity-units)/period;
        remaining := p_quantity-counts[anchor]*period;
        exit;
      end if;
    end loop;
    subtotal := best_prices[remaining+1]+counts[anchor]*prices[anchor];
    regular_units := 0;
    while remaining>0 loop
      chosen := choices[remaining+1];
      if chosen=0 then
        regular_units := regular_units+1;
        remaining := remaining-1;
      else
        counts[chosen] := counts[chosen]+1;
        remaining := remaining-sizes[chosen];
      end if;
    end loop;
  end if;
  for tier in 1..tier_count loop
    if counts[tier]>0 then
      applied := applied || jsonb_build_array(jsonb_build_object('quantity',sizes[tier],'price',prices[tier],'count',counts[tier]));
    end if;
  end loop;
  return jsonb_build_object('regular_price',p_price,'regular_units',regular_units,'bundles',applied,
    'subtotal',subtotal,'savings',p_quantity*p_price-subtotal);
end $$;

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
  snapshots jsonb := '{}'::jsonb; quote jsonb;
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
      coalesce(p.adjusted_bundle_prices,p.configuration->'bundle_prices','[]'::jsonb) as bundles,
      coalesce(entry.value->'bundle_prices','[]'::jsonb) as expected_bundles,
      (entry.value->>'subtotal')::numeric as expected_subtotal,
      (entry.value->>'quantity')::integer as wanted,(entry.value->>'unit_price')::numeric as expected_price
    from jsonb_array_elements(p_items) as entry(value)
    join public.products p on p.id=(jsonb_populate_record(null::public.products,jsonb_build_object('id',entry.value->>'id'))).id
    order by p.id for update of p
  loop
    perform bazaar_private.assert_product_event(item.event_id,p_event);
    if not item.is_active or item.stock < item.wanted then raise exception 'Insufficient stock for %.',item.product_name; end if;
    if item.expected_price is distinct from item.price or item.expected_bundles is distinct from item.bundles then
      raise exception using errcode='BZ001', message='A product price changed. Refresh and confirm the updated order total.';
    end if;
    if item.bundles='[]'::jsonb then
      total := total + item.price * item.wanted;
    else
      quote := bazaar_private.quote_bundle_price(item.wanted,item.price,item.bundles);
      if item.expected_subtotal is distinct from (quote->>'subtotal')::numeric then
        raise exception using errcode='BZ001', message='A product price changed. Refresh and confirm the updated order total.';
      end if;
      total := total + (quote->>'subtotal')::numeric;
      if quote->'bundles'<>'[]'::jsonb then
        snapshots := snapshots || jsonb_build_object(item.id::text,quote);
      end if;
    end if;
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
    insert into public.sale_items(sale_id,product_id,product_name,serving_size,quantity,unit_price,unit_cost,allocated_cost,pricing_snapshot)
    values(order_id,target,product.product_name,product.serving_size,qty,coalesce(product.adjusted_price,product.price),product.cost_per_serving,line_cost,snapshots->target::text);
  end loop;
  if p_payment > 0 then
    insert into public.payments(sale_id,event_id,collection_event_id,amount,method,reference,paid_at,recorded_by)
    values(order_id,p_event,p_event,p_payment,p_method,coalesce(btrim(p_reference),''),stamp,actor);
  end if;
  return order_id;
end $function$;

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
    join orders o on o.id=p.sale_id where p.amount<0 group by p.sale_id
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

revoke all on function bazaar_private.normalize_bundle_prices(jsonb),
  bazaar_private.confirm_bundle_cost(public.products,jsonb,boolean), bazaar_private.set_sale_item_subtotal(),
  bazaar_private.quote_bundle_price(integer,numeric,jsonb) from public,anon,authenticated;
revoke all on function public.adjust_bazaar_product_pricing(uuid,text,numeric,numeric,jsonb,jsonb,boolean,boolean)
  from public,anon,authenticated;
grant execute on function public.adjust_bazaar_product_pricing(uuid,text,numeric,numeric,jsonb,jsonb,boolean,boolean) to authenticated;

create or replace function public.bazaar_reusable_lineup(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare event public.bazaar_events%rowtype;
begin
  perform bazaar_private.require_member(true);
  select * into event from public.bazaar_events where id=p_event;
  if not found then return '[]'::jsonb; end if;

  if event.inventory_isolated then
    return coalesce((
      select jsonb_agg(jsonb_build_object('id',p.id::text,'product_name',p.product_name,'category_id',p.category_id,
        'image_path',p.image_path,'serving_size',p.serving_size,'price',p.price,'configuration',p.configuration,'template_id',p.template_id)
        order by p.product_name,p.id)
      from public.products p where p.event_id=p_event and p.is_active
    ),'[]'::jsonb);
  end if;

  -- On legacy events only use products with a dated movement or order for the event.
  return coalesce((
    select jsonb_agg(jsonb_build_object('id',p.id::text,
      'product_name',coalesce(s.product_name,p.product_name),'category_id',p.category_id,'image_path',p.image_path,
      'serving_size',coalesce(s.serving_size,p.serving_size),'price',coalesce(s.unit_price,b.selling_price),
      'configuration',bazaar_private.reusable_configuration(jsonb_build_object(
        'unit',b.unit,'units_per_pack',case when b.ingredients is null then b.units_per_pack end,
        'units_per_serving',case when b.ingredients is null then b.units_per_serving end,'cup_size_oz',b.cup_size_oz,
        'reference_purchase_cost',b.purchase_cost,'reference_additional_cost',b.production_cost,
        'ingredients',(select jsonb_agg(jsonb_build_object('name',elem->'name','reference_cost',elem->'cost')) from jsonb_array_elements(b.ingredients) elem)
      ) || case when p.configuration ? 'bundle_prices' then jsonb_build_object('bundle_prices',p.configuration->'bundle_prices')
        else '{}'::jsonb end)) order by coalesce(s.product_name,p.product_name),p.id)
    from public.products p
    left join lateral (
      select i.product_name,i.serving_size,i.unit_price from public.sale_items i join public.sales o on o.id=i.sale_id
      where i.product_id=p.id and o.event_id=p_event order by o.created_at desc,i.id desc limit 1
    ) s on true
    left join lateral (
      select b.* from public.inventory_purchase_batches b join public.inventory_movements m on m.id=b.movement_id
      where m.product_id=p.id and m.event_id=p_event and b.reversal_movement_id is null
      order by b.created_at desc,b.id desc limit 1
    ) b on true
    where p.event_id is null and (s.product_name is not null or b.id is not null)
  ),'[]'::jsonb);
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
    ) || case when i.pricing_snapshot is null then '{}'::jsonb
      else jsonb_build_object('pricing_snapshot',i.pricing_snapshot) end
      order by o.created_at,o.id,i.created_at,i.id) as items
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
