begin;

alter table public.inventory_purchase_batches
  add column ingredients jsonb check (ingredients is null or jsonb_typeof(ingredients)='array'),
  add column cup_size_oz numeric(5,2) check (cup_size_oz > 0);

create or replace function public.receive_bazaar_purchase(p_id uuid,p_product text,p_batch jsonb) returns text
language plpgsql security definer set search_path='' as $$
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
  perform pg_advisory_xact_lock_shared(431002);
  if event_id is not null then
    perform 1 from public.bazaar_events e where e.id=event_id and e.status in ('active','upcoming') for share;
    if not found then raise exception 'Choose an active or upcoming bazaar for the purchase.'; end if;
  end if;
  target := (jsonb_populate_record(null::public.products,jsonb_build_object('id',p_product))).id;
  select * into item from public.products where id=target for update;
  if not found then raise exception 'Product was not found.'; end if;
  if event_id is null and item.stock > 0 then
    raise exception 'Choose a bazaar for purchases of products that already have stock.';
  end if;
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
    cost_per_serving=case when item.stock=0 then round(total/servings,2)
      when item.cost_per_serving is not null then round((item.stock*item.cost_per_serving+total)/next_stock,2)
    end
  where id=target;
  insert into public.inventory_movements(product_id,event_id,kind,quantity,delta,stock_after,reason,recorded_by)
  values(target,event_id,case when event_id is null then 'opening' else 'addition' end,
    servings,case when event_id is null then 0 else servings end,next_stock,'Inventory purchase batch',auth.uid())
  returning id into movement;
  if total>0 then expense := gen_random_uuid(); end if;
  insert into public.inventory_purchase_batches
    (id,movement_id,expense_id,unit,packs,units_per_pack,units_per_serving,servings,purchase_cost,production_cost,selling_price)
  values(p_id,movement,expense,unit_name,pack_count,per_pack,per_serving,servings,purchase,extra,serving_price);
  if expense is not null then
    insert into public.categories(kind,name) values('expense','Inventory purchases')
    on conflict (kind,lower(btrim(name))) do update set active=true returning id into category;
    insert into public.expenses(id,name,category_id,amount,record_date,purchaser,method,event_id,accounting_type,description)
    values(expense,left(item.product_name || ' inventory purchase',160),category,total,
      (now() at time zone 'Asia/Manila')::date,
      (select display_name from public.profiles where id=auth.uid()),method_name,event_id,'stock_purchase',
      'Recorded automatically from an inventory purchase batch.');
  end if;
  return p_product;
end $$;

create function public.save_bazaar_produced_product(
  p_values jsonb,p_id uuid,p_event uuid,p_ingredients jsonb,p_quantity integer,
  p_cup_size numeric,p_additional_cost numeric
) returns text
language plpgsql security definer set search_path='' as $$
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

  product_id := public.save_bazaar_catalog_product(
    p_values || jsonb_build_object('serving_size',serving_label),
    null,p_id,
    jsonb_build_object('event',p_event,'unit',unit_name,'method','Cash','packs',1,
      'units_per_pack',p_quantity,'units_per_serving',1,'purchase_cost',cost_total,
      'production_cost',coalesce(p_additional_cost,0),'selling_price',p_values->>'price')
  );
  update public.inventory_purchase_batches set ingredients=normalized,cup_size_oz=p_cup_size where id=p_id;
  update public.products p set serving_size=serving_label where p.id::text=product_id;
  return product_id;
end $$;

revoke all on function public.save_bazaar_produced_product(jsonb,uuid,uuid,jsonb,integer,numeric,numeric) from public,anon,authenticated;
grant execute on function public.save_bazaar_produced_product(jsonb,uuid,uuid,jsonb,integer,numeric,numeric) to authenticated;
notify pgrst,'reload schema';
commit;
