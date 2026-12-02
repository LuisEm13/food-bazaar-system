begin;

-- Reimbursements settle a payable using shared funds. The original expense
-- remains in accrual reports, and shared available funds track the payment.
CREATE OR REPLACE FUNCTION public.bazaar_financial_summary(p_event uuid DEFAULT NULL::uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_collection_event boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare output jsonb;
begin
  perform bazaar_private.require_member(true);
  if p_from > p_to then raise exception 'The end date must follow the start date.'; end if;
  with valid_sales as (
    select id,total,balance from public.sales where voided_at is null and (p_event is null or event_id=p_event)
    and (p_from is null or created_at >= p_from::timestamp at time zone 'Asia/Manila')
    and (p_to is null or created_at < (p_to+1)::timestamp at time zone 'Asia/Manila')
  ), valid_items as (
    select i.quantity,coalesce(i.allocated_cost,i.quantity*i.unit_cost) as line_cost from public.sale_items i join valid_sales s on i.sale_id=s.id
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
  ), valid_reimbursements as (
    select p.method,p.amount from public.bazaar_reimbursement_payments p join public.expenses e on e.id=p.expense_id
    where (p_event is null or e.event_id=p_event)
      and (p_from is null or p.payment_date>=p_from) and (p_to is null or p.payment_date<=p_to)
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
    (select count(*) from valid_sales where balance>0) as unpaid_orders,
    not exists(select 1 from valid_items where line_cost is null) and not exists(
      select 1 from valid_sales s where not exists(select 1 from public.sale_items i where i.sale_id=s.id)
    ) and not exists(
      select 1 from public.inventory_movements where kind in ('waste','donation','deduction') and allocated_cost is null
      and (p_event is null or event_id=p_event)
      and (p_from is null or created_at >= p_from::timestamp at time zone 'Asia/Manila')
      and (p_to is null or created_at < (p_to+1)::timestamp at time zone 'Asia/Manila')
    ) as complete_cost,
    (select coalesce(sum(line_cost),0) from valid_items) as cost,
    (select coalesce(sum(allocated_cost),0) from public.inventory_movements where kind in ('waste','donation','deduction')
      and (p_event is null or event_id=p_event)
      and (p_from is null or created_at >= p_from::timestamp at time zone 'Asia/Manila')
      and (p_to is null or created_at < (p_to+1)::timestamp at time zone 'Asia/Manila')) as inventory_losses,
    (select coalesce(sum(amount),0) from valid_expenses where accounting_type in ('stock_purchase','stock_cost_adjustment')) as purchases,
    (select coalesce(sum(amount),0) from valid_expenses where accounting_type='stock_cost_adjustment') as purchase_cost_adjustments,
    (external_capital+transfers_in) as capital, external_capital, transfers_in, transfers_out, capital_transfers_out, capital_returns,
    (select coalesce(sum(amount),0) from valid_expenses where funding_source='capital') as capital_expenses,
    (select coalesce(sum(amount),0) from valid_expenses where funding_source is null) as unassigned_expenses,
    (select coalesce(sum(amount),0) from valid_payments) as collected,
    (select coalesce(sum(amount),0) from valid_expenses) as expenses,
    (select coalesce(sum(amount),0) from valid_reimbursements) as reimbursement_outflows,
    (select coalesce(sum(amount),0) from valid_expenses where accounting_type='operating') as operating,
    capital_cash +
    (select coalesce(sum(amount),0) from valid_payments where method='Cash') -
    (select coalesce(sum(amount),0) from valid_expenses where method='Cash' and funding_source is distinct from 'personal') as cash,
    capital_gcash +
    (select coalesce(sum(amount),0) from valid_payments where method='GCash') -
    (select coalesce(sum(amount),0) from valid_expenses where method='GCash' and funding_source is distinct from 'personal') as gcash
    from capital_totals
  )
  select to_jsonb(a) || jsonb_build_object('available',cash+gcash,
    'remaining_capital',capital-capital_expenses-capital_returns-capital_transfers_out,
    'gross',case when complete_cost then sales-cost end,
    'profit',case when complete_cost then sales-cost-operating-inventory_losses-purchase_cost_adjustments end)
  into output from aggregates a;
  return output || jsonb_build_object('outstanding_reimbursements',
    bazaar_private.reimbursement_totals(p_event,coalesce(p_to,(now() at time zone 'Asia/Manila')::date))->'outstanding');
end $function$;

notify pgrst,'reload schema';
commit;
