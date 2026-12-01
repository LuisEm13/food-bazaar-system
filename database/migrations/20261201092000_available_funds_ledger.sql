begin;

-- Keep the existing balance as the starting point for the unallocated funds ledger.
select pg_advisory_xact_lock(431007);

create table public.bazaar_available_funds_ledger (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('starting','deposit','opening','profit')),
  amount numeric(18,2) not null,
  event_id uuid references public.bazaar_events(id),
  recorded_by uuid references public.profiles(id),
  created_at timestamptz not null default clock_timestamp(),
  unique (event_id,kind),
  check (
    (kind='starting' and event_id is null and recorded_by is null) or
    (kind='deposit' and event_id is null and recorded_by is not null and amount>0) or
    (kind='opening' and event_id is not null and recorded_by is not null and amount<=0) or
    (kind='profit' and event_id is not null and recorded_by is not null and amount>0)
  )
);

create unique index bazaar_available_funds_start_once
  on public.bazaar_available_funds_ledger(kind) where kind='starting';

alter table public.bazaar_available_funds_ledger enable row level security;
revoke all on public.bazaar_available_funds_ledger from public,anon,authenticated;
grant select on public.bazaar_available_funds_ledger to authenticated;
create policy bazaar_available_funds_ledger_read on public.bazaar_available_funds_ledger
  for select to authenticated using ((select bazaar_private.admin()));

with basis as (
  select (now() at time zone 'Asia/Manila')::date as through,
    opening.id,opening.effective_date,coalesce(opening.cash+opening.gcash,0) as initial
  from (select 1) as anchor
  left join public.bazaar_opening_funds opening on opening.event_id is null
), movements as (
  select case when c.kind='return' then -c.amount else c.amount end as amount
  from public.capital_contributions c cross join basis b
  where c.voided_at is null
    and (c.kind in ('initial','additional','return') or (b.id is null and c.source_previous_id is not null))
    and (b.id is null or c.record_date>b.effective_date) and c.record_date<=b.through
  union all
  select p.amount from public.payments p cross join basis b
  where (b.id is null or p.paid_at>=((b.effective_date+1)::timestamp at time zone 'Asia/Manila'))
    and p.paid_at<((b.through+1)::timestamp at time zone 'Asia/Manila')
  union all
  select -e.amount from public.expenses e cross join basis b
  where e.voided_at is null and e.funding_source is distinct from 'personal'
    and (b.id is null or e.record_date>b.effective_date) and e.record_date<=b.through
  union all
  select -p.amount from public.bazaar_reimbursement_payments p cross join basis b
  where (b.id is null or p.payment_date>b.effective_date) and p.payment_date<=b.through
  union all
  select a.cash_delta+a.gcash_delta from public.bazaar_funds_adjustments a cross join basis b
  where a.record_date>=b.effective_date and a.record_date<=b.through
)
insert into public.bazaar_available_funds_ledger(kind,amount)
select 'starting', case when effective_date<=through then initial else 0 end
  + coalesce((select sum(amount) from movements),0)
from basis;

create trigger bazaar_audit after insert on public.bazaar_available_funds_ledger
  for each row execute function bazaar_private.audit();

create function public.bazaar_unallocated_funds() returns numeric
language plpgsql stable security definer set search_path='' as $$
begin
  perform bazaar_private.require_member(true);
  return (select coalesce(sum(amount),0) from public.bazaar_available_funds_ledger);
end $$;

create function public.add_bazaar_available_funds(p_id uuid,p_amount numeric) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform bazaar_private.require_member(true);
  if p_id is null or p_amount is null or p_amount not between 0.01 and 999999999999.99 or scale(p_amount)>2 then
    raise exception 'Enter a valid positive amount.';
  end if;
  perform pg_advisory_xact_lock(431007);
  if exists (select 1 from public.bazaar_available_funds_ledger where id=p_id) then
    if exists (
      select 1 from public.bazaar_available_funds_ledger
      where id=p_id and kind='deposit' and amount=p_amount and recorded_by=auth.uid()
    ) then return; end if;
    raise exception 'A different funds deposit already uses this request.';
  end if;
  insert into public.bazaar_available_funds_ledger(id,kind,amount,recorded_by)
  values(p_id,'deposit',p_amount,auth.uid());
end $$;

create function bazaar_private.debit_available_opening_funds() returns trigger
language plpgsql security definer set search_path='' as $$
declare allocation numeric := new.cash+new.gcash;
begin
  perform pg_advisory_xact_lock(431007);
  if allocation>0 and allocation>public.bazaar_unallocated_funds() then
    raise exception 'Opening balance exceeds Available Funds. Add funds or enter a smaller amount.';
  end if;
  insert into public.bazaar_available_funds_ledger(kind,amount,event_id,recorded_by)
  values('opening',-allocation,new.event_id,new.recorded_by);
  return new;
end $$;

create trigger bazaar_debit_available_opening_funds
  after insert on public.bazaar_opening_funds
  for each row when (new.event_id is not null)
  execute function bazaar_private.debit_available_opening_funds();

create function public.bazaar_profit_deposit_status(p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  bazaar public.bazaar_events%rowtype;
  started_tracking timestamptz;
  profit numeric;
begin
  perform bazaar_private.require_member(true);
  select * into bazaar from public.bazaar_events where id=p_event_id;
  if not found or bazaar.status<>'completed' then
    return jsonb_build_object('status','not_completed');
  end if;

  select amount into profit from public.bazaar_available_funds_ledger
    where event_id=p_event_id and kind='profit';
  if found then return jsonb_build_object('status','deposited','amount',profit); end if;

  select created_at into started_tracking from public.bazaar_available_funds_ledger where kind='starting';
  if bazaar.closed_at is null or bazaar.closed_at<started_tracking
    or (coalesce(bazaar.started_at,'-infinity'::timestamptz)<started_tracking and not exists (
      select 1 from public.bazaar_available_funds_ledger where event_id=p_event_id and kind='opening'
    )) then
    return jsonb_build_object('status','historical');
  end if;

  profit := (public.bazaar_financial_summary(p_event_id,null,null,false)->>'profit')::numeric;
  if profit is null then return jsonb_build_object('status','unavailable'); end if;
  if profit<=0 then return jsonb_build_object('status','non_positive','amount',profit); end if;
  return jsonb_build_object('status','ready','amount',profit);
end $$;

create function public.deposit_bazaar_net_profit(p_event_id uuid,p_expected_amount numeric) returns void
language plpgsql security definer set search_path='' as $$
declare quote jsonb; profit numeric;
begin
  perform bazaar_private.require_member(true);
  perform 1 from public.bazaar_events where id=p_event_id for share;
  perform pg_advisory_xact_lock(431007);
  quote := public.bazaar_profit_deposit_status(p_event_id);
  if quote->>'status'='deposited' then return; end if;
  if quote->>'status'<>'ready' then raise exception 'There is no net profit available to add for this bazaar.'; end if;
  profit := (quote->>'amount')::numeric;
  if p_expected_amount is distinct from profit then
    raise exception 'Net profit changed. Reopen the form to review the new amount.';
  end if;
  insert into public.bazaar_available_funds_ledger(kind,amount,event_id,recorded_by)
  values('profit',profit,p_event_id,auth.uid());
end $$;

revoke all on function public.bazaar_unallocated_funds(),
  public.add_bazaar_available_funds(uuid,numeric), public.bazaar_profit_deposit_status(uuid),
  public.deposit_bazaar_net_profit(uuid,numeric), bazaar_private.debit_available_opening_funds()
  from public,anon,authenticated;
grant execute on function public.bazaar_unallocated_funds(),
  public.add_bazaar_available_funds(uuid,numeric), public.bazaar_profit_deposit_status(uuid),
  public.deposit_bazaar_net_profit(uuid,numeric) to authenticated;

notify pgrst,'reload schema';
commit;
