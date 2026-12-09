begin;

-- A purchase can add pieces without adding a whole serving. Save the old remainder for audited reversals.
alter table public.inventory_purchase_batches
  add column prior_loose_pieces integer check (prior_loose_pieces >= 0),
  drop constraint inventory_purchase_batches_servings_check,
  add constraint inventory_purchase_batches_servings_check
    check (servings > 0 or (servings = 0 and unit = 'pieces' and prior_loose_pieces is not null));

alter table public.inventory_movements drop constraint bazaar_movement_delta,
  add constraint bazaar_movement_delta check ((kind in ('opening','carryover') and delta=0)
    or (kind in ('addition','transfer_in') and delta=quantity and quantity>0)
    or (kind='restore' and delta>=0 and quantity>0)
    or (kind='serving_resize' and quantity=abs(delta))
    or (kind in ('deduction','waste','sale','purchase_void','donation','transfer_out') and delta=-quantity and quantity>0)
    or (kind in ('addition','purchase_void') and operation_id is not null and quantity=0 and delta=0));

create function bazaar_private.reject_duplicate_event_product() returns trigger
language plpgsql security definer set search_path='' as $$
declare product_name_key text := lower(btrim(regexp_replace(new.product_name,'[[:space:]]+',' ','g')));
begin
  perform pg_advisory_xact_lock(hashtextextended(new.event_id::text || ':' || product_name_key,431009));
  if exists (select 1 from public.products p where p.event_id=new.event_id
    and lower(btrim(regexp_replace(p.product_name,'[[:space:]]+',' ','g')))=product_name_key) then
    raise exception 'This product already exists in this bazaar. Use Add Stock.';
  end if;
  return new;
end $$;

create trigger bazaar_reject_duplicate_event_product before insert on public.products
for each row when (new.event_id is not null) execute function bazaar_private.reject_duplicate_event_product();
revoke all on function bazaar_private.reject_duplicate_event_product() from public,anon,authenticated;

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
  if new.delta <> 0 or new.kind in ('restore','addition','purchase_void') then
    if new.allocated_cost is null then raise exception 'Inventory cost is unavailable for this movement.'; end if;
    next_value := item.stock_value + case when new.delta > 0 or new.kind in ('restore','addition') then new.allocated_cost else -new.allocated_cost end;
    if next_value < 0 or (new.stock_after = 0 and item.loose_pieces=0 and next_value <> 0) then
      raise exception 'This movement would leave an inconsistent inventory value.';
    end if;
    update public.products set stock_value=next_value,
      cost_per_serving=case when new.stock_after > 0 then round(next_value * size / (new.stock_after::bigint*size+item.loose_pieces),2) end
    where id=new.product_id;
  end if;
  return new;
end $$;

-- Quick receipts derive pack and serving sizes under the same lock as checkout and other stock movements.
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
  restock jsonb := p_batch->'restock';
  bazaar_funding text := case when restock is not null then p_batch->>'funding_source' end;
  quantity_type text := restock->>'type';
  added integer := (restock->>'quantity')::integer;
  prior_loose integer;
  next_loose integer;
  prior_units bigint;
  next_units bigint;
  received_units bigint;
  pack_size integer;
begin
  perform bazaar_private.require_member(true);
  if p_id is null then raise exception 'A batch request ID is required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,431004));
  select m.product_id::text into prior from public.inventory_purchase_batches b
  join public.inventory_movements m on m.id=b.movement_id where b.id=p_id;
  if found then
    if restock is not null and prior is distinct from p_product then
      raise exception 'This stock request belongs to another product.';
    end if;
    return prior;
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
  if restock is not null then
    if added is null or added < 1 then raise exception 'Enter a positive whole quantity.'; end if;
    if bazaar_funding not in ('capital','sales') then raise exception 'Choose a valid funding source.'; end if;
    pack_size := (item.configuration->>'units_per_pack')::integer;
    if (restock->>'pieces_per_serving')::integer is distinct from current_pieces or
      restock->>'serving_size' is distinct from item.serving_size or
      (quantity_type='pack' and (restock->>'pieces_per_pack')::integer is distinct from pack_size) then
      raise exception 'The product configuration changed. Reopen Add Stock and review the latest details.';
    end if;
    serving_price := item.price;
    if current_pieces is not null then
      if quantity_type is null or quantity_type not in ('pack','pieces') or
        (quantity_type='pack' and coalesce(pack_size,0)<1) then
        raise exception 'Choose a quantity type supported by this product.';
      end if;
      unit_name := 'pieces';
      pack_count := case when quantity_type='pack' then added else 1 end;
      per_pack := case when quantity_type='pack' then pack_size else added end;
      per_serving := current_pieces;
    else
      unit_name := case when (item.configuration->>'unit'='cups' and coalesce((item.configuration->>'units_per_serving')::integer,1)=1)
        or lower(btrim(item.serving_size)) ~ '^(1 cups?|[0-9]+(\.[0-9]+)? oz cup)$'
        then 'cups' else 'servings' end;
      if quantity_type is distinct from unit_name then raise exception 'Choose a quantity type supported by this product.'; end if;
      pack_count := 1;
      per_pack := added;
      per_serving := 1;
    end if;
    prior_loose := item.loose_pieces;
    prior_units := item.stock::bigint*per_serving+prior_loose;
    received_units := pack_count::bigint*per_pack;
    next_units := prior_units+received_units;
    next_loose := (next_units%per_serving)::integer;
  end if;
  if pack_count is null or per_pack is null or per_serving is null
     or least(pack_count,per_pack,per_serving) < 1
     or unit_name is null or unit_name not in ('pieces','cups','packs','servings')
     or method_name is null or method_name not in ('Cash','GCash')
     or purchase is null or serving_price is null or least(purchase,extra,serving_price) < 0
     or greatest(purchase,extra,serving_price) > 999999999999.99
     or scale(purchase)>2 or scale(extra)>2 or scale(serving_price)>2 then
    raise exception 'Enter valid purchase quantities, costs, and selling price.';
  end if;
  servings := case when restock is null then pack_count::bigint*per_pack/per_serving else next_units/per_serving-item.stock end;
  total := purchase+extra;
  if (restock is null and servings < 1) or total > 999999999999.99 then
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
  if restock is null and (item.stock>0 or item.loose_pieces>0) and current_pieces is not null then
    if unit_name<>'pieces' or current_pieces<>per_serving then
      raise exception 'Use the same unit and units per serving while existing stock remains.';
    end if;
  elsif restock is null and item.stock > 0 then
    select b.* into previous_batch from public.inventory_purchase_batches b
    join public.inventory_movements m on m.id=b.movement_id
    where m.product_id=target order by b.created_at desc,b.id desc limit 1;
    if found and (previous_batch.unit<>unit_name or previous_batch.units_per_serving<>per_serving) then
      raise exception 'Use the same unit and units per serving while existing stock remains.';
    end if;
  end if;
  next_stock := item.stock::bigint+servings;
  if next_stock > 2147483647 then raise exception 'The purchase exceeds the supported stock range.'; end if;

  update public.products set stock=next_stock, loose_pieces=coalesce(next_loose,loose_pieces), price=serving_price, serving_size=case
      when restock is not null then item.serving_size
      when unit_name='cups' and per_serving=1 and right(item.serving_size,7)=' oz cup'
      then item.serving_size else per_serving || ' ' || unit_name end,
    configuration=case when restock is not null or p_batch->>'production' = 'true' then item.configuration else item.configuration ||
      jsonb_build_object('unit',unit_name,'units_per_pack',per_pack,'units_per_serving',per_serving,
        'reference_purchase_cost',purchase,'reference_additional_cost',extra) end,
    cost_per_serving=case
      when restock is not null and item.event_id is null then
        case when prior_units=0 or item.cost_per_serving is not null
          then round((coalesce(item.cost_per_serving,0)*prior_units+total*per_serving)/next_units,2) end
      when restock is not null then item.cost_per_serving
      when item.event_id is null and item.loose_pieces>0 and item.cost_per_serving is not null
        then round((item.cost_per_serving*(item.stock*per_serving::numeric+item.loose_pieces)+total*per_serving)
          /(next_stock*per_serving::numeric+item.loose_pieces),2)
      when item.stock=0 then round(total/servings,2)
      when item.cost_per_serving is not null then round((item.stock*item.cost_per_serving+total)/next_stock,2)
    end
  where id=target;
  insert into public.inventory_movements(product_id,event_id,kind,quantity,delta,stock_after,reason,recorded_by,allocated_cost,operation_id,created_at)
  values(target,event_id,case when event_id is null then 'opening' else 'addition' end,
    servings,case when event_id is null then 0 else servings end,next_stock,'Inventory purchase batch',auth.uid(),total,
    case when restock is not null then p_id end,case when restock is not null then clock_timestamp() else now() end)
  returning id into movement;
  if total>0 then expense := gen_random_uuid(); end if;
  insert into public.inventory_purchase_batches
    (id,movement_id,expense_id,unit,packs,units_per_pack,units_per_serving,servings,purchase_cost,production_cost,selling_price,prior_cost_per_serving,has_prior_cost_snapshot,prior_loose_pieces,cup_size_oz,created_at)
  values(p_id,movement,expense,unit_name,pack_count,per_pack,per_serving,servings,purchase,extra,serving_price,item.cost_per_serving,true,prior_loose,
    case when restock is not null and unit_name='cups' then (item.configuration->>'cup_size_oz')::numeric end,
    case when restock is not null then clock_timestamp() else now() end);
  if expense is not null then
    insert into public.categories(kind,name) values('expense','Inventory purchases')
    on conflict (kind,lower(btrim(name))) do update set active=true returning id into category;
    insert into public.expenses(id,name,category_id,amount,record_date,purchaser,method,event_id,accounting_type,description,
      funding_source,advance_contributor,advance_notes,receipt_path,purchase_product_id)
    values(expense,left(item.product_name || ' inventory purchase',160),category,total,purchase_date,
      coalesce(btrim(advance->>'contributor'),(select display_name from public.profiles where id=auth.uid())),
      method_name,event_id,'stock_purchase',coalesce(nullif(btrim(advance->>'description'),''),'Recorded automatically from an inventory purchase batch.'),
      case when advance is not null then 'personal' else bazaar_funding end,
      btrim(advance->>'contributor'),nullif(btrim(advance->>'notes'),''),advance->>'receipt',target);
    perform bazaar_private.register_product_share(expense,advance);
  end if;
  return p_product;
end $function$;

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
    and m.created_at>=movement.created_at and (m.delta<>0 or m.operation_id is not null and m.kind in ('opening','addition','purchase_void')
      or m.kind in ('serving_resize','restore') or (m.kind='opening' and m.quantity>0))
  ) then
    raise exception 'This purchase cannot be voided because this product has later stock activity.';
  end if;
  if not batch.has_prior_cost_snapshot and item.stock<>batch.servings then
    raise exception 'This older batch has no saved pre-purchase cost. It cannot be reversed without changing the cost of existing stock.';
  end if;
  update public.products set stock=item.stock-batch.servings,
    loose_pieces=coalesce(batch.prior_loose_pieces,item.loose_pieces),
    cost_per_serving=batch.prior_cost_per_serving where id=item.id;
  insert into public.inventory_movements(product_id,event_id,kind,quantity,delta,stock_after,reason,recorded_by,allocated_cost,related_movement_id,operation_id)
  values(item.id,movement.event_id,'purchase_void',batch.servings,-batch.servings,item.stock-batch.servings,btrim(p_reason),auth.uid(),batch.purchase_cost+batch.production_cost,movement.id,case when batch.servings=0 then gen_random_uuid() end)
  returning id into reversal;
  update public.inventory_purchase_batches set reversal_movement_id=reversal where id=batch.id;
  update public.expenses set voided_at=clock_timestamp(),void_reason=btrim(p_reason) where id=p_expense and voided_at is null;
  if not found then raise exception 'Expense was already voided.'; end if;
end $function$;

commit;
