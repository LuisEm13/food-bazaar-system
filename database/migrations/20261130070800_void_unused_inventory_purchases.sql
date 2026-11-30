begin;

alter table public.inventory_purchase_batches
  add column prior_cost_per_serving numeric(14,2),
  add column has_prior_cost_snapshot boolean not null default false,
  add column reversal_movement_id uuid unique references public.inventory_movements(id);

alter table public.inventory_movements
  drop constraint inventory_movements_kind_check,
  drop constraint inventory_movements_check,
  drop constraint inventory_movements_check1,
  add constraint inventory_movements_kind_check check (kind in ('opening','addition','deduction','waste','sale','restore','carryover','purchase_void')),
  add constraint inventory_movements_check check (
    (kind in ('opening','carryover') and delta=0)
    or (kind in ('addition','restore') and delta=quantity and quantity>0)
    or (kind in ('deduction','waste','sale','purchase_void') and delta=-quantity and quantity>0)
  ),
  add constraint inventory_movements_check1 check (
    kind='purchase_void' or ((kind='opening')=(event_id is null))
  );

create or replace function bazaar_private.guard_purchase_expense() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and exists (select 1 from public.inventory_purchase_batches where expense_id=old.id)
    and (to_jsonb(new)-'funding_source'-'updated_at') is distinct from (to_jsonb(old)-'funding_source'-'updated_at')
    and not (
      old.voided_at is null and new.voided_at is not null
      and exists (select 1 from public.inventory_purchase_batches where expense_id=old.id and reversal_movement_id is not null)
      and (to_jsonb(new)-'voided_at'-'void_reason'-'updated_at')=(to_jsonb(old)-'voided_at'-'void_reason'-'updated_at')
    ) then
    raise exception 'Inventory batch amounts can only be changed by reversing the batch.';
  end if;
  if new.accounting_type='stock_purchase'
    and (tg_op='INSERT' or old.accounting_type is distinct from new.accounting_type)
    and not exists (select 1 from public.inventory_purchase_batches where expense_id=new.id) then
    raise exception 'Record stock purchases in Products & Inventory.';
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
    (id,movement_id,expense_id,unit,packs,units_per_pack,units_per_serving,servings,purchase_cost,production_cost,selling_price,prior_cost_per_serving,has_prior_cost_snapshot)
  values(p_id,movement,expense,unit_name,pack_count,per_pack,per_serving,servings,purchase,extra,serving_price,item.cost_per_serving,true);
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

create function public.void_bazaar_purchase_expense(p_expense uuid,p_reason text) returns void
language plpgsql security definer set search_path='' as $$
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
  insert into public.inventory_movements(product_id,event_id,kind,quantity,delta,stock_after,reason,recorded_by)
  values(item.id,movement.event_id,'purchase_void',batch.servings,-batch.servings,item.stock-batch.servings,btrim(p_reason),auth.uid())
  returning id into reversal;
  update public.inventory_purchase_batches set reversal_movement_id=reversal where id=batch.id;
  update public.expenses set voided_at=clock_timestamp(),void_reason=btrim(p_reason) where id=p_expense and voided_at is null;
  if not found then raise exception 'Expense was already voided.'; end if;
end $$;

revoke all on function public.void_bazaar_purchase_expense(uuid,text) from public,anon,authenticated;
grant execute on function public.void_bazaar_purchase_expense(uuid,text) to authenticated;
notify pgrst,'reload schema';
commit;
