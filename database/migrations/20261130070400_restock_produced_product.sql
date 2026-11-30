begin;

create function public.save_bazaar_produced_product(
  p_values jsonb,p_id uuid,p_event uuid,p_ingredients jsonb,p_quantity integer,
  p_cup_size numeric,p_additional_cost numeric,p_product text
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
    p_values || jsonb_build_object('serving_size',serving_label),
    p_product,p_id,
    jsonb_build_object('event',p_event,'unit',unit_name,'method','Cash','packs',1,
      'units_per_pack',p_quantity,'units_per_serving',1,'purchase_cost',cost_total,
      'production_cost',coalesce(p_additional_cost,0),'selling_price',p_values->>'price')
  );
  update public.inventory_purchase_batches set ingredients=normalized,cup_size_oz=p_cup_size where id=p_id;
  update public.products p set serving_size=serving_label where p.id::text=product_id;
  return product_id;
end $$;

revoke all on function public.save_bazaar_produced_product(jsonb,uuid,uuid,jsonb,integer,numeric,numeric,text) from public,anon,authenticated;
grant execute on function public.save_bazaar_produced_product(jsonb,uuid,uuid,jsonb,integer,numeric,numeric,text) to authenticated;
notify pgrst,'reload schema';
commit;
