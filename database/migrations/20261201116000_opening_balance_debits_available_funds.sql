begin;

-- An event opening balance is capital inside that bazaar, but it is an allocation
-- from the shared Available Funds pool, not new money for the business.
alter table public.capital_contributions
  add column opening_funds_id uuid references public.bazaar_opening_funds(id);

create unique index bazaar_capital_opening_funds_method_once
  on public.capital_contributions(opening_funds_id,method)
  where opening_funds_id is not null;

-- Preserve the relationship for opening balances recorded before this migration.
update public.capital_contributions capital
set opening_funds_id=opening.id
from public.bazaar_opening_funds opening
where opening.event_id is not null
  and capital.opening_funds_id is null
  and capital.voided_at is null
  and capital.contributor='Opening Balance'
  and capital.kind='initial'
  and capital.event_id=opening.event_id
  and capital.record_date=opening.effective_date
  and capital.notes like 'Opening funds allocated to %'
  and ((capital.method='Cash' and capital.amount=opening.cash)
    or (capital.method='GCash' and capital.amount=opening.gcash));

create or replace function public.set_bazaar_opening_funds(
  p_cash numeric,p_gcash numeric,p_date date,p_notes text,p_event_id uuid
) returns void
language plpgsql security definer set search_path='' as $$
declare
  current_opening public.bazaar_opening_funds%rowtype;
  saved_opening public.bazaar_opening_funds%rowtype;
  event_name text;
  event_status text;
begin
  perform bazaar_private.require_member(true);
  if p_cash is null or p_gcash is null or p_date is null or p_event_id is null
    or p_cash not between 0 and 999999999999.99 or p_gcash not between 0 and 999999999999.99
    or scale(p_cash)>2 or scale(p_gcash)>2 or p_date>(now() at time zone 'Asia/Manila')::date then
    raise exception 'Enter valid balances, a bazaar, and an effective date on or before today.';
  end if;
  select name,status into event_name,event_status
  from public.bazaar_events where id=p_event_id for share;
  if not found then raise exception 'Choose a valid bazaar.'; end if;

  perform pg_advisory_xact_lock(431007);
  select * into current_opening from public.bazaar_opening_funds where event_id=p_event_id;
  if found then
    if (current_opening.cash,current_opening.gcash,current_opening.effective_date,current_opening.notes)
       = (p_cash,p_gcash,p_date,coalesce(btrim(p_notes),'')) then return; end if;
    raise exception 'An opening balance already exists for this bazaar.';
  end if;
  if event_status not in ('upcoming','active') then
    raise exception 'Choose an upcoming or active bazaar.';
  end if;

  insert into public.bazaar_opening_funds(cash,gcash,effective_date,notes,recorded_by,event_id)
  values(p_cash,p_gcash,p_date,coalesce(btrim(p_notes),''),auth.uid(),p_event_id)
  returning * into saved_opening;

  insert into public.capital_contributions(contributor,kind,amount,record_date,method,event_id,notes,recorded_by,opening_funds_id)
  select 'Opening Balance','initial',funds.amount,p_date,funds.method,p_event_id,
    'Opening funds allocated to '||event_name||case when coalesce(btrim(p_notes),'')='' then '' else ': '||btrim(p_notes) end,
    auth.uid(),saved_opening.id
  from (values ('Cash'::text,p_cash),('GCash'::text,p_gcash)) as funds(method,amount)
  where funds.amount>0;
end $$;

create or replace function public.bazaar_available_funds(p_from date default null,p_to date default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  snapshot public.bazaar_opening_funds%rowtype;
  through date := coalesce(p_to,(now() at time zone 'Asia/Manila')::date);
  output jsonb;
  obligations jsonb;
begin
  perform bazaar_private.require_member(true);
  if p_from>through then raise exception 'The end date must follow the start date.'; end if;
  select * into snapshot from public.bazaar_opening_funds where event_id is null;

  with movements as (
    select capital.record_date as date,capital.method,
      case when capital.opening_return_ledger_id is not null then 'opening returns'
        when capital.kind='return' then 'outflows' else 'capital' end as kind,
      case when capital.opening_return_ledger_id is not null then capital.amount
        when capital.kind='return' then -capital.amount else capital.amount end as value
    from public.capital_contributions capital
    where capital.voided_at is null and capital.opening_funds_id is null
      and (capital.kind in ('initial','additional','return') or (snapshot.id is null and capital.source_previous_id is not null))
      and (snapshot.id is null or capital.record_date>snapshot.effective_date) and capital.record_date<=through
    union all
    select opening.effective_date,funds.method,'opening allocations',-funds.amount
    from public.bazaar_opening_funds opening
    cross join lateral (values ('Cash'::text,opening.cash),('GCash'::text,opening.gcash)) funds(method,amount)
    where opening.event_id is not null and funds.amount>0
      and (snapshot.id is null or opening.effective_date>snapshot.effective_date) and opening.effective_date<=through
    union all
    select movement_date,payment_method,'capital',amount from public.bazaar_available_funds_ledger
    where kind='deposit' and payment_method is not null
      and (snapshot.id is null or movement_date>snapshot.effective_date) and movement_date<=through
    union all
    select (paid_at at time zone 'Asia/Manila')::date,method,'collected',amount
    from public.payments
    where (snapshot.id is null or paid_at>=((snapshot.effective_date+1)::timestamp at time zone 'Asia/Manila'))
      and paid_at<((through+1)::timestamp at time zone 'Asia/Manila')
    union all
    select record_date,method,'expenses',-amount from public.expenses
    where voided_at is null and funding_source is distinct from 'personal'
      and (snapshot.id is null or record_date>snapshot.effective_date) and record_date<=through
    union all
    select payment_date,method,'reimbursements',-amount from public.bazaar_reimbursement_payments
    where (snapshot.id is null or payment_date>snapshot.effective_date) and payment_date<=through
    union all
    select adjustment.record_date,entry.method,case when adjustment.kind='transfer' then 'transfers' else 'adjustments' end,entry.delta
    from public.bazaar_funds_adjustments adjustment cross join lateral
      (values ('Cash',adjustment.cash_delta),('GCash',adjustment.gcash_delta)) entry(method,delta)
    where adjustment.record_date<=through and (snapshot.id is null or adjustment.record_date>=snapshot.effective_date)
  ), flow as (
    select kind,coalesce(sum(value) filter (where method='Cash'),0) as cash,
      coalesce(sum(value) filter (where method='GCash'),0) as gcash
    from movements where p_from is null or date>=p_from group by kind
  ), totals as (
    select coalesce(sum(value) filter (where method='Cash'),0) as current_cash,
      coalesce(sum(value) filter (where method='GCash'),0) as current_gcash,
      coalesce(sum(value) filter (where date<p_from and method='Cash'),0) as prior_cash,
      coalesce(sum(value) filter (where date<p_from and method='GCash'),0) as prior_gcash
    from movements
  ), base as (
    select case when snapshot.effective_date<=through then snapshot.cash else 0 end as seed_cash,
      case when snapshot.effective_date<=through then snapshot.gcash else 0 end as seed_gcash
  )
  select jsonb_build_object(
    'configured',snapshot.id is not null,'effective_date',snapshot.effective_date,'notes',snapshot.notes,'event_id',snapshot.event_id,
    'before_cutoff',coalesce(through<snapshot.effective_date,false),
    'opening_cash',seed_cash,'opening_gcash',seed_gcash,'opening_total',seed_cash+seed_gcash,
    'cash',seed_cash+current_cash,'gcash',seed_gcash+current_gcash,'available',seed_cash+seed_gcash+current_cash+current_gcash,
    'starting_cash',seed_cash+prior_cash,'starting_gcash',seed_gcash+prior_gcash,
    'movements',coalesce((select jsonb_object_agg(kind,jsonb_build_object('cash',flow.cash,'gcash',flow.gcash,'total',flow.cash+flow.gcash)) from flow),'{}'::jsonb)
  ) into output from totals cross join base;
  obligations := bazaar_private.reimbursement_totals(null,through);
  return output || jsonb_build_object('personal_advances',obligations->'advanced',
    'reimbursed',obligations->'reimbursed','outstanding_reimbursements',obligations->'outstanding',
    'funds_after_obligations',(output->>'available')::numeric-(obligations->>'outstanding')::numeric);
end $$;

notify pgrst,'reload schema';
commit;
