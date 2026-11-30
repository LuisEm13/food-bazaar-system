begin;

create function bazaar_private.require_inventory_purchase_entry() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.accounting_type='operating'
     and (tg_op='INSERT' or (old.category_id,old.accounting_type) is distinct from (new.category_id,new.accounting_type))
     and exists (select 1 from public.categories where id=new.category_id and kind='expense'
                 and lower(btrim(name))='inventory purchases') then
    raise exception 'Record inventory purchase costs in Products & Inventory.';
  end if;
  return new;
end $$;
create trigger bazaar_require_inventory_purchase_entry before insert or update on public.expenses
for each row execute function bazaar_private.require_inventory_purchase_entry();
revoke all on function bazaar_private.require_inventory_purchase_entry() from public,anon,authenticated;

commit;
