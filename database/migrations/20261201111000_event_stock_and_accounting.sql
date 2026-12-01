begin;

alter table public.bazaar_available_funds_ledger
  add column payment_method text check (payment_method in ('Cash','GCash')),
  add column movement_date date;

create function public.add_bazaar_cash_funds(p_id uuid,p_amount numeric,p_method text,p_date date) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform bazaar_private.require_member(true);
  if p_id is null or p_amount is null or p_amount not between 0.01 and 999999999999.99
    or scale(p_amount)>2 or p_method is null or p_method not in ('Cash','GCash')
    or p_date is null or p_date>(now() at time zone 'Asia/Manila')::date then
    raise exception 'Enter the actual amount, payment method, and date.';
  end if;
  perform pg_advisory_xact_lock(431007);
  if exists(select 1 from public.bazaar_available_funds_ledger where id=p_id) then
    if exists(select 1 from public.bazaar_available_funds_ledger
      where id=p_id and kind='deposit' and amount=p_amount and recorded_by=auth.uid()
        and payment_method=p_method and movement_date=p_date) then return; end if;
    raise exception 'This request was already used for a different deposit.';
  end if;
  insert into public.bazaar_available_funds_ledger(id,kind,amount,recorded_by,payment_method,movement_date)
  values(p_id,'deposit',p_amount,auth.uid(),p_method,p_date);
end $$;
revoke all on function public.add_bazaar_cash_funds(uuid,numeric,text,date) from public,anon,authenticated;
grant execute on function public.add_bazaar_cash_funds(uuid,numeric,text,date) to authenticated;

create function public.set_bazaar_central_opening(p_cash numeric,p_gcash numeric,p_date date,p_notes text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform bazaar_private.require_member(true);
  if p_cash is null or p_gcash is null or least(p_cash,p_gcash)<0 or greatest(p_cash,p_gcash)>999999999999.99
     or scale(p_cash)>2 or scale(p_gcash)>2 or p_date is null or p_date>(now() at time zone 'Asia/Manila')::date
     or length(coalesce(btrim(p_notes),''))>500 then
    raise exception 'Enter a valid opening balance and effective date.';
  end if;
  perform pg_advisory_xact_lock(431007);
  if exists(select 1 from public.bazaar_opening_funds where event_id is null) then
    raise exception 'The overall opening balance is already recorded.';
  end if;
  insert into public.bazaar_opening_funds(cash,gcash,effective_date,notes,recorded_by)
  values(p_cash,p_gcash,p_date,coalesce(btrim(p_notes),''),auth.uid());
end $$;
revoke all on function public.set_bazaar_central_opening(numeric,numeric,date,text) from public,anon,authenticated;
grant execute on function public.set_bazaar_central_opening(numeric,numeric,date,text) to authenticated;

create function bazaar_private.save_event_template(p_product text,p_values jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare item public.products%rowtype; template uuid;
begin
  if coalesce(p_values->>'save_template','false') <> 'true'
     and coalesce(p_values->>'update_template','false') <> 'true' then return; end if;
  select * into item from public.products where id::text=p_product;
  if item.template_id is null and p_values->>'save_template'='true' then
    insert into public.bazaar_product_templates(product_name,category_id,image_path,serving_size,price,configuration)
    values(item.product_name,item.category_id,item.image_path,item.serving_size,item.price,item.configuration)
    returning id into template;
    update public.products set template_id=template where id=item.id;
  elsif item.template_id is not null and p_values->>'update_template'='true' then
    update public.bazaar_product_templates set product_name=item.product_name,category_id=item.category_id,
      image_path=item.image_path,serving_size=item.serving_size,price=item.price,configuration=item.configuration
    where id=item.template_id and not archived;
    if not found then raise exception 'Restore the archived template before updating it.'; end if;
  end if;
end $$;
revoke all on function bazaar_private.save_event_template(text,jsonb) from public,anon,authenticated;

CREATE OR REPLACE FUNCTION public.save_bazaar_product(p_values jsonb, p_id text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare input public.products%rowtype; stored public.products%rowtype; target public.products.id%type;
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
    update public.products set product_name=btrim(input.product_name),category_id=input.category_id,
      description=coalesce(input.description,description),serving_size=input.serving_size,price=input.price,cost_per_serving=case when event_id is null then input.cost_per_serving else cost_per_serving end,
      image_path=input.image_path,low_stock_threshold=coalesce(input.low_stock_threshold,low_stock_threshold),is_active=coalesce(input.is_active,is_active),
      configuration=coalesce(input.configuration,configuration),template_id=coalesce(input.template_id,template_id)
    where id=target returning * into stored;
    if not found then raise exception 'Product was not found.'; end if;
  end if;
  return stored.id::text;
end $function$;

CREATE OR REPLACE FUNCTION public.save_bazaar_catalog_product(p_values jsonb, p_product text, p_id uuid, p_batch jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare product_id text; prior_cost numeric;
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
    select cost_per_serving into prior_cost from public.products where id::text=p_product for update;
  end if;
  product_id := public.save_bazaar_product(p_values || jsonb_build_object('cost_per_serving',prior_cost),p_product);
  if p_batch is not null then
    perform public.receive_bazaar_purchase(p_id,product_id,p_batch);
  end if;
  perform bazaar_private.save_event_template(product_id,p_values);
  return product_id;
end $function$;

CREATE OR REPLACE FUNCTION public.receive_bazaar_purchase(p_id uuid, p_product text, p_batch jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  item public.products%rowtype;
  target public.products.id%type;
  prior text;
  previous_batch public.inventory_purchase_batches%rowtype;
  event_id uuid := (p_batch->>'event')::uuid;
  pack_count integer := (p_batch->>'packs')::integer;
  per_pack integer := (p_batch->>'units_per_pack')::integer;
  per_serving integer := (p_batch->>'units_per_serving')::integer;
  servings bigint;
  unit_name text := p_batch->>'unit';
  method_name text := p_batch->>'method';
  purchase numeric := (p_batch->>'purchase_cost')::numeric;
  extra numeric := coalesce((p_batch->>'production_cost')::numeric,0);
  serving_price numeric := (p_batch->>'selling_price')::numeric;
  total numeric;
  movement uuid;
  expense uuid;
  advance jsonb := p_batch->'advance';
  purchase_date date := coalesce(nullif(p_batch->>'purchase_date','')::date,(now() at time zone 'Asia/Manila')::date);
  category uuid;
  next_stock bigint;
begin
  perform bazaar_private.require_member(true);
  if p_id is null then raise exception 'A batch request ID is required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,431004));
  select m.product_id::text into prior from public.inventory_purchase_batches b
  join public.inventory_movements m on m.id=b.movement_id where b.id=p_id;
  if found then return prior; end if;
  if pack_count is null or per_pack is null or per_serving is null
     or least(pack_count,per_pack,per_serving) < 1
     or unit_name is null or unit_name not in ('pieces','cups','packs','servings')
     or method_name is null or method_name not in ('Cash','GCash')
     or purchase is null or serving_price is null or least(purchase,extra,serving_price) < 0
     or greatest(purchase,extra,serving_price) > 999999999999.99
     or scale(purchase)>2 or scale(extra)>2 or scale(serving_price)>2 then
    raise exception 'Enter valid purchase quantities, costs, and selling price.';
  end if;
  servings := pack_count::bigint*per_pack/per_serving;
  total := purchase+extra;
  if servings < 1 or total > 999999999999.99 then
    raise exception 'The purchase must yield at least one serving and fit the supported cost range.';
  end if;
  if jsonb_typeof(advance)='object' then
    purchase_date := (advance->>'date')::date;
    if purchase_date is null or purchase_date>(now() at time zone 'Asia/Manila')::date
      or event_id is null or nullif(btrim(advance->>'contributor'),'') is null or total<=0 then
      raise exception 'Enter a contributor, purchase date, bazaar, and positive amount for the personal advance.';
    end if;
  else
    advance := null;
  end if;
  if purchase_date>(now() at time zone 'Asia/Manila')::date then
    raise exception 'A purchase date cannot be in the future.';
  end if;
  perform pg_advisory_xact_lock_shared(431002);
  if event_id is not null then
    perform 1 from public.bazaar_events e where e.id=event_id and e.status in ('active','upcoming') for share;
    if not found then raise exception 'Choose an active or upcoming bazaar for the purchase.'; end if;
  end if;
  target := (jsonb_populate_record(null::public.products,jsonb_build_object('id',p_product))).id;
  select * into item from public.products where id=target for update;
  if not found then raise exception 'Product was not found.'; end if;
  perform bazaar_private.assert_product_event(item.event_id,event_id);
  if item.stock > 0 then
    select b.* into previous_batch from public.inventory_purchase_batches b
    join public.inventory_movements m on m.id=b.movement_id
    where m.product_id=target order by b.created_at desc,b.id desc limit 1;
    if found and (previous_batch.unit<>unit_name or previous_batch.units_per_serving<>per_serving) then
      raise exception 'Use the same unit and units per serving while existing stock remains.';
    end if;
  end if;
  next_stock := item.stock::bigint+servings;
  if next_stock > 2147483647 then raise exception 'The purchase exceeds the supported stock range.'; end if;

  update public.products set stock=next_stock, price=serving_price, serving_size=case when unit_name='cups' and per_serving=1 and right(item.serving_size,7)=' oz cup'
      then item.serving_size else per_serving || ' ' || unit_name end,
    configuration=case when p_batch->>'production' = 'true' then item.configuration else item.configuration ||
      jsonb_build_object('unit',unit_name,'units_per_pack',per_pack,'units_per_serving',per_serving,
        'reference_purchase_cost',purchase,'reference_additional_cost',extra) end,
    cost_per_serving=case when item.stock=0 then round(total/servings,2)
      when item.cost_per_serving is not null then round((item.stock*item.cost_per_serving+total)/next_stock,2)
    end
  where id=target;
  insert into public.inventory_movements(product_id,event_id,kind,quantity,delta,stock_after,reason,recorded_by,allocated_cost)
  values(target,event_id,case when event_id is null then 'opening' else 'addition' end,
    servings,case when event_id is null then 0 else servings end,next_stock,'Inventory purchase batch',auth.uid(),total)
  returning id into movement;
  if total>0 then expense := gen_random_uuid(); end if;
  insert into public.inventory_purchase_batches
    (id,movement_id,expense_id,unit,packs,units_per_pack,units_per_serving,servings,purchase_cost,production_cost,selling_price,prior_cost_per_serving,has_prior_cost_snapshot)
  values(p_id,movement,expense,unit_name,pack_count,per_pack,per_serving,servings,purchase,extra,serving_price,item.cost_per_serving,true);
  if expense is not null then
    insert into public.categories(kind,name) values('expense','Inventory purchases')
    on conflict (kind,lower(btrim(name))) do update set active=true returning id into category;
    insert into public.expenses(id,name,category_id,amount,record_date,purchaser,method,event_id,accounting_type,description,
      funding_source,advance_contributor,advance_notes,receipt_path,purchase_product_id)
    values(expense,left(item.product_name || ' inventory purchase',160),category,total,purchase_date,
      coalesce(btrim(advance->>'contributor'),(select display_name from public.profiles where id=auth.uid())),
      method_name,event_id,'stock_purchase',coalesce(nullif(btrim(advance->>'description'),''),'Recorded automatically from an inventory purchase batch.'),
      case when advance is not null then 'personal' end,btrim(advance->>'contributor'),nullif(btrim(advance->>'notes'),''),advance->>'receipt',target);
  end if;
  return p_product;
end $function$;

CREATE OR REPLACE FUNCTION public.save_bazaar_produced_product(p_values jsonb, p_id uuid, p_event uuid, p_ingredients jsonb, p_quantity integer, p_cup_size numeric, p_additional_cost numeric, p_product text, p_advance jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  category_name text;
  ingredient jsonb;
  ingredient_name text;
  ingredient_cost numeric;
  cost_total numeric := 0;
  normalized jsonb := '[]'::jsonb;
  unit_name text;
  serving_label text;
  product_id text;
  existing public.products%rowtype;
  prior_cup_size numeric;
begin
  perform bazaar_private.require_member(true);
  if p_id is null then raise exception 'A batch request ID is required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,431004));
  select m.product_id::text into product_id from public.inventory_purchase_batches b
  join public.inventory_movements m on m.id=b.movement_id where b.id=p_id;
  if found then return product_id; end if;

  select lower(btrim(name)) into category_name from public.categories
  where id=(p_values->>'category_id')::uuid and kind='product' and active;
  if category_name is null or category_name not in ('food','dessert','desserts','drink','drinks') then
    raise exception 'Choose an active Food, Dessert, or Drinks category.';
  end if;
  if category_name in ('drink','drinks') then
    if p_cup_size is null or p_cup_size not between 0.01 and 999.99 or scale(p_cup_size)>2 then
      raise exception 'Enter a valid cup size in ounces.';
    end if;
    unit_name := 'cups';
    serving_label := trim_scale(p_cup_size)::text || ' oz cup';
  else
    unit_name := 'servings';
    serving_label := '1 serving';
    p_cup_size := null;
  end if;
  if p_quantity is null or p_quantity<1 then raise exception 'Enter the number of cups or servings produced.'; end if;
  if jsonb_typeof(p_ingredients) is distinct from 'array' then raise exception 'Enter the ingredients and their costs.'; end if;
  if jsonb_array_length(p_ingredients) not between 1 and 100 then raise exception 'Enter between 1 and 100 ingredients.'; end if;

  for ingredient in select value from jsonb_array_elements(p_ingredients) loop
    ingredient_name := btrim(ingredient->>'name');
    ingredient_cost := (ingredient->>'cost')::numeric;
    if ingredient_name is null or length(ingredient_name) not between 1 and 120 or
       ingredient_cost is null or ingredient_cost not between 0 and 999999999999.99 or scale(ingredient_cost)>2 then
      raise exception 'Enter a valid name and cost for each ingredient.';
    end if;
    cost_total := cost_total + ingredient_cost;
    normalized := normalized || jsonb_build_array(jsonb_build_object('name',ingredient_name,'cost',ingredient_cost));
  end loop;

  if p_product is not null then
    perform pg_advisory_xact_lock_shared(431002);
    if p_event is not null then
      perform 1 from public.bazaar_events where id=p_event and status in ('active','upcoming') for share;
      if not found then raise exception 'Choose an active or upcoming bazaar.'; end if;
    end if;
    select * into existing from public.products where id::text=p_product for update;
    if not found then raise exception 'Product was not found.'; end if;
    if existing.stock>0 and p_cup_size is not null then
      select b.cup_size_oz into prior_cup_size from public.inventory_purchase_batches b
      join public.inventory_movements m on m.id=b.movement_id
      where m.product_id=existing.id and b.cup_size_oz is not null
      order by b.created_at desc,b.id desc limit 1;
      if found and prior_cup_size<>p_cup_size then
        raise exception 'Use the same cup size while existing stock remains.';
      end if;
    end if;
  end if;

  product_id := public.save_bazaar_catalog_product(
    (p_values - 'save_template' - 'update_template') || jsonb_build_object('serving_size',serving_label),
    p_product,p_id,
    jsonb_build_object('event',p_event,'unit',unit_name,'method',coalesce(p_values->>'purchase_method','Cash'),'packs',1,
      'purchase_date',p_values->>'purchase_date','production',true,
      'units_per_pack',p_quantity,'units_per_serving',1,'purchase_cost',cost_total,
      'production_cost',coalesce(p_additional_cost,0),'selling_price',p_values->>'price','advance',p_advance)
  );
  update public.inventory_purchase_batches set ingredients=normalized,cup_size_oz=p_cup_size where id=p_id;
  update public.products p set serving_size=serving_label,
    configuration=jsonb_build_object('unit',unit_name,'cup_size_oz',p_cup_size,
      'reference_additional_cost',coalesce(p_additional_cost,0),
      'ingredients',(select jsonb_agg(jsonb_build_object('name',i->'name','reference_cost',i->'cost')) from jsonb_array_elements(normalized) i))
  where p.id::text=product_id;
  perform bazaar_private.save_event_template(product_id,p_values);
  return product_id;
end $function$;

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
    select p.id,p.stock,p.product_name,p.price,p.is_active,p.event_id, (entry.value->>'quantity')::integer as wanted
    from jsonb_array_elements(p_items) as entry(value)
    join public.products p on p.id=(jsonb_populate_record(null::public.products,jsonb_build_object('id',entry.value->>'id'))).id
    order by p.id for update of p
  loop
    perform bazaar_private.assert_product_event(item.event_id,p_event);
    if not item.is_active or item.stock < item.wanted then raise exception 'Insufficient stock for %.',item.product_name; end if;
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
  if not exists(select 1 from jsonb_array_elements(p_items) as entry(value) where value ? 'unit_price') or exists (
    select 1 from jsonb_array_elements(p_items) as entry(value)
    join public.products p on p.id::text=entry.value->>'id'
    where (entry.value->>'unit_price')::numeric is distinct from p.price
  ) then raise exception 'A product price changed. Refresh the menu before submitting.'; end if;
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
    values(order_id,target,product.product_name,product.serving_size,qty,product.price,product.cost_per_serving,line_cost);
  end loop;
  if p_payment > 0 then
    insert into public.payments(sale_id,event_id,collection_event_id,amount,method,reference,paid_at,recorded_by)
    values(order_id,p_event,p_event,p_payment,p_method,coalesce(btrim(p_reference),''),stamp,actor);
  end if;
  return order_id;
end $function$;

CREATE FUNCTION public.adjust_bazaar_stock_once(p_request uuid, p_product text, p_event uuid, p_kind text, p_quantity integer, p_reason text, p_from_event uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare product public.products%rowtype; delta integer; next_stock bigint; origin public.bazaar_events%rowtype;
  target public.products.id%type;
begin
  perform bazaar_private.require_member(true);
  if p_request is null then raise exception 'A stock adjustment request ID is required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request::text,431009));
  if exists(select 1 from public.inventory_movements where operation_id=p_request) then return; end if;
  if nullif(btrim(p_reason),'') is null or p_kind is null or p_kind not in ('addition','deduction','waste','donation','carryover') or p_quantity is null or p_quantity <= 0 then
    raise exception 'Enter a positive whole number, adjustment type, and reason.';
  end if;
  perform pg_advisory_xact_lock_shared(431002);
  perform 1 from public.bazaar_events where id=p_event and status in ('active','upcoming') for share;
  if not found then raise exception 'Choose an active or upcoming bazaar for this stock movement.'; end if;
  target := (jsonb_populate_record(null::public.products,jsonb_build_object('id',p_product))).id;
  select * into product from public.products where id=target for update;
  if not found then raise exception 'Product was not found.'; end if;
  perform bazaar_private.assert_product_event(product.event_id,p_event);
  if p_kind='carryover' and product.event_id is not null then
    raise exception 'Use Transfer inventory for date-based bazaars.';
  end if;
  if p_kind='carryover' then
    select * into origin from public.bazaar_events where id=p_from_event and status='completed';
    if not found or p_quantity > product.stock then raise exception 'Select a completed source event and a quantity within the current stock.'; end if;
    if exists(select 1 from public.inventory_movements where product_id=target and event_id=p_event and kind='carryover') then
      raise exception 'Carryover for this product has already been recorded in this bazaar.';
    end if;
  end if;
  delta := case when p_kind='addition' then p_quantity when p_kind='carryover' then 0 else -p_quantity end;
  next_stock := product.stock::bigint + delta;
  if next_stock not between 0 and 2147483647 then raise exception 'The adjustment would put stock outside the supported range.'; end if;
  if delta <> 0 then update public.products set stock=next_stock where id=target; end if;
  insert into public.inventory_movements(product_id,event_id,from_event_id,kind,quantity,delta,stock_after,reason,recorded_by,operation_id)
  values(target,p_event,case when p_kind='carryover' then p_from_event end,p_kind,p_quantity,delta,next_stock,btrim(p_reason),auth.uid(),p_request);
end $function$;

revoke all on function public.adjust_bazaar_stock_once(uuid,text,uuid,text,integer,text,uuid) from public,anon,authenticated;
grant execute on function public.adjust_bazaar_stock_once(uuid,text,uuid,text,integer,text,uuid) to authenticated;

create or replace function public.adjust_bazaar_stock(p_product text,p_event uuid,p_kind text,p_quantity integer,p_reason text,p_from_event uuid default null)
returns void language sql security definer set search_path = '' as $$
  select public.adjust_bazaar_stock_once(gen_random_uuid(),p_product,p_event,p_kind,p_quantity,p_reason,p_from_event);
$$;

CREATE OR REPLACE FUNCTION public.void_bazaar_purchase_expense(p_expense uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  batch public.inventory_purchase_batches%rowtype;
  movement public.inventory_movements%rowtype;
  item public.products%rowtype;
  reversal uuid;
begin
  perform bazaar_private.require_member(true);
  if nullif(btrim(p_reason),'') is null or length(btrim(p_reason))>500 then
    raise exception 'Enter a reason for voiding the purchase.';
  end if;
  perform pg_advisory_xact_lock_shared(431002);
  select * into batch from public.inventory_purchase_batches where expense_id=p_expense;
  if not found then raise exception 'Inventory batch was not found.'; end if;
  select * into movement from public.inventory_movements where id=batch.movement_id;
  if movement.event_id is not null then
    perform 1 from public.bazaar_events where id=movement.event_id for share;
  end if;
  select * into item from public.products where id=movement.product_id for update;
  select * into batch from public.inventory_purchase_batches where id=batch.id for update;
  if batch.reversal_movement_id is not null then return; end if;
  if item.stock<>movement.stock_after or exists (
    select 1 from public.inventory_movements m where m.product_id=item.id and m.id<>movement.id
    and m.created_at>=movement.created_at and (m.delta<>0 or (m.kind='opening' and m.quantity>0))
  ) then
    raise exception 'This purchase cannot be voided because this product has later stock activity.';
  end if;
  if not batch.has_prior_cost_snapshot and item.stock<>batch.servings then
    raise exception 'This older batch has no saved pre-purchase cost. It cannot be reversed without changing the cost of existing stock.';
  end if;
  update public.products set stock=item.stock-batch.servings,
    cost_per_serving=batch.prior_cost_per_serving where id=item.id;
  insert into public.inventory_movements(product_id,event_id,kind,quantity,delta,stock_after,reason,recorded_by,allocated_cost,related_movement_id)
  values(item.id,movement.event_id,'purchase_void',batch.servings,-batch.servings,item.stock-batch.servings,btrim(p_reason),auth.uid(),batch.purchase_cost+batch.production_cost,movement.id)
  returning id into reversal;
  update public.inventory_purchase_batches set reversal_movement_id=reversal where id=batch.id;
  update public.expenses set voided_at=clock_timestamp(),void_reason=btrim(p_reason) where id=p_expense and voided_at is null;
  if not found then raise exception 'Expense was already voided.'; end if;
end $function$;

CREATE OR REPLACE FUNCTION public.bazaar_financial_summary(p_event uuid DEFAULT NULL::uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_collection_event boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare output jsonb;
begin
  perform bazaar_private.require_member(true);
  if p_from > p_to then raise exception 'The end date must follow the start date.'; end if;
  with valid_sales as (
    select id,total,balance from public.sales where voided_at is null and (p_event is null or event_id=p_event)
    and (p_from is null or created_at >= p_from::timestamp at time zone 'Asia/Manila')
    and (p_to is null or created_at < (p_to+1)::timestamp at time zone 'Asia/Manila')
  ), valid_items as (
    select i.quantity,coalesce(i.allocated_cost,i.quantity*i.unit_cost) as line_cost from public.sale_items i join valid_sales s on i.sale_id=s.id
  ), valid_payments as (
    select method,amount from public.payments where
    (p_event is null or (case when p_collection_event then collection_event_id else event_id end)=p_event)
    and (p_from is null or paid_at >= p_from::timestamp at time zone 'Asia/Manila')
    and (p_to is null or paid_at < (p_to+1)::timestamp at time zone 'Asia/Manila')
  ), valid_capital as (
    select method,kind,amount,event_id,source_event_id,source_previous_id,source_funding from public.capital_contributions
    where voided_at is null and (p_event is null or event_id=p_event or source_event_id=p_event)
    and (p_from is null or record_date>=p_from) and (p_to is null or record_date<=p_to)
  ), valid_expenses as (
    select method,amount,accounting_type,funding_source from public.expenses where voided_at is null and (p_event is null or event_id=p_event)
    and (p_from is null or record_date>=p_from) and (p_to is null or record_date<=p_to)
  ), valid_reimbursements as (
    select p.method,p.amount from public.bazaar_reimbursement_payments p join public.expenses e on e.id=p.expense_id
    where (p_event is null or e.event_id=p_event)
      and (p_from is null or p.payment_date>=p_from) and (p_to is null or p.payment_date<=p_to)
  ), capital_totals as (
    select
      coalesce(sum(amount) filter (where kind in ('initial','additional')),0) as external_capital,
      coalesce(sum(amount) filter (where kind='transfer'
        and (event_id=p_event or (p_event is null and (source_funding='sales' or source_previous_id is not null)))),0) as transfers_in,
      coalesce(sum(amount) filter (where kind='transfer' and source_event_id=p_event),0) as transfers_out,
      coalesce(sum(amount) filter (where kind='transfer' and source_event_id=p_event and source_funding='capital'),0) as capital_transfers_out,
      coalesce(sum(amount) filter (where kind='return'),0) as capital_returns,
      coalesce(sum(case when kind='return' or source_event_id=p_event then -amount
        when kind<>'transfer' or event_id=p_event or (p_event is null and source_previous_id is not null) then amount else 0 end) filter (where method='Cash'),0) as capital_cash,
      coalesce(sum(case when kind='return' or source_event_id=p_event then -amount
        when kind<>'transfer' or event_id=p_event or (p_event is null and source_previous_id is not null) then amount else 0 end) filter (where method='GCash'),0) as capital_gcash
    from valid_capital
  ), aggregates as (
    select (select coalesce(sum(total),0) from valid_sales) as sales,
    (select count(*) from valid_sales) as orders, (select coalesce(sum(balance),0) from valid_sales) as unpaid,
    (select coalesce(sum(quantity),0) from valid_items) as items,
    (select count(*) from valid_sales where balance>0) as unpaid_orders,
    not exists(select 1 from valid_items where line_cost is null) and not exists(
      select 1 from valid_sales s where not exists(select 1 from public.sale_items i where i.sale_id=s.id)
    ) and not exists(
      select 1 from public.inventory_movements where kind in ('waste','donation','deduction') and allocated_cost is null
      and (p_event is null or event_id=p_event)
      and (p_from is null or created_at >= p_from::timestamp at time zone 'Asia/Manila')
      and (p_to is null or created_at < (p_to+1)::timestamp at time zone 'Asia/Manila')
    ) as complete_cost,
    (select coalesce(sum(line_cost),0) from valid_items) as cost,
    (select coalesce(sum(allocated_cost),0) from public.inventory_movements where kind in ('waste','donation','deduction')
      and (p_event is null or event_id=p_event)
      and (p_from is null or created_at >= p_from::timestamp at time zone 'Asia/Manila')
      and (p_to is null or created_at < (p_to+1)::timestamp at time zone 'Asia/Manila')) as inventory_losses,
    (select coalesce(sum(amount),0) from valid_expenses where accounting_type in ('stock_purchase','stock_cost_adjustment')) as purchases,
    (select coalesce(sum(amount),0) from valid_expenses where accounting_type='stock_cost_adjustment') as purchase_cost_adjustments,
    (external_capital+transfers_in) as capital, external_capital, transfers_in, transfers_out, capital_transfers_out, capital_returns,
    (select coalesce(sum(amount),0) from valid_expenses where funding_source='capital') as capital_expenses,
    (select coalesce(sum(amount),0) from valid_expenses where funding_source is null) as unassigned_expenses,
    (select coalesce(sum(amount),0) from valid_payments) as collected,
    (select coalesce(sum(amount),0) from valid_expenses) as expenses,
    (select coalesce(sum(amount),0) from valid_reimbursements) as reimbursement_outflows,
    (select coalesce(sum(amount),0) from valid_expenses where accounting_type='operating') as operating,
    capital_cash +
    (select coalesce(sum(amount),0) from valid_payments where method='Cash') -
    (select coalesce(sum(amount),0) from valid_expenses where method='Cash' and funding_source is distinct from 'personal') -
    (select coalesce(sum(amount),0) from valid_reimbursements where method='Cash') as cash,
    capital_gcash +
    (select coalesce(sum(amount),0) from valid_payments where method='GCash') -
    (select coalesce(sum(amount),0) from valid_expenses where method='GCash' and funding_source is distinct from 'personal') -
    (select coalesce(sum(amount),0) from valid_reimbursements where method='GCash') as gcash
    from capital_totals
  )
  select to_jsonb(a) || jsonb_build_object('available',cash+gcash,
    'remaining_capital',capital-capital_expenses-capital_returns-capital_transfers_out,
    'gross',case when complete_cost then sales-cost end,
    'profit',case when complete_cost then sales-cost-operating-inventory_losses-purchase_cost_adjustments end)
  into output from aggregates a;
  return output || jsonb_build_object('outstanding_reimbursements',
    bazaar_private.reimbursement_totals(p_event,coalesce(p_to,(now() at time zone 'Asia/Manila')::date))->'outstanding');
end $function$;

CREATE OR REPLACE FUNCTION public.bazaar_available_funds(p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  snapshot public.bazaar_opening_funds%rowtype;
  through date := coalesce(p_to,(now() at time zone 'Asia/Manila')::date);
  output jsonb;
  obligations jsonb;
begin
  perform bazaar_private.require_member(true);
  if p_from > through then raise exception 'The end date must follow the start date.'; end if;
  -- Event opening funds already appear in the capital ledger.
  select * into snapshot from public.bazaar_opening_funds where event_id is null;

  with movements as (
    select record_date as date,method,
      case when kind='return' then 'outflows' else 'capital' end as kind,
      case when kind='return' then -amount else amount end as value
    from public.capital_contributions where voided_at is null
      and (kind in ('initial','additional','return') or (snapshot.id is null and source_previous_id is not null))
      and (snapshot.id is null or record_date>snapshot.effective_date) and record_date<=through
    union all
    select movement_date,payment_method,'capital',amount from public.bazaar_available_funds_ledger
    where kind='deposit' and payment_method is not null
      and (snapshot.id is null or movement_date>snapshot.effective_date) and movement_date<=through
    union all
    select (paid_at at time zone 'Asia/Manila')::date,method,'collected',amount
    from public.payments
    where (snapshot.id is null or paid_at >= ((snapshot.effective_date+1)::timestamp at time zone 'Asia/Manila'))
      and paid_at < ((through+1)::timestamp at time zone 'Asia/Manila')
    union all
    select record_date,method,'expenses',-amount from public.expenses
      where voided_at is null and funding_source is distinct from 'personal'
        and (snapshot.id is null or record_date>snapshot.effective_date) and record_date<=through
    union all
    select payment_date,method,'reimbursements',-amount from public.bazaar_reimbursement_payments
      where (snapshot.id is null or payment_date>snapshot.effective_date) and payment_date<=through
    union all
    select a.record_date,entry.method,case when a.kind='transfer' then 'transfers' else 'adjustments' end,entry.delta
    from public.bazaar_funds_adjustments a cross join lateral
      (values ('Cash',a.cash_delta),('GCash',a.gcash_delta)) entry(method,delta)
    where a.record_date<=through and (snapshot.id is null or a.record_date>=snapshot.effective_date)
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
    'movements',coalesce((select jsonb_object_agg(kind,jsonb_build_object('cash',f.cash,'gcash',f.gcash,'total',f.cash+f.gcash)) from flow f),'{}'::jsonb)
  ) into output from totals cross join base;
  obligations := bazaar_private.reimbursement_totals(null,through);
  return output || jsonb_build_object('personal_advances',obligations->'advanced',
    'reimbursed',obligations->'reimbursed','outstanding_reimbursements',obligations->'outstanding',
    'funds_after_obligations',(output->>'available')::numeric-(obligations->>'outstanding')::numeric);
end $function$;

notify pgrst, 'reload schema';
commit;
