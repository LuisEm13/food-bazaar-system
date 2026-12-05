begin;

create table public.bazaar_budget_entries (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.bazaar_events(id) on delete cascade,
  kind text not null check (kind in ('starting','additional','closing')),
  amount numeric(18,2) not null check (amount>=0),
  method text check (method in ('Cash','GCash')),
  reason text not null default '',
  record_date date not null,
  recorded_by uuid not null references public.profiles(id),
  created_at timestamptz not null default clock_timestamp(),
  snapshot jsonb,
  check ((kind='closing' and method is null and snapshot is not null)
    or (kind<>'closing' and method is not null and amount>0 and snapshot is null))
);
create unique index bazaar_budget_once on public.bazaar_budget_entries(event_id,kind) where kind<>'additional';
create index bazaar_budget_event_date on public.bazaar_budget_entries(event_id,record_date);
alter table public.bazaar_budget_entries enable row level security;
revoke all on public.bazaar_budget_entries from public,anon,authenticated;
create trigger bazaar_budget_changed after insert or delete on public.bazaar_budget_entries
  for each row execute function bazaar_private.broadcast_bazaar_change('kkc-bazaar-admin','finance');

alter table public.bazaar_reimbursement_payments add column funding_source text not null default 'general'
  check (funding_source in ('general','sales','budget'));

create function bazaar_private.initialize_bazaar_budget() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into public.bazaar_budget_entries(event_id,kind,amount,method,record_date,recorded_by)
  values(new.id,'starting',1600,'Cash',(now() at time zone 'Asia/Manila')::date,new.created_by);
  return new;
end $$;
create trigger bazaar_initialize_budget after insert on public.bazaar_events for each row
  when (new.inventory_isolated and new.status='upcoming' and new.created_by is not null)
  execute function bazaar_private.initialize_bazaar_budget();

create function bazaar_private.prevent_duplicate_opening() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists (select 1 from public.bazaar_budget_entries where event_id=new.event_id and kind='starting') then
    raise exception 'This bazaar already has a fixed starting budget.';
  end if;
  return new;
end $$;
create trigger bazaar_automatic_opening_guard before insert on public.bazaar_opening_funds for each row
  execute function bazaar_private.prevent_duplicate_opening();

-- Budget-funded expenses use the existing Capital funding source. A null source
-- is also used by the standard purchase/production RPCs for Bazaar Funds.
create function bazaar_private.budget_expense_totals(p_event uuid,p_through date) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object(
    'expense',coalesce(sum(e.amount) filter (where coalesce(e.funding_source,'capital')='capital'),0),
    'sales_expense',coalesce(sum(e.amount) filter (where e.funding_source='sales'),0),
    'product_costs',coalesce(sum(e.amount) filter (where e.accounting_type in ('stock_purchase','stock_cost_adjustment')),0),
    'personal_advances',coalesce(sum(e.amount) filter (where e.funding_source='personal'),0)
  ) from public.expenses e where e.event_id=p_event and e.voided_at is null and e.record_date<=p_through;
$$;

create function bazaar_private.budget_reimbursements(p_event uuid,p_through date,p_source text) returns numeric
language sql stable set search_path='' as $$
  select coalesce(sum(r.amount),0) from public.bazaar_reimbursement_payments r
  join public.expenses e on e.id=r.expense_id
  where e.event_id=p_event and r.payment_date<=p_through and r.funding_source=p_source;
$$;

create function bazaar_private.bazaar_budget(p_event uuid,p_through date) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  fixed numeric;
  initial numeric;
  extras numeric;
  legacy_extra numeric := 0;
  budget_expenses jsonb := bazaar_private.budget_expense_totals(p_event,p_through);
  budget_repaid numeric := bazaar_private.budget_reimbursements(p_event,p_through,'budget');
  spent numeric := (budget_expenses->>'expense')::numeric+budget_repaid;
  collected numeric;
  outstanding numeric;
  returned numeric;
begin
  select max(amount) filter (where kind='starting'),coalesce(sum(amount) filter (where kind='additional'),0)
    into fixed,extras from public.bazaar_budget_entries where event_id=p_event and record_date<=p_through;
  initial := fixed;
  if fixed is null then
    select cash+gcash into initial from public.bazaar_opening_funds where event_id=p_event and effective_date<=p_through;
    if initial is null then
      select sum(amount) into initial from public.capital_contributions
      where event_id=p_event and kind='initial' and voided_at is null and record_date<=p_through;
    end if;
    select coalesce(sum(amount),0) into legacy_extra from public.capital_contributions
      where event_id=p_event and kind in ('additional','transfer') and voided_at is null and record_date<=p_through;
  end if;
  select coalesce(sum(p.amount),0) into collected from public.payments p join public.sales s on s.id=p.sale_id
    where s.event_id=p_event and s.voided_at is null and p.paid_at<((p_through+1)::timestamp at time zone 'Asia/Manila');
  select coalesce(sum(balance),0) into outstanding from public.sales where event_id=p_event and voided_at is null;
  select sum(amount) into returned from public.capital_contributions
    where event_id=p_event and opening_return_ledger_id is not null and voided_at is null and record_date<=p_through;
  return budget_expenses || jsonb_build_object(
    'fixed',fixed is not null,'starting',initial,'additional',extras+legacy_extra,'budget_repayments',budget_repaid,
    'spent',spent,'remaining',case when initial is not null or extras+legacy_extra>0 then coalesce(initial,0)+extras+legacy_extra-spent end,
    'collected',collected,'outstanding',outstanding,'returned',coalesce(returned,0),
    'allocations',coalesce((select jsonb_agg(jsonb_build_object('id',id,'amount',amount,'method',method,'reason',reason,'date',record_date)
      order by record_date,created_at,id) from public.bazaar_budget_entries
      where event_id=p_event and kind='additional' and record_date<=p_through),'[]'::jsonb));
end $$;

create function public.bazaar_event_budget(p_event uuid,p_at_completion boolean default false) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare closed_budget jsonb;
  live_budget jsonb;
begin
  perform bazaar_private.require_member(true);
  if not exists (select 1 from public.bazaar_events where id=p_event) then return null; end if;
  select snapshot into closed_budget from public.bazaar_budget_entries where event_id=p_event and kind='closing';
  if closed_budget is not null and p_at_completion then return closed_budget; end if;
  live_budget := bazaar_private.bazaar_budget(p_event,(now() at time zone 'Asia/Manila')::date);
  return coalesce(closed_budget || jsonb_build_object('collected',live_budget->'collected','outstanding',live_budget->'outstanding'),live_budget);
end $$;

create function public.allocate_bazaar_budget(p_id uuid,p_event uuid,p_amount numeric,p_method text,p_reason text) returns void
language plpgsql security definer set search_path='' as $$
declare existing public.bazaar_budget_entries%rowtype;
  funds jsonb;
begin
  perform bazaar_private.require_member(true);
  if p_id is null or p_amount is null or p_amount not between 0.01 and 999999999999.99 or p_amount<>round(p_amount,2)
    or p_method is null or p_method not in ('Cash','GCash') or nullif(btrim(p_reason),'') is null or length(btrim(p_reason))>500 then
    raise exception 'Enter an amount, source account, and reason for the budget allocation.';
  end if;
  perform pg_advisory_xact_lock_shared(431002);
  perform pg_advisory_xact_lock(431007);
  select * into existing from public.bazaar_budget_entries where id=p_id;
  if found then
    if (existing.event_id,existing.kind,existing.amount,existing.method,existing.reason)
       =(p_event,'additional',p_amount,p_method,btrim(p_reason)) then return; end if;
    raise exception 'This budget allocation request was already used.';
  end if;
  perform 1 from public.bazaar_events where id=p_event and status in ('upcoming','active') for share;
  if not found then raise exception 'Choose an upcoming or active bazaar.'; end if;
  funds := public.bazaar_available_funds(null,null);
  if coalesce((funds->>lower(p_method))::numeric,0)<p_amount then
    raise exception 'The source account has insufficient available funds for this allocation.';
  end if;
  insert into public.bazaar_budget_entries(id,event_id,kind,amount,method,reason,record_date,recorded_by)
  values(p_id,p_event,'additional',p_amount,p_method,btrim(p_reason),(now() at time zone 'Asia/Manila')::date,auth.uid());
end $$;

-- Amount still reserved in the shared pool. Actual expenses and payments are
-- already counted by their real payment method in the existing cash ledger.
create function bazaar_private.bazaar_budget_hold(p_through date) returns table(cash numeric,gcash numeric)
language sql stable set search_path='' as $$
  with allocations as (
    select a.event_id,sum(a.amount) as allocated,bool_or(a.kind='starting') as fixed,
      coalesce(sum(a.amount) filter (where a.method='GCash'),0) as gcash
    from public.bazaar_budget_entries a where a.kind in ('starting','additional') and a.record_date<=p_through
      and not exists(select 1 from public.bazaar_budget_entries c where c.event_id=a.event_id and c.kind='closing' and c.record_date<=p_through)
    group by a.event_id
  ), remaining as (
    select a.gcash,greatest(0,least(a.allocated,a.allocated+coalesce(legacy.capital,0)
      -(bazaar_private.budget_expense_totals(a.event_id,p_through)->>'expense')::numeric
      -bazaar_private.budget_reimbursements(a.event_id,p_through,'budget'))) as total
    from allocations a left join lateral (
      select coalesce((select o.cash+o.gcash from public.bazaar_opening_funds o
        where o.event_id=a.event_id and o.effective_date<=p_through),sum(c.amount) filter (where c.kind='initial'),0)
        +coalesce(sum(c.amount) filter (where c.kind in ('additional','transfer')),0) as capital
      from public.capital_contributions c where c.event_id=a.event_id and c.voided_at is null and c.record_date<=p_through
    ) legacy on not a.fixed
  )
  select coalesce(sum(total-least(gcash,total)),0),coalesce(sum(least(gcash,total)),0) from remaining;
$$;

alter function public.bazaar_available_funds(date,date) set schema bazaar_private;
alter function bazaar_private.bazaar_available_funds(date,date) rename to bazaar_cash_ledger;
revoke all on function bazaar_private.bazaar_cash_ledger(date,date) from public,anon,authenticated;

create function public.bazaar_available_funds(p_from date default null,p_to date default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  summary jsonb := bazaar_private.bazaar_cash_ledger(p_from,p_to);
  current_hold record;
  prior_hold record;
  movements jsonb := summary->'movements';
begin
  select * into current_hold from bazaar_private.bazaar_budget_hold(coalesce(p_to,(now() at time zone 'Asia/Manila')::date));
  select * into prior_hold from bazaar_private.bazaar_budget_hold(p_from-1);
  if (current_hold.cash,current_hold.gcash) is distinct from (prior_hold.cash,prior_hold.gcash) then
    movements := movements || jsonb_build_object('budget reservations',jsonb_build_object(
      'cash',prior_hold.cash-current_hold.cash,'gcash',prior_hold.gcash-current_hold.gcash,
      'total',prior_hold.cash+prior_hold.gcash-current_hold.cash-current_hold.gcash));
  end if;
  return summary || jsonb_build_object('movements',movements,
    'cash',(summary->>'cash')::numeric-current_hold.cash,'gcash',(summary->>'gcash')::numeric-current_hold.gcash,
    'available',(summary->>'available')::numeric-current_hold.cash-current_hold.gcash,
    'funds_after_obligations',(summary->>'funds_after_obligations')::numeric-current_hold.cash-current_hold.gcash,
    'starting_cash',(summary->>'starting_cash')::numeric-prior_hold.cash,'starting_gcash',(summary->>'starting_gcash')::numeric-prior_hold.gcash);
end $$;

-- Deferred so that completion's inventory actions and finalized profit shares
-- are included in the snapshot. The same close releases the reservation.
create function bazaar_private.close_bazaar_budget() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  through date := (new.closed_at at time zone 'Asia/Manila')::date;
  budget jsonb;
  finances jsonb;
  shares jsonb;
  released numeric;
begin
  if new.status='cancelled' and not exists(select 1 from public.bazaar_budget_entries where event_id=new.id) then return new; end if;
  budget := bazaar_private.bazaar_budget(new.id,through);
  finances := public.bazaar_financial_summary(new.id,null,through,false);
  shares := public.bazaar_product_share_summary(new.id);
  select greatest(0,least(coalesce(sum(amount),0),coalesce((budget->>'remaining')::numeric,0)))
    into released from public.bazaar_budget_entries where event_id=new.id and kind in ('starting','additional');
  insert into public.bazaar_budget_entries(event_id,kind,amount,record_date,recorded_by,snapshot)
  values(new.id,'closing',released,through,auth.uid(),budget || jsonb_build_object(
    'closed',true,'returned',(budget->>'returned')::numeric+released,'contributor_shares',shares->'contributor_shares',
    'retained_earnings',(finances->>'profit')::numeric - case when jsonb_array_length(coalesce(shares->'rows','[]'::jsonb))>0
      then (shares->>'contributor_shares')::numeric else 0 end,
    'finance_at_completion',finances,'profit_sharing_at_completion',shares))
  on conflict (event_id,kind) where kind<>'additional' do nothing;
  return new;
end $$;
create constraint trigger bazaar_close_budget after update on public.bazaar_events
  deferrable initially deferred for each row
  when (old.status is distinct from new.status and new.status in ('completed','cancelled'))
  execute function bazaar_private.close_bazaar_budget();

create function public.record_bazaar_funded_reimbursement(p_id uuid,p_expense uuid,p_amount numeric,p_method text,p_date date,
  p_reference text,p_notes text,p_allocation text,p_source text) returns void
language plpgsql security definer set search_path='' as $$
declare
  principal public.expenses%rowtype;
  existing public.bazaar_reimbursement_payments%rowtype;
  advance_left numeric;
  share_left numeric;
  share_part numeric := 0;
  funds jsonb;
  balance numeric;
  budget jsonb;
  today date := (now() at time zone 'Asia/Manila')::date;
begin
  perform bazaar_private.require_member(true);
  if p_id is null or p_amount is null or p_amount not between 0.01 and 999999999999.99 or p_amount<>round(p_amount,2)
    or p_method is null or p_method not in ('Cash','GCash') or p_date is null or p_date>today
    or p_allocation is null or p_allocation not in ('advance','share','combined')
    or p_source is null or p_source not in ('general','sales','budget') then
    raise exception 'Enter a valid reimbursement amount, method, and date.';
  end if;
  perform pg_advisory_xact_lock_shared(431002);
  select * into principal from public.expenses where id=p_expense for update;
  perform pg_advisory_xact_lock(431007);
  select * into existing from public.bazaar_reimbursement_payments where id=p_id;
  if found then
    if existing.expense_id=p_expense and existing.amount=p_amount and existing.method=p_method
      and existing.payment_date=p_date and existing.funding_source=p_source
      and (p_allocation='combined' or p_allocation='advance' and existing.profit_share_amount=0
        or p_allocation='share' and existing.profit_share_amount=p_amount) then return; end if;
    raise exception 'This reimbursement request was already used.';
  end if;
  if principal.id is null or principal.funding_source is distinct from 'personal' or principal.voided_at is not null or principal.purchase_origin_id is not null then
    raise exception 'The personal advance is unavailable.';
  end if;
  if p_date<principal.record_date then raise exception 'Reimbursement cannot be dated before the purchase.'; end if;
  select principal.amount+coalesce((select sum(amount) from public.expenses where purchase_origin_id=p_expense and record_date<=p_date and voided_at is null),0)
    -coalesce(sum(amount-profit_share_amount),0),
    bazaar_private.share_due_on(p_expense,p_date)-coalesce(sum(profit_share_amount),0)
  into advance_left,share_left from public.bazaar_reimbursement_payments where expense_id=p_expense;
  if p_allocation='share' then share_part:=p_amount;
  elsif p_allocation='combined' then share_part:=greatest(p_amount-greatest(advance_left,0),0); end if;
  if (share_part>0 and share_part>share_left) or (p_amount>share_part and p_amount-share_part>advance_left) then
    raise exception 'The payment exceeds the outstanding reimbursement or finalized profit share.';
  end if;

  if p_source='budget' then
    if not exists(select 1 from public.bazaar_events where id=principal.event_id and status in ('upcoming','active')) then
      raise exception 'The allocated budget can only be used while the bazaar is upcoming or active.';
    end if;
    budget := bazaar_private.bazaar_budget(principal.event_id,p_date);
    if not (budget->>'fixed')::boolean then
      raise exception 'This payment source requires a fixed bazaar budget.';
    end if;
    if coalesce((budget->>'remaining')::numeric,0)<p_amount
      or coalesce((bazaar_private.bazaar_budget(principal.event_id,today)->>'remaining')::numeric,0)<p_amount then
      raise exception 'The selected fund is insufficient. The amount remains payable.';
    end if;
    -- The shared ledger already reserves this money. Validate the physical
    -- account before the debit without charging the reservation a second time.
    funds := bazaar_private.bazaar_cash_ledger(null,null);
  else
    funds := public.bazaar_available_funds(null,null);
    if p_source='sales' then
      budget := bazaar_private.bazaar_budget(principal.event_id,p_date);
      if (budget->>'collected')::numeric-(budget->>'sales_expense')::numeric
        -bazaar_private.budget_reimbursements(principal.event_id,today,'sales')<p_amount then
        raise exception 'The selected fund is insufficient. The amount remains payable.';
      end if;
    end if;
  end if;
  if p_source<>'general'
    or exists(select 1 from public.bazaar_budget_entries where event_id=principal.event_id and kind='starting')
    or exists(select 1 from public.bazaar_product_profit_shares where expense_id=p_expense and cancelled_at is null) then
    balance := (funds->>lower(p_method))::numeric;
    if balance is null or balance<p_amount then
      raise exception 'The selected fund is insufficient. The amount remains payable.';
    end if;
    if funds->>'effective_date' is not null and p_date<=(funds->>'effective_date')::date then
      raise exception 'Choose a payment date after the opening funds cutoff.';
    end if;
  end if;
  insert into public.bazaar_reimbursement_payments(id,expense_id,amount,method,payment_date,reference,notes,recorded_by,profit_share_amount,funding_source)
  values(p_id,p_expense,p_amount,p_method,p_date,coalesce(btrim(p_reference),''),coalesce(btrim(p_notes),''),auth.uid(),share_part,p_source);
end $$;

create or replace function public.record_bazaar_contributor_payment(p_id uuid,p_expense uuid,p_amount numeric,p_method text,p_date date,
  p_reference text,p_notes text,p_allocation text) returns void
language sql security definer set search_path='' as $$
  select public.record_bazaar_funded_reimbursement(p_id,p_expense,p_amount,p_method,p_date,p_reference,p_notes,p_allocation,'general');
$$;

revoke all on function bazaar_private.initialize_bazaar_budget(),bazaar_private.prevent_duplicate_opening(),
  bazaar_private.budget_expense_totals(uuid,date),bazaar_private.budget_reimbursements(uuid,date,text),
  bazaar_private.bazaar_budget(uuid,date),bazaar_private.bazaar_budget_hold(date),bazaar_private.close_bazaar_budget()
  from public,anon,authenticated;
revoke all on function public.bazaar_event_budget(uuid,boolean),public.allocate_bazaar_budget(uuid,uuid,numeric,text,text),
  public.bazaar_available_funds(date,date),public.record_bazaar_funded_reimbursement(uuid,uuid,numeric,text,date,text,text,text,text)
  from public,anon,authenticated;
grant execute on function public.bazaar_event_budget(uuid,boolean),public.allocate_bazaar_budget(uuid,uuid,numeric,text,text),
  public.bazaar_available_funds(date,date),public.record_bazaar_funded_reimbursement(uuid,uuid,numeric,text,date,text,text,text,text)
  to authenticated;

notify pgrst,'reload schema';
commit;
