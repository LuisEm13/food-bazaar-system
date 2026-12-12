begin;

create function public.delete_bazaar_product(p_product text) returns void
language plpgsql security definer set search_path='' as $$
declare
  item public.products%rowtype;
  linked_message constant text := 'This product has stock or linked records. Deactivate it to hide it from ordering.';
begin
  perform bazaar_private.require_member(true);
  perform pg_advisory_xact_lock_shared(431002);
  select * into item from public.products
  where id=(jsonb_populate_record(null::public.products,jsonb_build_object('id',p_product))).id
  for update;
  if not found then return; end if;

  if item.event_id is not null then
    perform 1 from public.bazaar_events where id=item.event_id and status in ('active','upcoming') for share;
    if not found then raise exception 'This bazaar is closed to catalog changes.'; end if;
  end if;

  if item.stock<>0 or item.loose_pieces<>0 or coalesce(item.stock_value,0)<>0
    or exists (select 1 from public.inventory_movements m where m.product_id=item.id and not (
      m.kind='opening' and m.event_id is null and m.quantity=0 and m.delta=0 and m.reason='Product created'
    )) or exists (select 1 from public.bazaar_product_profit_shares s where s.product_id=item.id) then
    raise exception '%',linked_message;
  end if;

  -- A newly created shared product has a zero-quantity opening marker.
  delete from public.inventory_movements where product_id=item.id
    and kind='opening' and event_id is null and quantity=0 and delta=0 and reason='Product created';
  delete from public.products where id=item.id;
  insert into public.audit_logs(actor_id,table_name,record_id,action,before_values)
  values(auth.uid(),'products',item.id::text,'DELETE',to_jsonb(item));
exception when foreign_key_violation then
  raise exception '%',linked_message;
end $$;

revoke all on function public.delete_bazaar_product(text) from public,anon,authenticated;
grant execute on function public.delete_bazaar_product(text) to authenticated;
notify pgrst, 'reload schema';

commit;
