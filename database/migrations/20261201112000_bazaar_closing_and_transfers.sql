begin;

-- Null remains meaningful for general spending and previously shared stock.
alter table public.expenses alter column event_id drop not null;
CREATE OR REPLACE FUNCTION bazaar_private.validate_finance()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare event_status text;
begin
  if tg_op='UPDATE' and old.voided_at is not null then raise exception 'This record has already been voided.'; end if;
  if new.event_id is null then
    if tg_table_name <> 'expenses' then
      raise exception 'Choose a valid bazaar event.';
    end if;
  else
    select status into event_status from public.bazaar_events where id=new.event_id for share;
    if event_status is null or event_status='cancelled' then raise exception 'Choose a valid bazaar event.'; end if;
  end if;
  if tg_table_name='expenses' then
    if tg_op='UPDATE' and new.event_id is distinct from old.event_id then
      raise exception 'Void and record the expense under the correct bazaar.';
    end if;
    if event_status='completed' and exists(select 1 from public.bazaar_events where id=new.event_id and inventory_isolated)
      and new.accounting_type <> 'stock_cost_adjustment' and (tg_op='INSERT' or new.voided_at is null) then
      raise exception 'This bazaar is completed. Use an audited correction for closed records.';
    end if;
    if not exists (select 1 from public.categories where id=new.category_id and kind='expense' and active)
      and (tg_op='INSERT' or new.category_id is distinct from old.category_id) then
      raise exception 'Choose an active expense category.';
    end if;
  end if;
  return new;
end $function$;

alter table public.products add column closing_stock integer check (closing_stock >= 0),
  add column closing_stock_value numeric(24,2) check (closing_stock_value >= 0);
grant select(closing_stock) on public.products to authenticated;

create function public.bazaar_closing_values(p_event uuid) returns table(id text, stock_value numeric)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform bazaar_private.require_member(true);
  return query select p.id::text,p.closing_stock_value from public.products p where p.event_id=p_event;
end $$;

create function bazaar_private.transfer_event_stock(p_request uuid,p_product text,p_event uuid,
  p_quantity integer,p_reason text,p_closing uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
declare source public.products%rowtype; destination public.products%rowtype; source_state text; source_date date; target_date date; cost numeric; outgoing uuid;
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
  if destination.stock > 0 and destination.serving_size is distinct from source.serving_size then
    raise exception 'The source and destination product use different serving sizes.';
  end if;
  if destination.stock::bigint+p_quantity > 2147483647 then raise exception 'The destination would exceed the supported stock range.'; end if;

  update public.products set stock=source.stock-p_quantity where id=source.id;
  insert into public.inventory_movements(product_id,event_id,kind,quantity,delta,stock_after,reason,recorded_by,operation_id)
  values(source.id,source.event_id,'transfer_out',p_quantity,-p_quantity,source.stock-p_quantity,btrim(p_reason),auth.uid(),p_request)
  returning id,allocated_cost into outgoing,cost;

  update public.products set stock=destination.stock+p_quantity,
    serving_size=case when destination.stock=0 then source.serving_size else destination.serving_size end
  where id=destination.id;
  insert into public.inventory_movements(product_id,event_id,from_event_id,kind,quantity,delta,stock_after,reason,recorded_by,
    allocated_cost,related_movement_id)
  values(destination.id,p_event,source.event_id,'transfer_in',p_quantity,p_quantity,destination.stock+p_quantity,
    btrim(p_reason),auth.uid(),cost,outgoing);
end $$;

create function public.transfer_bazaar_inventory(p_request uuid,p_product text,p_event uuid,p_quantity integer,p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform bazaar_private.require_member(true);
  perform pg_advisory_xact_lock(431002);
  perform bazaar_private.transfer_event_stock(p_request,p_product,p_event,p_quantity,p_reason);
end $$;

create function public.complete_date_bazaar(p_event uuid,p_review jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare event public.bazaar_events%rowtype; item public.products%rowtype; choice jsonb; action text;
  quantity integer; reason text; destination uuid;
begin
  perform bazaar_private.require_member(true);
  perform pg_advisory_xact_lock(431002);
  select * into event from public.bazaar_events where id=p_event for update;
  if not found then raise exception 'Bazaar was not found.'; end if;
  if event.status='completed' then return; end if;
  if event.status<>'active' then raise exception 'Only the active bazaar can be completed.'; end if;
  if jsonb_typeof(p_review) is distinct from 'object' then raise exception 'Review the remaining stock first.'; end if;
  if event.inventory_isolated then
    if (select count(*) from jsonb_object_keys(p_review)) <>
       (select count(*) from public.products where event_id=p_event and stock>0) then
      raise exception 'The remaining stock changed. Reopen the review.';
    end if;
    for item in select * from public.products where event_id=p_event and stock>0 order by id for update loop
      choice := p_review->item.id::text;
      if (choice->>'expected')::integer is distinct from item.stock then
        raise exception 'The remaining stock changed. Reopen the review.';
      end if;
      action := choice->>'action';
      if action is null or action not in ('keep','transfer','waste','donation') then
        raise exception 'Choose what to do with the remaining stock.';
      end if;
      if action='keep' then continue; end if;
      quantity := (choice->>'quantity')::integer;
      if quantity is null or quantity not between 1 and item.stock then
        raise exception 'Enter a quantity within the remaining stock.';
      end if;
      reason := nullif(btrim(choice->>'reason'),'');
      if action in ('waste','donation') and reason is null then
        raise exception 'Enter a reason for damaged or donated stock.';
      end if;
      if length(reason)>500 then raise exception 'Use a shorter inventory reason.'; end if;
      if action='transfer' then
        destination := (choice->>'destination')::uuid;
        if not exists(select 1 from public.bazaar_events where id=destination and event_date>event.event_date) then
          raise exception 'Choose a later bazaar.';
        end if;
        perform bazaar_private.transfer_event_stock(gen_random_uuid(),item.id::text,destination,quantity,
          coalesce(reason,'Transferred during bazaar completion'),p_event);
      else
        update public.products set stock=item.stock-quantity where id=item.id;
        insert into public.inventory_movements(product_id,event_id,kind,quantity,delta,stock_after,reason,recorded_by)
        values(item.id,p_event,action,quantity,-quantity,item.stock-quantity,reason,auth.uid());
      end if;
    end loop;
    update public.products set closing_stock=stock,closing_stock_value=stock_value where event_id=p_event;
  end if;
  update public.bazaar_events set completed_by=auth.uid(),status='completed',closed_at=clock_timestamp()
    where id=p_event;
end $$;

-- Old clients still use the transition RPC. Date-based closure needs a stock review.
create function bazaar_private.guard_date_completion() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.inventory_isolated and old.status='active' and new.status='completed' and new.completed_by is null then
    raise exception 'Review the remaining inventory before completing this bazaar.';
  end if;
  return new;
end $$;
create trigger bazaar_review_before_completion before update of status on public.bazaar_events
for each row execute function bazaar_private.guard_date_completion();

revoke all on function bazaar_private.transfer_event_stock(uuid,text,uuid,integer,text,uuid),bazaar_private.guard_date_completion()
  from public,anon,authenticated;
revoke all on function public.bazaar_closing_values(uuid),public.transfer_bazaar_inventory(uuid,text,uuid,integer,text),
  public.complete_date_bazaar(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.bazaar_closing_values(uuid),public.transfer_bazaar_inventory(uuid,text,uuid,integer,text),
  public.complete_date_bazaar(uuid,jsonb) to authenticated;

CREATE OR REPLACE FUNCTION public.void_bazaar_order(p_sale uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare sale public.sales%rowtype; item record; stock_now integer; stamp timestamptz := clock_timestamp();
begin
  perform bazaar_private.require_member(true);
  if nullif(btrim(p_reason),'') is null then raise exception 'Enter a reason for voiding the order.'; end if;
  perform pg_advisory_xact_lock_shared(431002);
  select * into sale from public.sales where id=p_sale for update;
  if not found then raise exception 'Order was not found.'; end if;
  if sale.voided_at is not null then return; end if;
  for item in
    select p.id, i.quantity from public.sale_items i join public.products p on p.id=i.product_id
    where i.sale_id=p_sale order by p.id for update of p
  loop
    update public.products set stock=stock+item.quantity where id=item.id returning stock into stock_now;
    insert into public.inventory_movements(product_id,event_id,sale_id,kind,quantity,delta,stock_after,reason,recorded_by)
    values(item.id,sale.event_id,p_sale,'restore',item.quantity,item.quantity,stock_now,btrim(p_reason),auth.uid());
  end loop;
  insert into public.payments(sale_id,event_id,collection_event_id,amount,method,reference,paid_at,recorded_by)
  select p_sale,sale.event_id,bazaar_private.collection_event(stamp),-sum(amount),method,btrim(p_reason),stamp,auth.uid()
  from public.payments where sale_id=p_sale group by method having sum(amount)>0;
  update public.sales set voided_at=stamp,void_reason=btrim(p_reason),amount_paid=0 where id=p_sale;
end $function$;

notify pgrst,'reload schema';
commit;
