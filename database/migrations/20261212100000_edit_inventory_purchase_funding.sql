begin;

create or replace function bazaar_private.guard_purchase_expense() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and exists (select 1 from public.inventory_purchase_batches where expense_id=old.id) then
    if (to_jsonb(new)-array['funding_source','advance_contributor','advance_notes','updated_at'])
      is distinct from (to_jsonb(old)-array['funding_source','advance_contributor','advance_notes','updated_at'])
      and not (
        old.voided_at is null and new.voided_at is not null
        and exists (select 1 from public.inventory_purchase_batches where expense_id=old.id and reversal_movement_id is not null)
        and (to_jsonb(new)-array['voided_at','void_reason','updated_at'])=(to_jsonb(old)-array['voided_at','void_reason','updated_at'])
      ) then
      raise exception 'Inventory batch amounts can only be changed by reversing the batch.';
    end if;
  end if;
  if new.accounting_type='stock_purchase'
    and (tg_op='INSERT' or old.accounting_type is distinct from new.accounting_type)
    and not exists (select 1 from public.inventory_purchase_batches where expense_id=new.id) then
    raise exception 'Record stock purchases in Products & Inventory.';
  end if;
  return new;
end $$;

create function public.save_bazaar_product_with_purchase_funding(p_values jsonb,p_product text,p_funding jsonb) returns text
language plpgsql security definer set search_path='' as $$
declare
  saved_product text;
  expense public.expenses%rowtype;
  funding_batch uuid := (p_funding->>'batch')::uuid;
  source text := p_funding->>'source';
  contributor text := nullif(btrim(p_funding->>'contributor'),'');
  notes text := nullif(btrim(p_funding->>'notes'),'');
begin
  perform bazaar_private.require_member(true);
  if p_product is null or funding_batch is null then raise exception 'Choose a recorded purchase batch for this product.'; end if;
  if source is null or source not in ('capital','sales','personal') then raise exception 'Choose a valid funding source.'; end if;
  if source='personal' and contributor is null then raise exception 'Enter the name of the person who advanced funds.'; end if;

  saved_product := public.save_bazaar_catalog_product(p_values,p_product,null,null);
  select e.* into expense from public.inventory_purchase_batches b
    join public.inventory_movements m on m.id=b.movement_id
    join public.expenses e on e.id=b.expense_id
  where b.id=funding_batch and m.product_id::text=saved_product
    and b.reversal_movement_id is null and e.voided_at is null
  for update of e;
  if not found then raise exception 'Choose a recorded purchase batch for this product.'; end if;
  if expense.event_id is not null and not exists (select 1 from public.bazaar_events
      where id=expense.event_id and status in ('active','upcoming')) then
    raise exception 'This bazaar is completed. Use an audited correction for closed records.';
  end if;
  if source='personal' and expense.event_id is null then raise exception 'Choose a valid bazaar event.'; end if;

  update public.expenses set funding_source=source,
    advance_contributor=case when source='personal' then contributor end,
    advance_notes=case when source='personal' then notes end
  where id=expense.id and (funding_source,advance_contributor,advance_notes) is distinct from
    (source,case when source='personal' then contributor end,case when source='personal' then notes end);
  return saved_product;
end $$;

revoke all on function public.save_bazaar_product_with_purchase_funding(jsonb,text,jsonb) from public,anon,authenticated;
grant execute on function public.save_bazaar_product_with_purchase_funding(jsonb,text,jsonb) to authenticated;

commit;
