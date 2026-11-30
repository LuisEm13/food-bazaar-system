begin;

alter table public.expenses add column funding_source text
  check (funding_source in ('capital','sales'));

create or replace function bazaar_private.guard_purchase_expense() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and exists (select 1 from public.inventory_purchase_batches where expense_id=old.id)
    and (to_jsonb(new)-'funding_source'-'updated_at') is distinct from (to_jsonb(old)-'funding_source'-'updated_at') then
    raise exception 'This expense is linked to an inventory purchase batch. Only its funding source can be changed here.';
  end if;
  if new.accounting_type='stock_purchase'
    and (tg_op='INSERT' or old.accounting_type is distinct from new.accounting_type)
    and not exists (select 1 from public.inventory_purchase_batches where expense_id=new.id) then
    raise exception 'Record stock purchases in Products & Inventory.';
  end if;
  return new;
end $$;

update public.expenses e set funding_source='capital'
where e.funding_source is null and e.voided_at is null and exists (
  select 1 from public.inventory_purchase_batches b where b.expense_id=e.id
);
grant insert(funding_source),update(funding_source) on public.expenses to authenticated;

alter table public.capital_contributions
  drop constraint capital_contributions_kind_check,
  add constraint capital_contributions_kind_check check (kind in ('initial','additional','transfer','return')),
  add column source_event_id uuid references public.bazaar_events(id),
  add column source_funding text check (source_funding in ('capital','sales')),
  add constraint bazaar_capital_transfer_fields check (
    (kind='transfer' and source_event_id is not null and source_event_id<>event_id and source_funding is not null)
    or (kind<>'transfer' and source_event_id is null and source_funding is null)
  );
grant insert(source_event_id,source_funding),update(source_event_id,source_funding) on public.capital_contributions to authenticated;
create index bazaar_capital_source_event on public.capital_contributions(source_event_id,record_date) where kind='transfer';

create function bazaar_private.set_batch_funding() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(431007);
  if tg_op='INSERT' and new.accounting_type='stock_purchase' and new.funding_source is null
    and exists (select 1 from public.inventory_purchase_batches where expense_id=new.id)
  then new.funding_source := 'capital'; end if;
  return new;
end $$;
create trigger bazaar_set_batch_funding before insert or update on public.expenses
for each row execute function bazaar_private.set_batch_funding();

create function bazaar_private.lock_funding_payment() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(431007);
  return new;
end $$;
create trigger bazaar_lock_funding_payment before insert or update on public.payments
for each row execute function bazaar_private.lock_funding_payment();

create function bazaar_private.validate_capital_movement() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  origin uuid;
  source_status text;
  source_date date;
  capital_balance numeric;
  sales_balance numeric;
  cash_balance numeric;
begin
  perform pg_advisory_xact_lock(431007);
  if new.voided_at is not null or new.kind not in ('transfer','return') then return new; end if;
  origin := case when new.kind='transfer' then new.source_event_id else new.event_id end;
  if new.kind='transfer' then
    select status,event_date into source_status,source_date from public.bazaar_events where id=origin;
    if source_status is distinct from 'completed' or source_date>new.record_date then
      raise exception 'Choose a completed source bazaar dated on or before the transfer.';
    end if;
  end if;
  with funds as (
    select coalesce(sum(case
      when event_id=origin and kind in ('initial','additional','transfer') then amount
      when event_id=origin and kind='return' then -amount
      when source_event_id=origin and source_funding='capital' then -amount else 0 end),0) as capital,
    coalesce(sum(amount) filter (where source_event_id=origin and source_funding='sales'),0) as sales_used,
    coalesce(sum(case when source_event_id=origin or kind='return' then -amount else amount end),0) as net
    from public.capital_contributions
    where (event_id=origin or source_event_id=origin) and method=new.method
      and voided_at is null and id<>new.id and record_date<=new.record_date
  ), spending as (
    select coalesce(sum(amount),0) as total,
      coalesce(sum(amount) filter (where funding_source='capital'),0) as capital,
      coalesce(sum(amount) filter (where funding_source='sales'),0) as sales
    from public.expenses where event_id=origin and method=new.method
      and voided_at is null and record_date<=new.record_date
  ), collections as (
    select coalesce(sum(amount),0) as total from public.payments
    where collection_event_id=origin and method=new.method
      and paid_at < (new.record_date+1)::timestamp at time zone 'Asia/Manila'
  )
  select f.capital-s.capital,c.total-s.sales-f.sales_used,f.net+c.total-s.total
  into capital_balance,sales_balance,cash_balance from funds f cross join spending s cross join collections c;
  if new.amount>cash_balance or (new.source_funding='sales' and new.amount>sales_balance)
      or ((new.kind='return' or new.source_funding='capital') and new.amount>capital_balance) then
    raise exception 'The source bazaar has insufficient funds for this payment method and funding source.';
  end if;
  return new;
end $$;
create trigger bazaar_validate_capital_movement before insert or update on public.capital_contributions
for each row execute function bazaar_private.validate_capital_movement();

revoke all on function bazaar_private.set_batch_funding(),bazaar_private.lock_funding_payment(),
  bazaar_private.validate_capital_movement() from public,anon,authenticated;
create or replace function public.bazaar_financial_summary(p_event uuid default null,p_from date default null,p_to date default null,p_collection_event boolean default false)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare output jsonb;
begin
  perform bazaar_private.require_member(true);
  if p_from > p_to then raise exception 'The end date must follow the start date.'; end if;
  with valid_sales as (
    select id,total,balance from public.sales where voided_at is null and (p_event is null or event_id=p_event)
    and (p_from is null or created_at >= p_from::timestamp at time zone 'Asia/Manila')
    and (p_to is null or created_at < (p_to+1)::timestamp at time zone 'Asia/Manila')
  ), valid_items as (
    select i.quantity,i.unit_cost from public.sale_items i join valid_sales s on i.sale_id=s.id
  ), valid_payments as (
    select method,amount from public.payments where
    (p_event is null or (case when p_collection_event then collection_event_id else event_id end)=p_event)
    and (p_from is null or paid_at >= p_from::timestamp at time zone 'Asia/Manila')
    and (p_to is null or paid_at < (p_to+1)::timestamp at time zone 'Asia/Manila')
  ), valid_capital as (
    select method,kind,amount,event_id,source_event_id,source_funding from public.capital_contributions
    where voided_at is null and (p_event is null or event_id=p_event or source_event_id=p_event)
    and (p_from is null or record_date>=p_from) and (p_to is null or record_date<=p_to)
  ), valid_expenses as (
    select method,amount,accounting_type,funding_source from public.expenses where voided_at is null and (p_event is null or event_id=p_event)
    and (p_from is null or record_date>=p_from) and (p_to is null or record_date<=p_to)
  ), capital_totals as (
    select
      coalesce(sum(amount) filter (where kind in ('initial','additional')),0) as external_capital,
      coalesce(sum(amount) filter (where kind='transfer'
        and (event_id=p_event or (p_event is null and source_funding='sales'))),0) as transfers_in,
      coalesce(sum(amount) filter (where kind='transfer' and source_event_id=p_event),0) as transfers_out,
      coalesce(sum(amount) filter (where kind='transfer' and source_event_id=p_event and source_funding='capital'),0) as capital_transfers_out,
      coalesce(sum(amount) filter (where kind='return'),0) as capital_returns,
      coalesce(sum(case when kind='return' or source_event_id=p_event then -amount
        when kind<>'transfer' or event_id=p_event then amount else 0 end) filter (where method='Cash'),0) as capital_cash,
      coalesce(sum(case when kind='return' or source_event_id=p_event then -amount
        when kind<>'transfer' or event_id=p_event then amount else 0 end) filter (where method='GCash'),0) as capital_gcash
    from valid_capital
  ), aggregates as (
    select (select coalesce(sum(total),0) from valid_sales) as sales,
    (select count(*) from valid_sales) as orders, (select coalesce(sum(balance),0) from valid_sales) as unpaid,
    (select coalesce(sum(quantity),0) from valid_items) as items,
    not exists(select 1 from valid_items where unit_cost is null) as complete_cost,
    (select coalesce(sum(quantity*unit_cost),0) from valid_items) as cost,
    (external_capital+transfers_in) as capital, external_capital, transfers_in, transfers_out, capital_transfers_out, capital_returns,
    (select coalesce(sum(amount),0) from valid_expenses where funding_source='capital') as capital_expenses,
    (select coalesce(sum(amount),0) from valid_expenses where funding_source is null) as unassigned_expenses,
    (select coalesce(sum(amount),0) from valid_payments) as collected,
    (select coalesce(sum(amount),0) from valid_expenses) as expenses,
    (select coalesce(sum(amount),0) from valid_expenses where accounting_type='operating') as operating,
    capital_cash +
    (select coalesce(sum(amount),0) from valid_payments where method='Cash') -
    (select coalesce(sum(amount),0) from valid_expenses where method='Cash') as cash,
    capital_gcash +
    (select coalesce(sum(amount),0) from valid_payments where method='GCash') -
    (select coalesce(sum(amount),0) from valid_expenses where method='GCash') as gcash
    from capital_totals
  )
  select to_jsonb(a) || jsonb_build_object('available',cash+gcash,
    'remaining_capital',capital-capital_expenses-capital_returns-capital_transfers_out,
    'gross',case when complete_cost then sales-cost end,
    'profit',case when complete_cost then sales-cost-operating end)
  into output from aggregates a;
  return output;
end $$;

notify pgrst,'reload schema';
commit;
