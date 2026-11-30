begin;

create table public.inventory_purchase_batches (
  id uuid primary key,
  movement_id uuid not null unique references public.inventory_movements(id),
  expense_id uuid unique references public.expenses(id),
  unit text not null check (unit in ('pieces','cups','packs','servings')),
  packs integer not null check (packs > 0),
  units_per_pack integer not null check (units_per_pack > 0),
  units_per_serving integer not null check (units_per_serving > 0),
  servings integer not null check (servings > 0),
  purchase_cost numeric(14,2) not null check (purchase_cost >= 0),
  production_cost numeric(14,2) not null check (production_cost >= 0),
  selling_price numeric(14,2) not null check (selling_price >= 0),
  created_at timestamptz not null default now()
);
alter table public.inventory_purchase_batches enable row level security;
revoke all on public.inventory_purchase_batches from public, anon, authenticated;
grant select on public.inventory_purchase_batches to authenticated;
create policy bazaar_purchase_batch_read on public.inventory_purchase_batches for select to authenticated
using ((select bazaar_private.admin()));
create index bazaar_purchase_batch_movement on public.inventory_purchase_batches(created_at);

insert into public.categories(kind,name) values ('expense','Inventory purchases') on conflict do nothing;

-- Batch expenses are generated once by the purchase transaction.
create function bazaar_private.guard_purchase_expense() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op = 'UPDATE' and exists (
    select 1 from public.inventory_purchase_batches where expense_id=old.id
  ) then
    raise exception 'This expense is linked to an inventory purchase batch.';
  end if;
  if new.accounting_type='stock_purchase'
     and (tg_op='INSERT' or old.accounting_type is distinct from new.accounting_type)
     and not exists (select 1 from public.inventory_purchase_batches where expense_id=new.id) then
    raise exception 'Record stock purchases in Products & Inventory.';
  end if;
  return new;
end $$;
create trigger bazaar_guard_purchase_expense before insert or update on public.expenses
for each row execute function bazaar_private.guard_purchase_expense();

-- Defer the expense reference so the guarded expense and its batch can be inserted together.
alter table public.inventory_purchase_batches alter constraint inventory_purchase_batches_expense_id_fkey
  deferrable initially deferred;

create function public.receive_bazaar_purchase(p_id uuid,p_product text,p_batch jsonb) returns text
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
  perform 1 from public.bazaar_events e where e.id=event_id and e.status in ('active','upcoming') for share;
  if not found then raise exception 'Choose an active or upcoming bazaar for the purchase.'; end if;
  target := (jsonb_populate_record(null::public.products,jsonb_build_object('id',p_product))).id;
  select * into item from public.products where id=target for update;
  if not found then raise exception 'Product was not found.'; end if;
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
  values(target,event_id,'addition',servings,servings,next_stock,'Inventory purchase batch',auth.uid())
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

create function public.save_bazaar_catalog_product(p_values jsonb,p_product text,p_id uuid,p_batch jsonb) returns text
language plpgsql security definer set search_path='' as $$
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
  if p_product is not null then
    select cost_per_serving into prior_cost from public.products where id::text=p_product for update;
  end if;
  product_id := public.save_bazaar_product(p_values || jsonb_build_object('cost_per_serving',prior_cost),p_product);
  if p_batch is not null then
    perform public.receive_bazaar_purchase(p_id,product_id,p_batch);
  end if;
  return product_id;
end $$;

create function bazaar_private.restore_purchase_cost() returns trigger
language plpgsql security definer set search_path='' as $$
declare restored_cost numeric;
begin
  select unit_cost into restored_cost from public.sale_items
  where sale_id=new.sale_id and product_id=new.product_id;
  update public.products set cost_per_serving=case
    when new.stock_after=new.quantity then restored_cost
    else round(((new.stock_after-new.quantity)*cost_per_serving+new.quantity*restored_cost)/new.stock_after,2)
  end where id=new.product_id;
  return new;
end $$;
create trigger bazaar_restore_purchase_cost after insert on public.inventory_movements
for each row when (new.kind='restore') execute function bazaar_private.restore_purchase_cost();

revoke all on function public.receive_bazaar_purchase(uuid,text,jsonb),public.save_bazaar_catalog_product(jsonb,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.receive_bazaar_purchase(uuid,text,jsonb),public.save_bazaar_catalog_product(jsonb,text,uuid,jsonb) to authenticated;
revoke all on function bazaar_private.guard_purchase_expense(),bazaar_private.restore_purchase_cost() from public,anon,authenticated;
commit;
