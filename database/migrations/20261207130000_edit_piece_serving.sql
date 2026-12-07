begin;

alter table public.products add column loose_pieces integer not null default 0 check (loose_pieces>=0),
  add column closing_loose_pieces integer check (closing_loose_pieces>=0);
grant select(loose_pieces,closing_loose_pieces) on public.products to authenticated;

create function bazaar_private.snapshot_loose_pieces() returns trigger
language plpgsql set search_path='' as $$
begin
  new.closing_loose_pieces := new.loose_pieces;
  return new;
end $$;

create trigger bazaar_snapshot_loose_pieces before update of closing_stock on public.products
  for each row when (new.closing_stock is not null) execute function bazaar_private.snapshot_loose_pieces();

alter table public.inventory_movements
  drop constraint bazaar_movement_kind, drop constraint bazaar_movement_delta, drop constraint bazaar_movement_event,
  add constraint bazaar_movement_kind check (kind in
    ('opening','addition','deduction','waste','sale','restore','carryover','purchase_void','donation','transfer_in','transfer_out','serving_resize')),
  add constraint bazaar_movement_delta check ((kind in ('opening','carryover') and delta=0)
    or (kind in ('addition','transfer_in') and delta=quantity and quantity>0)
    or (kind='restore' and delta>=0 and quantity>0)
    or (kind='serving_resize' and quantity=abs(delta))
    or (kind in ('deduction','waste','sale','purchase_void','donation','transfer_out') and delta=-quantity and quantity>0)),
  add constraint bazaar_movement_event check (kind in ('purchase_void','transfer_out','waste','donation','serving_resize')
    or ((kind='opening')=(event_id is null)));

create function bazaar_private.piece_serving_size(p_size text) returns integer
language sql immutable set search_path='' as $$
  select case when number::numeric between 1 and 2147483647 then number::integer end
  from (select substring(lower(btrim(p_size)) from '^([0-9]+)[[:space:]]+(?:pieces?|pcs?\.?)[[:space:]]*$') as number) parsed
$$;

alter table public.products add constraint bazaar_loose_piece_range check (
  loose_pieces=0 or loose_pieces<coalesce(bazaar_private.piece_serving_size(serving_size),0));

create function bazaar_private.pieces_per_serving(p_item public.products) returns integer
language sql immutable set search_path='' as $$
  select coalesce(bazaar_private.piece_serving_size(p_item.serving_size),
    case when p_item.configuration->>'unit'='pieces' and nullif(btrim(p_item.serving_size),'') is null
      then (p_item.configuration->>'units_per_serving')::integer end)
$$;

create function bazaar_private.price_below_serving_cost(p_item public.products,p_price numeric,p_units integer) returns boolean
language sql immutable set search_path='' as $$
  select case when (p_item.stock>0 or p_item.loose_pieces>0) and p_item.stock_value is not null
    then p_price*(p_item.stock::bigint*size+p_item.loose_pieces) < p_item.stock_value*size*p_units
    else p_price < p_item.cost_per_serving*p_units end
  from (select coalesce(bazaar_private.pieces_per_serving(p_item),1) as size) current_size
$$;

create or replace function bazaar_private.confirm_bundle_cost(p_item public.products,p_rules jsonb,p_confirm boolean) returns void
language plpgsql set search_path='' as $$
begin
  if p_confirm is not true and exists (
    select 1 from jsonb_to_recordset(p_rules) r(quantity integer,price numeric)
    where bazaar_private.price_below_serving_cost(p_item,r.price,r.quantity)
  ) then raise exception 'Confirm below-cost bundle pricing before saving.'; end if;
end $$;

create or replace function public.adjust_bazaar_selling_price(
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
  if p_confirm_below_cost is not true and bazaar_private.price_below_serving_cost(item,p_new_price,1) then
    raise exception 'Confirm the below-cost selling price before updating it.'; end if;
  -- The existing product audit and Realtime triggers record and publish this update.
  update public.products set adjusted_price=nullif(p_new_price,price) where id=item.id;
end $$;

-- Preserve the cost pool and the physical count. Only whole servings are sellable.
create function bazaar_private.resize_piece_serving(p_item public.products,p_change jsonb) returns public.products
language plpgsql set search_path='' as $$
declare
  current_size integer := bazaar_private.pieces_per_serving(p_item);
  next_size integer := (p_change->>'size')::integer;
  request_id uuid := (p_change->>'request')::uuid;
  tracked_pieces bigint; next_stock bigint; next_loose integer;
  old_stock integer := p_item.stock;
begin
  if next_size is null or next_size<=0 or request_id is null then
    raise exception 'Enter a positive whole number of pieces per serving.';
  end if;
  if p_item.event_id is not null and not exists(
    select 1 from public.bazaar_events where id=p_item.event_id and status in ('active','upcoming')
  ) then raise exception 'Edit serving sizes in an active or upcoming bazaar.'; end if;
  if exists(select 1 from public.inventory_movements where operation_id=request_id and kind='serving_resize' and product_id=p_item.id)
    and current_size=next_size then return p_item; end if;
  if (p_change->>'before')::integer is distinct from current_size or (p_change->>'stock')::integer is distinct from p_item.stock
    or (p_change->>'loose')::integer is distinct from p_item.loose_pieces then
    raise exception 'The serving size or stock changed. Reopen Edit Product to review the latest inventory.';
  end if;
  if current_size is null and (p_item.stock>0 or p_item.loose_pieces>0 or
    coalesce(p_item.configuration->>'unit','pieces')<>'pieces') then
    raise exception 'A recorded piece count is required to resize stocked servings.';
  end if;
  if current_size=next_size then return p_item; end if;
  tracked_pieces := p_item.stock::bigint*coalesce(current_size,0)+p_item.loose_pieces;
  next_stock := tracked_pieces/next_size;
  next_loose := tracked_pieces%next_size;
  if next_stock>2147483647 then raise exception 'The serving change would exceed the supported stock range.'; end if;

  update public.products set stock=next_stock,loose_pieces=next_loose,serving_size=next_size || ' pieces',
    configuration=configuration || jsonb_build_object('unit','pieces','units_per_serving',next_size),
    cost_per_serving=case
      when p_item.event_id is null and current_size is not null then round(p_item.cost_per_serving*next_size/current_size,2)
      when next_stock>0 then round(p_item.stock_value*next_size/tracked_pieces,2)
    end
  where id=p_item.id returning * into p_item;
  insert into public.inventory_movements(product_id,event_id,kind,quantity,delta,stock_after,reason,recorded_by,operation_id,allocated_cost)
  values(p_item.id,p_item.event_id,'serving_resize',abs(next_stock-old_stock),next_stock-old_stock,next_stock,
    coalesce(current_size::text,'—') || ' → ' || next_size || ' pieces per serving',auth.uid(),request_id,0);
  return p_item;
end $$;

create or replace function bazaar_private.value_stock_movement() returns trigger
language plpgsql security definer set search_path = '' as $$
declare item public.products%rowtype; prior_stock bigint; next_value numeric; size integer;
begin
  select * into item from public.products where id = new.product_id;
  if new.kind='serving_resize' then return new; end if;
  if new.kind not in ('transfer_in','transfer_out') then
    perform bazaar_private.assert_product_event(item.event_id,new.event_id);
  end if;
  size := coalesce(bazaar_private.pieces_per_serving(item),1);
  if item.event_id is null then
    if new.kind = 'transfer_out' and item.cost_per_serving is not null then
      new.allocated_cost := item.cost_per_serving * new.quantity;
    end if;
    return new;
  end if;

  prior_stock := new.stock_after::bigint - new.delta;
  if new.kind = 'restore' then
    select m.allocated_cost into new.allocated_cost
    from public.inventory_movements m where m.sale_id = new.sale_id and m.product_id = new.product_id and m.kind = 'sale';
  elsif new.kind in ('sale','deduction','waste','donation','transfer_out') then
    new.allocated_cost := round(item.stock_value * new.quantity * size / nullif(prior_stock*size+item.loose_pieces,0),2);
  elsif new.kind = 'addition' and new.allocated_cost is null then
    -- A positive count correction has no new purchase cost.
    new.allocated_cost := 0;
  end if;
  if new.delta <> 0 or new.kind='restore' then
    if new.allocated_cost is null then raise exception 'Inventory cost is unavailable for this movement.'; end if;
    next_value := item.stock_value + case when new.delta > 0 or new.kind='restore' then new.allocated_cost else -new.allocated_cost end;
    if next_value < 0 or (new.stock_after = 0 and item.loose_pieces=0 and next_value <> 0) then
      raise exception 'This movement would leave an inconsistent inventory value.';
    end if;
    update public.products set stock_value=next_value,
      cost_per_serving=case when new.stock_after > 0 then round(next_value * size / (new.stock_after::bigint*size+item.loose_pieces),2) end
    where id=new.product_id;
  end if;
  return new;
end $$;

CREATE OR REPLACE FUNCTION public.save_bazaar_product(p_values jsonb, p_id text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare input public.products%rowtype; stored public.products%rowtype; target public.products.id%type; prior_bundles jsonb := '[]'::jsonb;
  prior public.products%rowtype;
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
    select * into prior from public.products where id=target for update;
    if not found then raise exception 'Product was not found.'; end if;
    prior_bundles := coalesce(prior.configuration->'bundle_prices','[]'::jsonb);
    if p_values ? 'serving_change' then
      prior := bazaar_private.resize_piece_serving(prior,p_values->'serving_change');
      input.serving_size := prior.serving_size;
      input.cost_per_serving := prior.cost_per_serving;
      input.configuration := coalesce(input.configuration,prior.configuration) || jsonb_build_object(
        'unit','pieces','units_per_serving',bazaar_private.pieces_per_serving(prior));
    elsif prior.loose_pieces>0 then
      -- The loose stock belongs to the current pack configuration.
      input.serving_size := prior.serving_size;
      input.configuration := coalesce(input.configuration,prior.configuration) || jsonb_build_object(
        'unit','pieces','units_per_serving',bazaar_private.pieces_per_serving(prior));
    end if;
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
  current_pieces integer;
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
  current_pieces := bazaar_private.pieces_per_serving(item);
  if (item.stock>0 or item.loose_pieces>0) and current_pieces is not null then
    if unit_name<>'pieces' or current_pieces<>per_serving then
      raise exception 'Use the same unit and units per serving while existing stock remains.';
    end if;
  elsif item.stock > 0 then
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
    cost_per_serving=case
      when item.event_id is null and item.loose_pieces>0 and item.cost_per_serving is not null
        then round((item.cost_per_serving*(item.stock*per_serving::numeric+item.loose_pieces)+total*per_serving)
          /(next_stock*per_serving::numeric+item.loose_pieces),2)
      when item.stock=0 then round(total/servings,2)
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
    perform bazaar_private.register_product_share(expense,advance);
  end if;
  return p_product;
end $function$;

create or replace function bazaar_private.transfer_event_stock(p_request uuid,p_product text,p_event uuid,
  p_quantity integer,p_reason text,p_closing uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
declare source public.products%rowtype; destination public.products%rowtype; source_state text; source_date date; target_date date; cost numeric; outgoing uuid; source_pieces integer;
begin
  if p_request is null or p_event is null or p_quantity is null or p_quantity <= 0
     or nullif(btrim(p_reason),'') is null or length(btrim(p_reason)) > 500 then
    raise exception 'Choose a destination, quantity, and reason.';
  end if;
  if exists(select 1 from public.inventory_movements where operation_id=p_request) then return; end if;
  select event_date into target_date from public.bazaar_events where id=p_event and inventory_isolated and status in ('upcoming','active') for update;
  if not found then raise exception 'Choose an active or upcoming destination bazaar.'; end if;
  select * into source from public.products where id::text=p_product for update;
  if not found or source.stock < p_quantity or source.event_id = p_event then
    raise exception 'Select a source product with enough remaining inventory.';
  end if;
  if source.event_id is not null then
    select status,event_date into source_state,source_date from public.bazaar_events where id=source.event_id;
    if source_date>=target_date then raise exception 'Choose a later bazaar for the transferred stock.'; end if;
    if source_state <> 'completed' and source.event_id is distinct from p_closing then
      raise exception 'Transfer from a completed bazaar or review stock while completing the current bazaar.';
    end if;
  elsif source.cost_per_serving is null then
    raise exception 'This shared stock has no recorded unit cost. Reconcile it before transferring.';
  end if;

  select * into destination from public.products p where p.event_id=p_event and p.is_active
    and (p.template_id=source.template_id or lower(btrim(p.product_name))=lower(btrim(source.product_name)))
    order by (source.template_id is not null and p.template_id=source.template_id) desc nulls last,p.id limit 1 for update;
  if not found then
    insert into public.products(event_id,template_id,product_name,category_id,description,serving_size,price,image_path,
      low_stock_threshold,configuration,stock_value)
    values(p_event,source.template_id,source.product_name,source.category_id,source.description,source.serving_size,source.price,
      source.image_path,source.low_stock_threshold,source.configuration,0) returning * into destination;
  end if;
  source_pieces := bazaar_private.pieces_per_serving(source);
  if (destination.stock>0 or destination.loose_pieces>0) and destination.serving_size is distinct from source.serving_size then
    raise exception 'The source and destination product use different serving sizes.';
  end if;
  if destination.stock::bigint+p_quantity > 2147483647 then raise exception 'The destination would exceed the supported stock range.'; end if;

  update public.products set stock=source.stock-p_quantity where id=source.id;
  insert into public.inventory_movements(product_id,event_id,kind,quantity,delta,stock_after,reason,recorded_by,operation_id)
  values(source.id,source.event_id,'transfer_out',p_quantity,-p_quantity,source.stock-p_quantity,btrim(p_reason),auth.uid(),p_request)
  returning id,allocated_cost into outgoing,cost;

  update public.products set stock=destination.stock+p_quantity,
    serving_size=case when destination.stock=0 and destination.loose_pieces=0 then source.serving_size else destination.serving_size end,
    configuration=case when destination.stock=0 and destination.loose_pieces=0 and source_pieces is not null
      then destination.configuration || jsonb_build_object('unit','pieces','units_per_serving',source_pieces)
      else destination.configuration end
  where id=destination.id;
  insert into public.inventory_movements(product_id,event_id,from_event_id,kind,quantity,delta,stock_after,reason,recorded_by,
    allocated_cost,related_movement_id)
  values(destination.id,p_event,source.event_id,'transfer_in',p_quantity,p_quantity,destination.stock+p_quantity,
    btrim(p_reason),auth.uid(),cost,outgoing);
end $$;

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
    and m.created_at>=movement.created_at and (m.delta<>0 or m.kind in ('serving_resize','restore') or (m.kind='opening' and m.quantity>0))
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

CREATE OR REPLACE FUNCTION public.void_bazaar_order(p_sale uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare sale public.sales%rowtype; item record; stock_now bigint; loose_now integer; stock_delta integer; tracked_pieces bigint; stamp timestamptz := clock_timestamp();
begin
  perform bazaar_private.require_member(true);
  if nullif(btrim(p_reason),'') is null then raise exception 'Enter a reason for voiding the order.'; end if;
  perform pg_advisory_xact_lock_shared(431002);
  select * into sale from public.sales where id=p_sale for update;
  if not found then raise exception 'Order was not found.'; end if;
  if sale.voided_at is not null then return; end if;
  for item in
    select p.id,p.stock,p.loose_pieces,i.quantity,bazaar_private.pieces_per_serving(p) as current_size,
      bazaar_private.piece_serving_size(i.serving_size) as sold_size from public.sale_items i join public.products p on p.id=i.product_id
    where i.sale_id=p_sale order by p.id for update of p
  loop
    if item.current_size is not null and item.sold_size is not null then
      tracked_pieces := item.stock::bigint*item.current_size+item.loose_pieces+item.quantity::bigint*item.sold_size;
      stock_now := tracked_pieces/item.current_size;
      loose_now := tracked_pieces%item.current_size;
    else
      stock_now := item.stock::bigint+item.quantity;
      loose_now := item.loose_pieces;
    end if;
    if stock_now>2147483647 then raise exception 'Restoring the order would exceed the supported stock range.'; end if;
    stock_delta := stock_now-item.stock;
    update public.products set stock=stock_now,loose_pieces=loose_now where id=item.id;
    insert into public.inventory_movements(product_id,event_id,sale_id,kind,quantity,delta,stock_after,reason,recorded_by)
    values(item.id,sale.event_id,p_sale,'restore',item.quantity,stock_delta,stock_now,btrim(p_reason),auth.uid());
  end loop;
  insert into public.payments(sale_id,event_id,collection_event_id,amount,method,reference,paid_at,recorded_by)
  select p_sale,sale.event_id,bazaar_private.collection_event(stamp),-sum(amount),method,btrim(p_reason),stamp,auth.uid()
  from public.payments where sale_id=p_sale group by method having sum(amount)>0;
  update public.sales set voided_at=stamp,void_reason=btrim(p_reason),amount_paid=0 where id=p_sale;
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
    select p.id,p.stock,p.product_name,p.serving_size,coalesce(p.adjusted_price,p.price) as price,p.is_active,p.event_id,
      coalesce(p.adjusted_bundle_prices,p.configuration->'bundle_prices','[]'::jsonb) as bundles,
      coalesce(entry.value->'bundle_prices','[]'::jsonb) as expected_bundles,
      (entry.value->>'subtotal')::numeric as expected_subtotal,
      entry.value ? 'serving_size' as quoted_size,entry.value->>'serving_size' as expected_size,
      (entry.value->>'quantity')::integer as wanted,(entry.value->>'unit_price')::numeric as expected_price
    from jsonb_array_elements(p_items) as entry(value)
    join public.products p on p.id=(jsonb_populate_record(null::public.products,jsonb_build_object('id',entry.value->>'id'))).id
    order by p.id for update of p
  loop
    perform bazaar_private.assert_product_event(item.event_id,p_event);
    if item.quoted_size and item.expected_size is distinct from item.serving_size then
      raise exception using errcode='BZ001', message='A serving size changed. Review the updated order before checkout.';
    end if;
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

revoke all on function bazaar_private.piece_serving_size(text),bazaar_private.pieces_per_serving(public.products),
  bazaar_private.resize_piece_serving(public.products,jsonb),bazaar_private.snapshot_loose_pieces(),
  bazaar_private.price_below_serving_cost(public.products,numeric,integer) from public,anon,authenticated;

notify pgrst,'reload schema';
commit;
