begin;

-- Both costing methods use the existing product configuration and purchase ledger.
-- A switch has to leave every existing serving and loose piece in its original cost pool.
create function bazaar_private.guard_tusok_costing_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  prior_ingredients boolean := coalesce(old.configuration->>'unit' = 'servings'
    and not (old.configuration ? 'units_per_pack'),false);
  next_ingredients boolean := coalesce(new.configuration->>'unit' = 'servings'
    and not (new.configuration ? 'units_per_pack'),false);
begin
  if (old.stock>0 or old.loose_pieces>0) and prior_ingredients is distinct from next_ingredients
    and exists (select 1 from public.categories
      where id in (old.category_id,new.category_id) and kind='product' and lower(btrim(name))='tusok-tusok') then
    raise exception 'Use up the remaining servings and loose pieces before changing the costing method.';
  end if;
  return new;
end $$;

-- Run after the existing configuration normalizer so both sides use the saved format.
create trigger bazaar_tusok_costing_guard before update of configuration on public.products
for each row execute function bazaar_private.guard_tusok_costing_change();

revoke all on function bazaar_private.guard_tusok_costing_change() from public,anon,authenticated;

-- Reuse the same atomic transaction that records production, the expense, and any advance.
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
  configuration jsonb;
begin
  perform bazaar_private.require_member(true);
  if p_id is null then raise exception 'A batch request ID is required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,431004));
  select m.product_id::text into product_id from public.inventory_purchase_batches b
  join public.inventory_movements m on m.id=b.movement_id where b.id=p_id;
  if found then return product_id; end if;

  select lower(btrim(name)) into category_name from public.categories
  where id=(p_values->>'category_id')::uuid and kind='product' and active;
  if category_name is null or category_name not in ('food','dessert','desserts','drink','drinks','tusok-tusok') then
    raise exception 'Choose an active Food, Dessert, Drinks, or Tusok-tusok category.';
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

  configuration := jsonb_build_object('unit',unit_name,'cup_size_oz',p_cup_size,
    'reference_additional_cost',coalesce(p_additional_cost,0),
    'ingredients',(select jsonb_agg(jsonb_build_object('name',i->'name','reference_cost',i->'cost')) from jsonb_array_elements(normalized) i));
  if p_values->'configuration' ? 'bundle_prices' then
    configuration := configuration || jsonb_build_object('bundle_prices',p_values->'configuration'->'bundle_prices');
  end if;

  product_id := public.save_bazaar_catalog_product(
    (p_values - 'save_template' - 'update_template') || jsonb_build_object('serving_size',serving_label,'configuration',configuration),
    p_product,p_id,
    jsonb_build_object('event',p_event,'unit',unit_name,'method',coalesce(p_values->>'purchase_method','Cash'),'packs',1,
      'purchase_date',p_values->>'purchase_date','production',true,
      'units_per_pack',p_quantity,'units_per_serving',1,'purchase_cost',cost_total,
      'production_cost',coalesce(p_additional_cost,0),'selling_price',p_values->>'price','advance',p_advance)
  );
  update public.inventory_purchase_batches set ingredients=normalized,cup_size_oz=p_cup_size where id=p_id;
  update public.products set serving_size=serving_label where id::text=product_id and serving_size is distinct from serving_label;
  perform bazaar_private.save_event_template(product_id,p_values);
  return product_id;
end $function$;

commit;
