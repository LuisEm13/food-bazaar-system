begin;

-- Legacy rows stay in place. Only new date-based events use isolated products.
alter table public.bazaar_events
  add column inventory_isolated boolean not null default false,
  add column created_by uuid references public.profiles(id),
  add column completed_by uuid references public.profiles(id),
  add constraint bazaar_date_status check (not inventory_isolated or status in ('upcoming','active','completed'));

create unique index bazaar_isolated_event_date on public.bazaar_events(event_date) where inventory_isolated;

create function bazaar_private.guard_bazaar_date() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or old.event_date is distinct from new.event_date then
    perform pg_advisory_xact_lock(431008, new.event_date - date '2000-01-01');
    if exists(select 1 from public.bazaar_events e where e.event_date = new.event_date and e.id <> new.id) then
      raise exception 'A bazaar already exists for this date.' using errcode = '23505';
    end if;
  end if;
  if new.inventory_isolated then
    new.name := 'Bazaar — ' || to_char(new.event_date, 'FMMonth FMDD, YYYY');
  end if;
  return new;
end $$;

create trigger bazaar_check_date before insert or update of event_date, name on public.bazaar_events
for each row execute function bazaar_private.guard_bazaar_date();
revoke all on function bazaar_private.guard_bazaar_date() from public, anon, authenticated;

create table public.bazaar_product_templates (
  id uuid primary key default gen_random_uuid(),
  product_name text not null check (length(btrim(product_name)) between 1 and 160),
  category_id uuid references public.categories(id),
  image_path text,
  serving_size text,
  price numeric(14,2) not null check (price >= 0),
  configuration jsonb not null default '{}'::jsonb check (jsonb_typeof(configuration) = 'object'),
  is_default boolean not null default false,
  archived boolean not null default false,
  created_by uuid default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.bazaar_product_templates enable row level security;
revoke all on public.bazaar_product_templates from public, anon, authenticated;
grant select, insert(id,product_name,category_id,image_path,serving_size,price,configuration,is_default,archived),
  update(product_name,category_id,image_path,serving_size,price,configuration,is_default,archived)
  on public.bazaar_product_templates to authenticated;
create policy bazaar_template_read on public.bazaar_product_templates for select to authenticated using ((select bazaar_private.admin()));
create policy bazaar_template_add on public.bazaar_product_templates for insert to authenticated with check ((select bazaar_private.admin()));
create policy bazaar_template_edit on public.bazaar_product_templates for update to authenticated
  using ((select bazaar_private.admin())) with check ((select bazaar_private.admin()));
create trigger bazaar_touch before update on public.bazaar_product_templates for each row execute function bazaar_private.touch();
create trigger bazaar_audit after insert or update on public.bazaar_product_templates for each row execute function bazaar_private.audit();

alter table public.products
  add column event_id uuid references public.bazaar_events(id),
  add column template_id uuid references public.bazaar_product_templates(id),
  add column configuration jsonb not null default '{}'::jsonb check (jsonb_typeof(configuration) = 'object'),
  add column stock_value numeric(24,2) check (stock_value >= 0);
create index bazaar_product_event on public.products(event_id);
create unique index bazaar_template_per_event on public.products(event_id,template_id) where template_id is not null and is_active;
grant select(event_id,template_id,configuration) on public.products to authenticated;

alter table public.inventory_movements
  add column allocated_cost numeric(24,2) check (allocated_cost >= 0),
  add column related_movement_id uuid references public.inventory_movements(id),
  add column operation_id uuid,
  drop constraint inventory_movements_kind_check,
  drop constraint inventory_movements_check,
  drop constraint inventory_movements_check1,
  drop constraint inventory_movements_check2,
  add constraint bazaar_movement_kind check (kind in ('opening','addition','deduction','waste','sale','restore','carryover','purchase_void','donation','transfer_in','transfer_out')),
  add constraint bazaar_movement_delta check ((kind in ('opening','carryover') and delta = 0)
    or (kind in ('addition','restore','transfer_in') and delta = quantity and quantity > 0)
    or (kind in ('deduction','waste','sale','purchase_void','donation','transfer_out') and delta = -quantity and quantity > 0)),
  add constraint bazaar_movement_event check (kind in ('purchase_void','transfer_out','waste','donation') or ((kind = 'opening') = (event_id is null))),
  add constraint bazaar_movement_origin check (kind = 'transfer_in' or ((kind = 'carryover') = (from_event_id is not null)));
create unique index bazaar_stock_operation on public.inventory_movements(operation_id) where operation_id is not null;
alter table public.sale_items add column allocated_cost numeric(24,2) check (allocated_cost >= 0);
do $$
declare key_type text;
begin
  select format_type(atttypid,atttypmod) into key_type from pg_attribute
    where attrelid='public.products'::regclass and attname='id' and not attisdropped;
  execute format('alter table public.expenses add column purchase_product_id %s references public.products(id)',key_type);
end $$;
create index bazaar_expense_product on public.expenses(purchase_product_id) where purchase_product_id is not null;

-- Store only reusable fields, even if a client submits a full purchase object.
create function bazaar_private.reusable_configuration(p_input jsonb) returns jsonb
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
    'cup_size_oz',cup,'reference_purchase_cost',purchase,'reference_additional_cost',extra,'ingredients',normalized));
end
$$;

create function bazaar_private.clean_product_configuration() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.configuration := bazaar_private.reusable_configuration(new.configuration);
  return new;
end $$;
create trigger bazaar_template_configuration before insert or update of configuration on public.bazaar_product_templates
for each row execute function bazaar_private.clean_product_configuration();
create trigger bazaar_product_configuration before insert or update of configuration on public.products
for each row execute function bazaar_private.clean_product_configuration();
-- The template table accepts admin writes directly, so its trigger needs definer rights.
alter function bazaar_private.clean_product_configuration() security definer;

create function bazaar_private.assert_product_event(p_product_event uuid, p_operation_event uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_product_event is not null and p_product_event is distinct from p_operation_event
     or p_product_event is null and exists (
      select 1 from public.bazaar_events where id = p_operation_event and inventory_isolated
     ) then
    raise exception 'This product belongs to a different inventory. Select a product from the chosen bazaar.';
  end if;
end $$;

create function bazaar_private.guard_catalog_product() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if old.event_id is distinct from new.event_id then
      raise exception 'Move inventory with the transfer action.';
    end if;
    if (new.product_name,new.category_id,new.description,new.serving_size,new.price,new.image_path,new.low_stock_threshold,new.is_active,new.configuration,new.template_id)
      is not distinct from
      (old.product_name,old.category_id,old.description,old.serving_size,old.price,old.image_path,old.low_stock_threshold,old.is_active,old.configuration,old.template_id) then
      return new;
    end if;
  end if;
  if new.event_id is not null then
    perform 1 from public.bazaar_events where id = new.event_id and status in ('upcoming','active') for share;
    if not found then raise exception 'This bazaar is closed to catalog changes.'; end if;
  end if;
  return new;
end $$;

create trigger bazaar_product_event_guard before insert or update on public.products
for each row execute function bazaar_private.guard_catalog_product();

-- Keep exact remaining cents. Sales and write-offs take a rounded share of the
-- pool, and the final serving takes the balance. Legacy estimates stay intact.
create function bazaar_private.value_stock_movement() returns trigger
language plpgsql security definer set search_path = '' as $$
declare item public.products%rowtype; prior_stock bigint; next_value numeric;
begin
  select * into item from public.products where id = new.product_id;
  if new.kind not in ('transfer_in','transfer_out') then
    perform bazaar_private.assert_product_event(item.event_id,new.event_id);
  end if;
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
    new.allocated_cost := round(item.stock_value * new.quantity / nullif(prior_stock,0),2);
  elsif new.kind = 'addition' and new.allocated_cost is null then
    -- A positive count correction has no new purchase cost.
    new.allocated_cost := 0;
  end if;
  if new.delta <> 0 then
    if new.allocated_cost is null then raise exception 'Inventory cost is unavailable for this movement.'; end if;
    next_value := item.stock_value + case when new.delta > 0 then new.allocated_cost else -new.allocated_cost end;
    if next_value < 0 or (new.stock_after = 0 and next_value <> 0) then
      raise exception 'This movement would leave an inconsistent inventory value.';
    end if;
    update public.products set stock_value=next_value,
      cost_per_serving=case when new.stock_after > 0 then round(next_value / new.stock_after,2) end
    where id=new.product_id;
  end if;
  return new;
end $$;

create trigger bazaar_value_stock before insert on public.inventory_movements
for each row execute function bazaar_private.value_stock_movement();

create function public.bazaar_inventory_values() returns table(id text, stock_value numeric)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform bazaar_private.require_member(true);
  return query select p.id::text, coalesce(p.stock_value,p.stock*p.cost_per_serving) from public.products p;
end $$;

create function public.create_date_bazaar(p_id uuid, p_date date, p_products jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare item jsonb;
begin
  perform bazaar_private.require_member(true);
  if p_id is null or p_date is null then raise exception 'Choose a bazaar date.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,431008));
  if exists(select 1 from public.bazaar_events where id=p_id and event_date=p_date) then return p_id; end if;
  if jsonb_typeof(p_products) is distinct from 'array' or jsonb_array_length(p_products)>300 then
    raise exception 'Choose up to 300 products.';
  end if;
  insert into public.bazaar_events(id,event_date,name,inventory_isolated,created_by)
    values(p_id,p_date,'Bazaar',true,auth.uid());
  for item in select value from jsonb_array_elements(p_products) loop
    perform public.save_bazaar_product(item || jsonb_build_object('event_id',p_id,'is_active',true),null);
  end loop;
  return p_id;
end $$;

create function public.bazaar_reusable_lineup(p_event uuid) returns jsonb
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
      ))) order by coalesce(s.product_name,p.product_name),p.id)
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

create function public.import_bazaar_products(p_event uuid,p_products jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare item jsonb;
begin
  perform bazaar_private.require_member(true);
  perform pg_advisory_xact_lock_shared(431002);
  perform 1 from public.bazaar_events where id=p_event and inventory_isolated and status in ('upcoming','active') for update;
  if not found then raise exception 'Choose an active or upcoming date-based bazaar.'; end if;
  if jsonb_typeof(p_products) is distinct from 'array' or jsonb_array_length(p_products) not between 1 and 300 then
    raise exception 'Choose products to import.';
  end if;
  for item in select value from jsonb_array_elements(p_products) loop
    if not exists(select 1 from public.products p where p.event_id=p_event and p.is_active and (
      p.template_id=(item->>'template_id')::uuid or lower(btrim(p.product_name))=lower(btrim(item->>'product_name'))
    )) then
      perform public.save_bazaar_product(item || jsonb_build_object('event_id',p_event,'is_active',true),null);
    end if;
  end loop;
end $$;

revoke all on function bazaar_private.reusable_configuration(jsonb), bazaar_private.clean_product_configuration(),
  bazaar_private.assert_product_event(uuid,uuid), bazaar_private.guard_catalog_product(), bazaar_private.value_stock_movement()
  from public, anon, authenticated;
revoke all on function public.create_date_bazaar(uuid,date,jsonb),public.bazaar_reusable_lineup(uuid),
  public.import_bazaar_products(uuid,jsonb),public.bazaar_inventory_values() from public, anon, authenticated;
grant execute on function public.create_date_bazaar(uuid,date,jsonb),public.bazaar_reusable_lineup(uuid),
  public.import_bazaar_products(uuid,jsonb),public.bazaar_inventory_values() to authenticated;

commit;
