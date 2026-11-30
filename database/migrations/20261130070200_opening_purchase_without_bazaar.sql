begin;

-- Opening purchases can be recorded before the first bazaar is created.
alter table public.expenses alter column event_id drop not null;

create or replace function bazaar_private.validate_finance() returns trigger
language plpgsql security definer set search_path='' as $$
declare event_status text;
begin
  if tg_op='UPDATE' and old.voided_at is not null then raise exception 'This record has already been voided.'; end if;
  if new.event_id is null then
    if tg_table_name <> 'expenses' or not exists (
      select 1 from public.inventory_purchase_batches b
      join public.inventory_movements m on m.id=b.movement_id
      where b.expense_id=new.id and m.kind='opening' and m.event_id is null
    ) then
      raise exception 'Choose a valid bazaar event.';
    end if;
  else
    select status into event_status from public.bazaar_events where id=new.event_id for share;
    if event_status is null or event_status='cancelled' then raise exception 'Choose a valid bazaar event.'; end if;
  end if;
  if tg_table_name='expenses' then
    if not exists (select 1 from public.categories where id=new.category_id and kind='expense' and active)
      and (tg_op='INSERT' or new.category_id is distinct from old.category_id) then
      raise exception 'Choose an active expense category.';
    end if;
  end if;
  return new;
end $$;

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

  update public.products set stock=next_stock, price=serving_price, serving_size=per_serving || ' ' || unit_name,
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

commit;
