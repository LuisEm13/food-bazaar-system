begin;

alter table public.previous_bazaar_summaries
  add column available_cash numeric(14,2) check (available_cash>=0),
  add column available_gcash numeric(14,2) check (available_gcash>=0);
grant insert(available_cash,available_gcash),update(available_cash,available_gcash)
  on public.previous_bazaar_summaries to authenticated;

alter table public.capital_contributions
  drop constraint bazaar_capital_transfer_fields,
  add column source_previous_id uuid references public.previous_bazaar_summaries(id),
  add constraint bazaar_capital_transfer_fields check (
    (kind='transfer' and source_funding is not null and (
       (source_event_id is not null and source_event_id<>event_id and source_previous_id is null)
       or (source_event_id is null and source_previous_id is not null and source_funding='capital')
    ))
    or (kind<>'transfer' and source_event_id is null and source_previous_id is null and source_funding is null)
  );
grant insert(source_previous_id),update(source_previous_id) on public.capital_contributions to authenticated;
create index bazaar_capital_imported_source on public.capital_contributions(source_previous_id) where source_previous_id is not null;

create or replace function bazaar_private.validate_capital_movement() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  origin uuid;
  source_status text;
  source_date date;
  capital_balance numeric;
  sales_balance numeric;
  cash_balance numeric;
  used_imported numeric;
begin
  perform pg_advisory_xact_lock(431007);
  if new.voided_at is not null or new.kind not in ('transfer','return') then return new; end if;
  if new.kind='transfer' and new.source_previous_id is not null then
    select event_date,case when new.method='Cash' then available_cash else available_gcash end
    into source_date,cash_balance from public.previous_bazaar_summaries where id=new.source_previous_id;
    if cash_balance is null or source_date>new.record_date then
      raise exception 'Record the available funds and date in Previous Bazaars before transferring.';
    end if;
    select coalesce(sum(amount),0) into used_imported from public.capital_contributions
    where source_previous_id=new.source_previous_id and method=new.method and voided_at is null and id<>new.id;
    if new.amount>cash_balance-used_imported then
      raise exception 'The transfer exceeds the imported bazaar funds still available.';
    end if;
    return new;
  end if;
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

create function bazaar_private.protect_previous_balances() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(431007);
  if exists (
    select 1 from public.capital_contributions
    where source_previous_id=new.id and voided_at is null
    group by method
    having sum(amount) > coalesce(case when method='Cash' then new.available_cash else new.available_gcash end,0)
      or min(record_date)<new.event_date
  ) then
    raise exception 'The available funds or date would conflict with an existing transfer.';
  end if;
  return new;
end $$;
create trigger bazaar_protect_previous_balances before update on public.previous_bazaar_summaries
for each row execute function bazaar_private.protect_previous_balances();
revoke all on function bazaar_private.protect_previous_balances() from public,anon,authenticated;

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
    select method,kind,amount,event_id,source_event_id,source_previous_id,source_funding from public.capital_contributions
    where voided_at is null and (p_event is null or event_id=p_event or source_event_id=p_event)
    and (p_from is null or record_date>=p_from) and (p_to is null or record_date<=p_to)
  ), valid_expenses as (
    select method,amount,accounting_type,funding_source from public.expenses where voided_at is null and (p_event is null or event_id=p_event)
    and (p_from is null or record_date>=p_from) and (p_to is null or record_date<=p_to)
  ), capital_totals as (
    select
      coalesce(sum(amount) filter (where kind in ('initial','additional')),0) as external_capital,
      coalesce(sum(amount) filter (where kind='transfer'
        and (event_id=p_event or (p_event is null and (source_funding='sales' or source_previous_id is not null)))),0) as transfers_in,
      coalesce(sum(amount) filter (where kind='transfer' and source_event_id=p_event),0) as transfers_out,
      coalesce(sum(amount) filter (where kind='transfer' and source_event_id=p_event and source_funding='capital'),0) as capital_transfers_out,
      coalesce(sum(amount) filter (where kind='return'),0) as capital_returns,
      coalesce(sum(case when kind='return' or source_event_id=p_event then -amount
        when kind<>'transfer' or event_id=p_event or (p_event is null and source_previous_id is not null) then amount else 0 end) filter (where method='Cash'),0) as capital_cash,
      coalesce(sum(case when kind='return' or source_event_id=p_event then -amount
        when kind<>'transfer' or event_id=p_event or (p_event is null and source_previous_id is not null) then amount else 0 end) filter (where method='GCash'),0) as capital_gcash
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
