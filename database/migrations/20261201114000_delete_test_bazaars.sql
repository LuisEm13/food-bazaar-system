begin;

create or replace function bazaar_private.protect_opening_return() returns trigger
language plpgsql set search_path='' as $$
begin
  if tg_op='DELETE' and old.event_id::text=current_setting('bazaar.deleting_test_event',true)
    and bazaar_private.admin() then
    return old;
  end if;
  raise exception 'An automatic opening balance return cannot be edited or voided.';
end $$;

create function public.delete_test_bazaar(p_event uuid) returns void
language plpgsql security definer set search_path='' as $$
declare
  isolated boolean;
begin
  perform bazaar_private.require_member(true);
  if p_event is null then raise exception 'Choose a bazaar to delete.'; end if;

  -- Freeze event writes while the cross-event checks and deletes run.
  lock table public.bazaar_events, public.bazaar_available_funds_ledger, public.bazaar_opening_funds,
    public.bazaar_reimbursement_payments, public.capital_contributions, public.expenses,
    public.inventory_movements, public.inventory_purchase_batches, public.payments,
    public.products, public.sale_items, public.sales in share row exclusive mode nowait;
  select e.inventory_isolated into isolated from public.bazaar_events e where e.id=p_event;
  if not found then return; end if;
  if not isolated then raise exception 'Only bazaars with their own event inventory can be deleted for testing.'; end if;

  if exists (
    select 1 from public.payments p join public.sales s on s.id=p.sale_id
    where (s.event_id=p_event or p.event_id=p_event or p.collection_event_id=p_event)
      and (s.event_id is distinct from p_event or p.event_id is distinct from p_event
        or (p.collection_event_id is not null and p.collection_event_id<>p_event))
  ) then raise exception 'This bazaar has a payment linked to another bazaar and cannot be deleted.'; end if;

  if exists (
    select 1 from public.capital_contributions c
    left join public.bazaar_available_funds_ledger f on f.id=c.opening_return_ledger_id
    where (c.source_event_id=p_event and c.event_id is distinct from p_event)
      or (c.event_id=p_event and (c.source_previous_id is not null
        or (c.source_event_id is not null and c.source_event_id<>p_event)))
      or (f.id is not null and (c.event_id=p_event or f.event_id=p_event)
        and c.event_id is distinct from f.event_id)
  ) then raise exception 'This bazaar has a cash allocation linked to another bazaar and cannot be deleted.'; end if;

  if exists (
    select 1 from public.inventory_movements m join public.products p on p.id=m.product_id
    left join public.inventory_movements partner on partner.id=m.related_movement_id
    left join public.sales s on s.id=m.sale_id
    where (m.event_id=p_event or m.from_event_id=p_event or p.event_id=p_event or partner.event_id=p_event or s.event_id=p_event)
      and (m.event_id is distinct from p_event or p.event_id is distinct from p_event
        or (m.from_event_id is not null and m.from_event_id<>p_event)
        or (partner.id is not null and partner.event_id is distinct from p_event)
        or (s.id is not null and s.event_id is distinct from p_event))
  ) or exists (
    select 1 from public.sale_items i join public.sales s on s.id=i.sale_id
    left join public.products p on p.id=i.product_id
    where (s.event_id=p_event or p.event_id=p_event) and s.event_id is distinct from p.event_id
  ) then raise exception 'This bazaar has stock linked to another bazaar or shared inventory and cannot be deleted.'; end if;

  if exists (
    select 1 from public.expenses e
    left join public.expenses original on original.id=e.purchase_origin_id
    left join public.products p on p.id=e.purchase_product_id
    where ((e.event_id=p_event or original.event_id=p_event) and original.id is not null
      and e.event_id is distinct from original.event_id)
      or ((e.event_id=p_event or p.event_id=p_event) and p.id is not null
      and e.event_id is distinct from p.event_id)
  ) or exists (
    select 1 from public.inventory_purchase_batches b join public.inventory_movements m on m.id=b.movement_id
    left join public.expenses e on e.id=b.expense_id
    left join public.inventory_movements reversal on reversal.id=b.reversal_movement_id
    where (m.event_id=p_event or e.event_id=p_event or reversal.event_id=p_event)
      and (m.event_id is distinct from p_event or (e.id is not null and e.event_id is distinct from p_event)
        or (reversal.id is not null and reversal.event_id is distinct from p_event))
  ) then raise exception 'This bazaar has a purchase linked to another bazaar and cannot be deleted.'; end if;

  with scoped_records(table_name,record_id) as (
    select 'bazaar_events', p_event::text
    union all select 'sales',id::text from public.sales where event_id=p_event
    union all select 'sale_items',i.id::text from public.sale_items i join public.sales s on s.id=i.sale_id where s.event_id=p_event
    union all select 'payments',id::text from public.payments where event_id=p_event
    union all select 'products',id::text from public.products where event_id=p_event
    union all select 'expenses',id::text from public.expenses where event_id=p_event
    union all select 'bazaar_reimbursement_payments',r.id::text from public.bazaar_reimbursement_payments r join public.expenses e on e.id=r.expense_id where e.event_id=p_event
    union all select 'inventory_movements',id::text from public.inventory_movements where event_id=p_event
    union all select 'inventory_purchase_batches',b.id::text from public.inventory_purchase_batches b join public.inventory_movements m on m.id=b.movement_id where m.event_id=p_event
    union all select 'capital_contributions',id::text from public.capital_contributions where event_id=p_event
    union all select 'bazaar_opening_funds',id::text from public.bazaar_opening_funds where event_id=p_event
    union all select 'bazaar_available_funds_ledger',id::text from public.bazaar_available_funds_ledger where event_id=p_event
  ) delete from public.audit_logs a using scoped_records r where a.table_name=r.table_name and a.record_id=r.record_id;

  delete from public.bazaar_reimbursement_payments r using public.expenses e where r.expense_id=e.id and e.event_id=p_event;
  delete from public.payments where event_id=p_event;
  delete from public.sale_items i using public.sales s where i.sale_id=s.id and s.event_id=p_event;
  delete from public.inventory_purchase_batches b using public.inventory_movements m where b.movement_id=m.id and m.event_id=p_event;
  delete from public.inventory_movements where event_id=p_event;
  delete from public.expenses where event_id=p_event;
  perform set_config('bazaar.deleting_test_event',p_event::text,true);
  delete from public.capital_contributions where event_id=p_event;
  perform set_config('bazaar.deleting_test_event','',true);
  delete from public.bazaar_opening_funds where event_id=p_event;
  delete from public.bazaar_available_funds_ledger where event_id=p_event;
  delete from public.sales where event_id=p_event;
  delete from public.products where event_id=p_event;
  delete from public.bazaar_events where id=p_event;

  insert into public.audit_logs(actor_id,table_name,record_id,action)
  values(auth.uid(),'bazaar_events',p_event::text,'DELETE');
exception when lock_not_available then
  raise exception 'Bazaar records are being updated. Try deleting again in a moment.';
end $$;

revoke all on function public.delete_test_bazaar(uuid) from public,anon,authenticated;
grant execute on function public.delete_test_bazaar(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
