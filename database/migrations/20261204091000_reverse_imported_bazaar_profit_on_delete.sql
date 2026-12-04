begin;

alter table public.bazaar_funds_adjustments
  add column reversed_deposit_id uuid references public.bazaar_available_funds_ledger(id);
create unique index bazaar_reverse_imported_deposit_once on public.bazaar_funds_adjustments(reversed_deposit_id)
  where reversed_deposit_id is not null;

create or replace function public.bazaar_unallocated_funds() returns numeric
language plpgsql stable security definer set search_path='' as $$
begin
  perform bazaar_private.require_member(true);
  return (select coalesce(sum(amount),0) from public.bazaar_available_funds_ledger)
    + (select coalesce(sum(cash_delta+gcash_delta),0) from public.bazaar_funds_adjustments where reversed_deposit_id is not null);
end $$;

create or replace function public.delete_previous_bazaar(p_previous uuid) returns void
language plpgsql security definer set search_path='' as $$
declare previous public.previous_bazaar_summaries%rowtype;
begin
  perform bazaar_private.require_member(true);

  select * into previous from public.previous_bazaar_summaries where id=p_previous for no key update;
  if not found then return; end if;
  perform pg_advisory_xact_lock(431007);

  if exists (select 1 from public.capital_contributions where source_previous_id=p_previous) then
    raise exception 'This previous bazaar is linked to a capital transfer and cannot be deleted.';
  end if;

  insert into public.bazaar_funds_adjustments(id,kind,cash_delta,gcash_delta,record_date,reason,recorded_by,reversed_deposit_id)
  select gen_random_uuid(),'adjustment',
    case when deposit.payment_method='Cash' then -deposit.amount else 0 end,
    case when deposit.payment_method='GCash' then -deposit.amount else 0 end,
    (now() at time zone 'Asia/Manila')::date,'Reversed imported bazaar profit for ' || previous.event_date,
    auth.uid(),deposit.id
  from public.bazaar_available_funds_ledger deposit where deposit.previous_bazaar_id=p_previous;

  update public.bazaar_available_funds_ledger set previous_bazaar_id=null where previous_bazaar_id=p_previous;
  delete from public.previous_bazaar_summaries where id=p_previous;
  insert into public.audit_logs(actor_id,table_name,record_id,action,before_values)
    values(auth.uid(),'previous_bazaar_summaries',p_previous::text,'DELETE',to_jsonb(previous));
end $$;

notify pgrst,'reload schema';
commit;
