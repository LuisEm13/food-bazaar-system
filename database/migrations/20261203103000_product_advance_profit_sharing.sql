begin;

create table public.bazaar_product_profit_shares (
  expense_id uuid primary key references public.expenses(id) on delete cascade,
  product_id bigint not null references public.products(id) on delete cascade,
  event_id uuid not null references public.bazaar_events(id) on delete cascade,
  percentage numeric(5,2) not null check (percentage > 0 and percentage <= 100),
  created_at timestamptz not null default now(),
  created_by uuid not null,
  cancelled_at timestamptz,
  finalized_at timestamptz,
  finalized_report jsonb,
  finalized_share numeric(24,2) check (finalized_share >= 0),
  mixed_funding_confirmed boolean not null default false,
  check ((finalized_at is null and finalized_report is null and finalized_share is null)
    or (finalized_at is not null and finalized_report is not null and finalized_share is not null and cancelled_at is null))
);
create unique index bazaar_one_product_share on public.bazaar_product_profit_shares(product_id) where cancelled_at is null;
create index bazaar_product_share_event on public.bazaar_product_profit_shares(event_id);

create table public.bazaar_profit_share_adjustments (
  id uuid primary key,
  expense_id uuid not null references public.bazaar_product_profit_shares(expense_id) on delete cascade,
  change numeric(24,2) not null,
  report jsonb not null,
  reason text not null check (length(btrim(reason)) between 1 and 500),
  recorded_at timestamptz not null default clock_timestamp(),
  recorded_by uuid not null
);
create index bazaar_share_adjustment_expense on public.bazaar_profit_share_adjustments(expense_id,recorded_at desc);

alter table public.bazaar_reimbursement_payments add column profit_share_amount numeric(14,2) not null default 0
  check (profit_share_amount between 0 and amount);

alter table public.bazaar_product_profit_shares enable row level security;
alter table public.bazaar_profit_share_adjustments enable row level security;
create policy bazaar_profit_share_admin_read on public.bazaar_product_profit_shares for select to authenticated using ((select bazaar_private.admin()));
create policy bazaar_profit_share_adjustment_admin_read on public.bazaar_profit_share_adjustments for select to authenticated using ((select bazaar_private.admin()));
revoke all on public.bazaar_product_profit_shares,public.bazaar_profit_share_adjustments from public,anon,authenticated;
grant select on public.bazaar_product_profit_shares,public.bazaar_profit_share_adjustments to authenticated;
create trigger bazaar_profit_share_change after insert or update or delete on public.bazaar_product_profit_shares
  for each row execute function bazaar_private.broadcast_bazaar_change('kkc-bazaar-admin','finance');
create trigger bazaar_profit_share_adjustment_change after insert or update or delete on public.bazaar_profit_share_adjustments
  for each row execute function bazaar_private.broadcast_bazaar_change('kkc-bazaar-admin','finance');

create function bazaar_private.register_product_share(p_expense uuid,p_advance jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare source public.expenses%rowtype; rate numeric := coalesce((p_advance->>'profit_share_percentage')::numeric,0);
begin
  if rate not between 0 and 100 or rate<>round(rate,2) then raise exception 'Enter a profit share from 0 to 100 percent.'; end if;
  if rate=0 then return; end if;
  if p_advance->'confirm_product_share' is distinct from 'true'::jsonb then raise exception 'Confirm that this agreement applies to this product.'; end if;
  select * into source from public.expenses where id=p_expense and funding_source='personal';
  if not found or not exists(select 1 from public.products p join public.bazaar_events e on e.id=p.event_id
      where p.id=source.purchase_product_id and e.id=source.event_id and e.inventory_isolated) then
    raise exception 'Profit sharing requires a product assigned to this bazaar.';
  end if;
  if exists(select 1 from public.bazaar_product_profit_shares where product_id=source.purchase_product_id and cancelled_at is null) then
    raise exception 'This product already has a profit-share agreement. Record additional purchases without another percentage.';
  end if;
  insert into public.bazaar_product_profit_shares(expense_id,product_id,event_id,percentage,created_by)
  values(source.id,source.purchase_product_id,source.event_id,rate,auth.uid());
end $$;

create function bazaar_private.share_due_on(p_expense uuid,p_to date) returns numeric
language sql stable security definer set search_path='' as $$
  select coalesce((select s.finalized_share+coalesce((select sum(a.change) from public.bazaar_profit_share_adjustments a
    where a.expense_id=s.expense_id and (a.recorded_at at time zone 'Asia/Manila')::date<=p_to),0)
    from public.bazaar_product_profit_shares s where s.expense_id=p_expense
      and (s.finalized_at at time zone 'Asia/Manila')::date<=p_to),0)
$$;

create or replace view public.bazaar_reimbursement_payables with (security_invoker=true) as
select e.id,e.advance_contributor as contributor,e.name,e.description,e.advance_notes as notes,
  e.event_id,e.record_date,e.receipt_path, (e.amount+coalesce(c.total,0))::numeric(14,2) as advanced,
  coalesce(p.total,0) as reimbursed, e.amount+coalesce(c.total,0)+s.share-coalesce(p.total,0) as remaining,
  case when coalesce(p.total,0)=e.amount+coalesce(c.total,0)+s.share then 'Fully Reimbursed'
    when p.total is null then 'Unpaid' else 'Partially Paid' end as status, e.created_at as recorded_at,
  e.amount as original_advance, e.purchase_product_id::text as product_id,
  s.share as profit_share, coalesce(p.share,0) as profit_share_paid,
  coalesce(p.total-p.share,0) as advance_paid, e.amount+coalesce(c.total,0)+s.share as total_payable,
  e.amount+coalesce(c.total,0)-coalesce(p.total-p.share,0) as advance_remaining,
  s.share-coalesce(p.share,0) as profit_share_remaining,
  case when agreement.cancelled_at is null then agreement.percentage end as share_percentage,
  product.product_name
from public.expenses e
left join lateral (select sum(amount) as total,sum(profit_share_amount) as share from public.bazaar_reimbursement_payments where expense_id=e.id) p on true
left join lateral (select sum(amount) as total from public.expenses where purchase_origin_id=e.id and voided_at is null) c on true
left join public.bazaar_product_profit_shares agreement on agreement.expense_id=e.id
left join public.products product on product.id=e.purchase_product_id
cross join lateral (select coalesce(agreement.finalized_share,0)+coalesce((select sum(change) from public.bazaar_profit_share_adjustments where expense_id=e.id),0) as share) s
where e.funding_source='personal' and e.voided_at is null and e.purchase_origin_id is null;

create or replace function bazaar_private.reimbursement_totals(p_event uuid,p_to date) returns jsonb
language sql stable security definer set search_path='' as $$
  with dues as (
    select e.amount+coalesce(c.total,0) as principal,bazaar_private.share_due_on(e.id,p_to) as share,
      coalesce(p.total,0) as paid,coalesce(p.share,0) as share_paid
    from public.expenses e
    left join lateral (select sum(amount) as total from public.expenses where purchase_origin_id=e.id and voided_at is null and record_date<=p_to) c on true
    left join lateral (select sum(amount) as total,sum(profit_share_amount) as share from public.bazaar_reimbursement_payments where expense_id=e.id and payment_date<=p_to) p on true
    where e.funding_source='personal' and e.voided_at is null and e.purchase_origin_id is null and e.record_date<=p_to
      and (p_event is null or e.event_id=p_event)
  ) select jsonb_build_object('advanced',coalesce(sum(principal),0),'reimbursed',coalesce(sum(paid),0),
    'outstanding',coalesce(sum(principal+share-paid),0),'outstanding_advance',coalesce(sum(principal+share_paid-paid),0),
    'outstanding_share',coalesce(sum(share-share_paid),0)) from dues
$$;

create function public.record_bazaar_contributor_payment(p_id uuid,p_expense uuid,p_amount numeric,p_method text,p_date date,
  p_reference text,p_notes text,p_allocation text) returns void
language plpgsql security definer set search_path='' as $$
declare principal public.expenses%rowtype; existing public.bazaar_reimbursement_payments%rowtype;
  advance_left numeric; share_left numeric; share_part numeric := 0; funds jsonb; balance numeric;
begin
  perform bazaar_private.require_member(true);
  if p_id is null or p_amount is null or p_amount not between 0.01 and 999999999999.99 or p_amount<>round(p_amount,2)
    or p_method is null or p_method not in ('Cash','GCash') or p_date is null or p_date>(now() at time zone 'Asia/Manila')::date
    or p_allocation is null or p_allocation not in ('advance','share','combined') then
    raise exception 'Enter a valid reimbursement amount, method, and date.';
  end if;
  perform pg_advisory_xact_lock_shared(431002);
  select * into principal from public.expenses where id=p_expense for update;
  perform pg_advisory_xact_lock(431007);
  select * into existing from public.bazaar_reimbursement_payments where id=p_id;
  if found then
    if existing.expense_id=p_expense and existing.amount=p_amount and existing.method=p_method and existing.payment_date=p_date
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

  if exists(select 1 from public.bazaar_product_profit_shares where expense_id=p_expense and cancelled_at is null) then
    funds:=public.bazaar_available_funds(null,null);
    balance:=(funds->>lower(p_method))::numeric;
    if balance is null or balance<p_amount then
      raise exception 'The selected fund is insufficient. The amount remains payable.';
    end if;
    if funds->>'effective_date' is not null and p_date<=(funds->>'effective_date')::date then
      raise exception 'Choose a payment date after the opening funds cutoff.';
    end if;
  end if;
  insert into public.bazaar_reimbursement_payments(id,expense_id,amount,method,payment_date,reference,notes,recorded_by,profit_share_amount)
  values(p_id,p_expense,p_amount,p_method,p_date,coalesce(btrim(p_reference),''),coalesce(btrim(p_notes),''),auth.uid(),share_part);
end $$;

create or replace function public.record_bazaar_reimbursement(p_id uuid,p_expense uuid,p_amount numeric,p_method text,p_date date,p_reference text,p_notes text)
returns void language sql security definer set search_path='' as $$
  select public.record_bazaar_contributor_payment(p_id,p_expense,p_amount,p_method,p_date,p_reference,p_notes,'advance')
$$;

create function bazaar_private.protect_product_share_source() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if not exists(select 1 from public.bazaar_product_profit_shares s where s.expense_id=old.id and s.cancelled_at is null) then return new; end if;
  if new.voided_at is not null and old.voided_at is null then
    update public.bazaar_product_profit_shares set cancelled_at=clock_timestamp() where expense_id=old.id and finalized_at is null;
    if not found then raise exception 'Use an audited adjustment for a finalized profit-share agreement.'; end if;
  elsif (new.funding_source,new.advance_contributor,new.amount,new.purchase_product_id,new.event_id)
      is distinct from (old.funding_source,old.advance_contributor,old.amount,old.purchase_product_id,old.event_id) then
    raise exception 'Use an audited correction for this profit-share advance.';
  end if;
  return new;
end $$;
create trigger bazaar_protect_share_source before update on public.expenses
  for each row execute function bazaar_private.protect_product_share_source();

create function bazaar_private.product_share_mixed(p_event uuid,p_product bigint,p_expense uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(
    select 1 from public.inventory_movements m left join public.inventory_purchase_batches b on b.movement_id=m.id
    where m.event_id=p_event and m.product_id=p_product and (
      m.kind in ('transfer_in','carryover') or
      (m.kind='addition' and m.allocated_cost>0 and coalesce(b.expense_id,p_expense) = p_expense and b.id is null) or
      (b.id is not null and b.reversal_movement_id is null and b.expense_id is distinct from p_expense and b.purchase_cost+b.production_cost>0)
    )
  )
$$;

create function bazaar_private.finalize_product_shares(p_event uuid,p_confirmed boolean,p_reviewed jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare share public.bazaar_product_profit_shares%rowtype; report jsonb; product jsonb; profit numeric;
  mixed boolean; reviewed jsonb; payable record;
begin
  if p_reviewed is not null and (jsonb_typeof(p_reviewed) is distinct from 'object' or
      (select count(*) from jsonb_object_keys(p_reviewed)) is distinct from
      (select count(*) from public.bazaar_product_profit_shares where event_id=p_event and cancelled_at is null)) then
    raise exception 'The profit-sharing review changed. Reopen the review.';
  end if;
  if not exists(select 1 from public.bazaar_product_profit_shares where event_id=p_event and cancelled_at is null and finalized_at is null) then return; end if;
  if p_confirmed is not true then
    if exists(select 1 from public.bazaar_product_profit_shares s where s.event_id=p_event and s.cancelled_at is null
        and s.finalized_at is null and bazaar_private.product_share_mixed(s.event_id,s.product_id,s.expense_id)) then
      raise exception 'Review and confirm profit sharing for products with mixed funding or transferred stock.';
    end if;
    raise exception 'Review and confirm the profit-sharing amounts.';
  end if;
  report := public.bazaar_product_performance(p_event);
  for share in select * from public.bazaar_product_profit_shares where event_id=p_event and cancelled_at is null and finalized_at is null for update loop
    mixed := bazaar_private.product_share_mixed(p_event,share.product_id,share.expense_id);
    select row into product from jsonb_array_elements(report->'rows') row where row->>'id'=share.product_id::text;
    profit := (product->>'profit_after_direct')::numeric;
    if profit is null or (report->>'incomplete_orders')::integer>0 then
      raise exception 'Profit sharing cannot be finalized while sales or cost records are incomplete.';
    end if;
    if p_reviewed is not null then
      reviewed := p_reviewed->share.product_id::text;
      select total_payable,reimbursed into payable from public.bazaar_reimbursement_payables where id=share.expense_id;
      if reviewed->>'expense' is distinct from share.expense_id::text
        or (reviewed->>'percentage')::numeric is distinct from share.percentage
        or (reviewed->>'mixed')::boolean is distinct from mixed
        or (reviewed->>'profit')::numeric is distinct from profit
        or (reviewed->>'paid')::numeric is distinct from payable.reimbursed
        or (reviewed->>'payable')::numeric is distinct from payable.total_payable then
        raise exception 'The profit-sharing review changed. Reopen the review.';
      end if;
    end if;
    update public.bazaar_product_profit_shares set finalized_at=clock_timestamp(),finalized_report=product,
      finalized_share=round(greatest(profit,0)*percentage/100,2),mixed_funding_confirmed=mixed where expense_id=share.expense_id;
  end loop;
end $$;

create function public.bazaar_product_share_summary(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare report jsonb; result jsonb; obligations jsonb; period date := (now() at time zone 'Asia/Manila')::date;
begin
  perform bazaar_private.require_member(true);
  if p_event is null then return jsonb_build_object('rows','[]'::jsonb); end if;
  if not exists(select 1 from public.bazaar_product_profit_shares s where s.event_id=p_event and s.cancelled_at is null) then
    return jsonb_build_object('rows','[]'::jsonb);
  end if;
  report:=public.bazaar_product_performance(p_event);
  obligations:=bazaar_private.reimbursement_totals(p_event,period);
  with agreements as (
    select s.*,e.advance_contributor as contributor,e.amount as original_advance,e.record_date,
      p.advanced,p.advance_remaining,p.total_payable,p.reimbursed,p.remaining,p.profit_share_remaining,
      coalesce(a.report,s.finalized_report,current_product.row) as product,
      current_product.row as current_product,
      p.profit_share as due_share,
      coalesce(a.recorded_at,s.finalized_at) as last_reconciled,
      a.reason as last_adjustment_reason
    from public.bazaar_product_profit_shares s join public.expenses e on e.id=s.expense_id
    join public.bazaar_reimbursement_payables p on p.id=s.expense_id
    left join lateral (select row from jsonb_array_elements(report->'rows') row where row->>'id'=s.product_id::text) current_product on true
    left join lateral (select history.report,history.recorded_at,history.reason from public.bazaar_profit_share_adjustments history
      where history.expense_id=s.expense_id order by history.recorded_at desc,history.id desc limit 1) a on true
    where s.event_id=p_event and s.cancelled_at is null
  ), calculated as (
    select expense_id,product_id::text,event_id,contributor,original_advance,record_date,advanced,advance_remaining,total_payable,reimbursed,remaining,profit_share_remaining,
      percentage,finalized_at,last_reconciled,last_adjustment_reason,product->>'product_name' as product_name,
      (product->>'sales_revenue')::numeric as actual_sales,(product->>'cogs')::numeric as cogs,(product->>'gross_profit')::numeric as gross_profit,
      (product->>'profit_after_direct')::numeric as distributable_profit,
      case when finalized_at is not null then due_share when (report->>'incomplete_orders')::integer=0 and product->>'profit_after_direct' is not null
        then round(greatest((product->>'profit_after_direct')::numeric,0)*percentage/100,2) end as contributor_share,
      case when finalized_at is not null then mixed_funding_confirmed
        else bazaar_private.product_share_mixed(event_id,product_id,expense_id) end as mixed_funding,
      finalized_at is not null and (report->>'incomplete_orders')::integer=0 and current_product->>'profit_after_direct' is not null
        and (product->>'profit_after_direct')::numeric is distinct from (current_product->>'profit_after_direct')::numeric as needs_adjustment
    from agreements
  ), totals as (
    select sum((row->>'gross_profit')::numeric) as gross,
      sum((row->>'profit_after_direct')::numeric) as distributable,
      count(*) filter (where row->>'profit_after_direct' is null) as incomplete
    from jsonb_array_elements(report->'rows') row
  )
  select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(c)||jsonb_build_object('retained_profit',distributable_profit-contributor_share)
      order by c.product_name,c.expense_id) from calculated c),'[]'::jsonb),
    'product_gross',case when incomplete=0 and (report->>'incomplete_orders')::int=0 then gross end,
    'direct_costs_and_losses',case when incomplete=0 and (report->>'incomplete_orders')::int=0 then gross-distributable end,
    'contributor_shares',(select case when count(*) filter (where contributor_share is null)=0 then coalesce(sum(contributor_share),0) end from calculated),
    'product_earnings',case when incomplete=0 and (report->>'incomplete_orders')::int=0 then distributable end,
    'general_expenses',(select coalesce(sum(amount),0) from public.expenses where event_id=p_event and accounting_type='operating' and voided_at is null and purchase_product_id is null),
    'outstanding_advance',obligations->'outstanding_advance','outstanding_share',obligations->'outstanding_share','outstanding_total',obligations->'outstanding')
  into result from totals;
  return result;
end $$;

create function public.adjust_bazaar_profit_share(p_id uuid,p_expense uuid,p_reason text) returns void
language plpgsql security definer set search_path='' as $$
declare agreement public.bazaar_product_profit_shares%rowtype; report jsonb; product jsonb; profit numeric;
  next_share numeric; paid numeric; old_share numeric;
begin
  perform bazaar_private.require_member(true);
  if p_id is null or nullif(btrim(p_reason),'') is null or length(btrim(p_reason))>500 then raise exception 'Enter a reason for adjusting the finalized profit share.'; end if;
  perform pg_advisory_xact_lock(431002);
  if exists(select 1 from public.bazaar_profit_share_adjustments where id=p_id and expense_id=p_expense) then return; end if;
  select * into agreement from public.bazaar_product_profit_shares where expense_id=p_expense and finalized_at is not null for update;
  if not found then raise exception 'This profit share has not been finalized.'; end if;
  report:=public.bazaar_product_performance(agreement.event_id);
  select row into product from jsonb_array_elements(report->'rows') row where row->>'id'=agreement.product_id::text;
  profit:=(product->>'profit_after_direct')::numeric;
  if profit is null or (report->>'incomplete_orders')::integer>0 then raise exception 'Profit sharing cannot be finalized while sales or cost records are incomplete.'; end if;
  next_share:=round(greatest(profit,0)*agreement.percentage/100,2);
  select coalesce(sum(profit_share_amount),0) into paid from public.bazaar_reimbursement_payments where expense_id=p_expense;
  if next_share<paid then raise exception 'The adjusted share is below the amount already paid. Review the payment before making this adjustment.'; end if;
  old_share:=bazaar_private.share_due_on(p_expense,(now() at time zone 'Asia/Manila')::date);
  insert into public.bazaar_profit_share_adjustments(id,expense_id,change,report,reason,recorded_by)
  values(p_id,p_expense,next_share-old_share,product,btrim(p_reason),auth.uid());
end $$;

revoke all on function bazaar_private.register_product_share(uuid,jsonb),bazaar_private.protect_product_share_source(),
  bazaar_private.product_share_mixed(uuid,bigint,uuid),bazaar_private.finalize_product_shares(uuid,boolean,jsonb),
  bazaar_private.share_due_on(uuid,date) from public,anon,authenticated;
revoke all on function public.record_bazaar_contributor_payment(uuid,uuid,numeric,text,date,text,text,text),
  public.bazaar_product_share_summary(uuid),public.adjust_bazaar_profit_share(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.record_bazaar_contributor_payment(uuid,uuid,numeric,text,date,text,text,text),
  public.bazaar_product_share_summary(uuid),public.adjust_bazaar_profit_share(uuid,uuid,text) to authenticated;

CREATE OR REPLACE FUNCTION public.receive_bazaar_purchase(p_id uuid, p_product text, p_batch jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  item public.products%rowtype;
  target public.products.id%type;
  prior text;
  previous_batch public.inventory_purchase_batches%rowtype;
  event_id uuid := (p_batch->>'event')::uuid;
  pack_count integer := (p_batch->>'packs')::integer;
  per_pack integer := (p_batch->>'units_per_pack')::integer;
  per_serving integer := (p_batch->>'units_per_serving')::integer;
  servings bigint;
  unit_name text := p_batch->>'unit';
  method_name text := p_batch->>'method';
  purchase numeric := (p_batch->>'purchase_cost')::numeric;
  extra numeric := coalesce((p_batch->>'production_cost')::numeric,0);
  serving_price numeric := (p_batch->>'selling_price')::numeric;
  total numeric;
  movement uuid;
  expense uuid;
  advance jsonb := p_batch->'advance';
  purchase_date date := coalesce(nullif(p_batch->>'purchase_date','')::date,(now() at time zone 'Asia/Manila')::date);
  category uuid;
  next_stock bigint;
begin
  perform bazaar_private.require_member(true);
  if p_id is null then raise exception 'A batch request ID is required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,431004));
  select m.product_id::text into prior from public.inventory_purchase_batches b
  join public.inventory_movements m on m.id=b.movement_id where b.id=p_id;
  if found then return prior; end if;
  if pack_count is null or per_pack is null or per_serving is null
     or least(pack_count,per_pack,per_serving) < 1
     or unit_name is null or unit_name not in ('pieces','cups','packs','servings')
     or method_name is null or method_name not in ('Cash','GCash')
     or purchase is null or serving_price is null or least(purchase,extra,serving_price) < 0
     or greatest(purchase,extra,serving_price) > 999999999999.99
     or scale(purchase)>2 or scale(extra)>2 or scale(serving_price)>2 then
    raise exception 'Enter valid purchase quantities, costs, and selling price.';
  end if;
  servings := pack_count::bigint*per_pack/per_serving;
  total := purchase+extra;
  if servings < 1 or total > 999999999999.99 then
    raise exception 'The purchase must yield at least one serving and fit the supported cost range.';
  end if;
  if jsonb_typeof(advance)='object' then
    purchase_date := (advance->>'date')::date;
    if purchase_date is null or purchase_date>(now() at time zone 'Asia/Manila')::date
      or event_id is null or nullif(btrim(advance->>'contributor'),'') is null or total<=0 then
      raise exception 'Enter a contributor, purchase date, bazaar, and positive amount for the personal advance.';
    end if;
  else
    advance := null;
  end if;
  if purchase_date>(now() at time zone 'Asia/Manila')::date then
    raise exception 'A purchase date cannot be in the future.';
  end if;
  perform pg_advisory_xact_lock_shared(431002);
  if event_id is not null then
    perform 1 from public.bazaar_events e where e.id=event_id and e.status in ('active','upcoming') for share;
    if not found then raise exception 'Choose an active or upcoming bazaar for the purchase.'; end if;
  end if;
  target := (jsonb_populate_record(null::public.products,jsonb_build_object('id',p_product))).id;
  select * into item from public.products where id=target for update;
  if not found then raise exception 'Product was not found.'; end if;
  perform bazaar_private.assert_product_event(item.event_id,event_id);
  if item.stock > 0 then
    select b.* into previous_batch from public.inventory_purchase_batches b
    join public.inventory_movements m on m.id=b.movement_id
    where m.product_id=target order by b.created_at desc,b.id desc limit 1;
    if found and (previous_batch.unit<>unit_name or previous_batch.units_per_serving<>per_serving) then
      raise exception 'Use the same unit and units per serving while existing stock remains.';
    end if;
  end if;
  next_stock := item.stock::bigint+servings;
  if next_stock > 2147483647 then raise exception 'The purchase exceeds the supported stock range.'; end if;

  update public.products set stock=next_stock, price=serving_price, serving_size=case when unit_name='cups' and per_serving=1 and right(item.serving_size,7)=' oz cup'
      then item.serving_size else per_serving || ' ' || unit_name end,
    configuration=case when p_batch->>'production' = 'true' then item.configuration else item.configuration ||
      jsonb_build_object('unit',unit_name,'units_per_pack',per_pack,'units_per_serving',per_serving,
        'reference_purchase_cost',purchase,'reference_additional_cost',extra) end,
    cost_per_serving=case when item.stock=0 then round(total/servings,2)
      when item.cost_per_serving is not null then round((item.stock*item.cost_per_serving+total)/next_stock,2)
    end
  where id=target;
  insert into public.inventory_movements(product_id,event_id,kind,quantity,delta,stock_after,reason,recorded_by,allocated_cost)
  values(target,event_id,case when event_id is null then 'opening' else 'addition' end,
    servings,case when event_id is null then 0 else servings end,next_stock,'Inventory purchase batch',auth.uid(),total)
  returning id into movement;
  if total>0 then expense := gen_random_uuid(); end if;
  insert into public.inventory_purchase_batches
    (id,movement_id,expense_id,unit,packs,units_per_pack,units_per_serving,servings,purchase_cost,production_cost,selling_price,prior_cost_per_serving,has_prior_cost_snapshot)
  values(p_id,movement,expense,unit_name,pack_count,per_pack,per_serving,servings,purchase,extra,serving_price,item.cost_per_serving,true);
  if expense is not null then
    insert into public.categories(kind,name) values('expense','Inventory purchases')
    on conflict (kind,lower(btrim(name))) do update set active=true returning id into category;
    insert into public.expenses(id,name,category_id,amount,record_date,purchaser,method,event_id,accounting_type,description,
      funding_source,advance_contributor,advance_notes,receipt_path,purchase_product_id)
    values(expense,left(item.product_name || ' inventory purchase',160),category,total,purchase_date,
      coalesce(btrim(advance->>'contributor'),(select display_name from public.profiles where id=auth.uid())),
      method_name,event_id,'stock_purchase',coalesce(nullif(btrim(advance->>'description'),''),'Recorded automatically from an inventory purchase batch.'),
      case when advance is not null then 'personal' end,btrim(advance->>'contributor'),nullif(btrim(advance->>'notes'),''),advance->>'receipt',target);
    perform bazaar_private.register_product_share(expense,advance);
  end if;
  return p_product;
end $function$;

create or replace function public.complete_date_bazaar(p_event uuid,p_review jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare event public.bazaar_events%rowtype; item public.products%rowtype; choice jsonb; action text;
  quantity integer; reason text; destination uuid;
begin
  perform bazaar_private.require_member(true);
  perform pg_advisory_xact_lock(431002);
  select * into event from public.bazaar_events where id=p_event for update;
  if not found then raise exception 'Bazaar was not found.'; end if;
  if event.status='completed' then return; end if;
  if event.status<>'active' then raise exception 'Only the active bazaar can be completed.'; end if;
  if jsonb_typeof(p_review) is distinct from 'object' then raise exception 'Review the remaining stock first.'; end if;
  if event.inventory_isolated then
    if (select count(*) from jsonb_object_keys(p_review-'confirm_profit_sharing'-'reviewed_profit_shares')) <>
       (select count(*) from public.products where event_id=p_event and stock>0) then
      raise exception 'The remaining stock changed. Reopen the review.';
    end if;
    for item in select * from public.products where event_id=p_event and stock>0 order by id for update loop
      choice := p_review->item.id::text;
      if (choice->>'expected')::integer is distinct from item.stock then
        raise exception 'The remaining stock changed. Reopen the review.';
      end if;
      action := choice->>'action';
      if action is null or action not in ('keep','transfer','waste','donation') then
        raise exception 'Choose what to do with the remaining stock.';
      end if;
      if action='keep' then continue; end if;
      quantity := (choice->>'quantity')::integer;
      if quantity is null or quantity not between 1 and item.stock then
        raise exception 'Enter a quantity within the remaining stock.';
      end if;
      reason := nullif(btrim(choice->>'reason'),'');
      if action in ('waste','donation') and reason is null then
        raise exception 'Enter a reason for damaged or donated stock.';
      end if;
      if length(reason)>500 then raise exception 'Use a shorter inventory reason.'; end if;
      if action='transfer' then
        destination := (choice->>'destination')::uuid;
        if not exists(select 1 from public.bazaar_events where id=destination and event_date>event.event_date) then
          raise exception 'Choose a later bazaar.';
        end if;
        perform bazaar_private.transfer_event_stock(gen_random_uuid(),item.id::text,destination,quantity,
          coalesce(reason,'Transferred during bazaar completion'),p_event);
      else
        update public.products set stock=item.stock-quantity where id=item.id;
        insert into public.inventory_movements(product_id,event_id,kind,quantity,delta,stock_after,reason,recorded_by)
        values(item.id,p_event,action,quantity,-quantity,item.stock-quantity,reason,auth.uid());
      end if;
    end loop;
    update public.products set closing_stock=stock,closing_stock_value=stock_value where event_id=p_event;
  end if;
  update public.bazaar_events set completed_by=auth.uid(),status='completed',closed_at=clock_timestamp()
    where id=p_event;
  perform bazaar_private.finalize_product_shares(p_event,p_review->'confirm_profit_sharing'='true'::jsonb,p_review->'reviewed_profit_shares');
end $$;

create or replace function public.record_bazaar_payment(p_sale uuid,p_request uuid,p_amount numeric,p_method text,p_reference text,p_paid_at timestamptz,p_refund boolean default false) returns uuid
language plpgsql security definer set search_path='' as $$
declare sale public.sales%rowtype; payment public.payments%rowtype; method_balance numeric;
  stamp timestamptz := coalesce(p_paid_at,clock_timestamp()); effective_amount numeric;
begin
  perform bazaar_private.require_member(p_refund is true);
  if p_request is null then raise exception 'A payment request ID is required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text || p_request::text,1));
  select * into payment from public.payments where recorded_by=auth.uid() and request_id=p_request;
  if found then
    if payment.sale_id <> p_sale then raise exception 'This payment request belongs to another order.'; end if;
    return payment.id;
  end if;
  if p_refund then perform pg_advisory_xact_lock_shared(431002); end if;
  select * into sale from public.sales where id=p_sale for update;
  if not found or sale.voided_at is not null then raise exception 'This order is unavailable for payments.'; end if;
  if p_amount is null or p_amount not between 0.01 and 99999999999999.99 or p_amount <> round(p_amount,2)
    or p_method is null or p_method not in ('Cash','GCash') then raise exception 'Enter a valid amount and payment method.'; end if;
  if stamp < date_trunc('minute',sale.created_at) or stamp > clock_timestamp() + interval '1 minute' then
    raise exception 'The payment time must be between the order time and the current time.';
  end if;
  stamp := greatest(stamp,sale.created_at);
  if stamp > clock_timestamp() then stamp := clock_timestamp(); end if;
  if p_refund then
    if nullif(btrim(p_reference),'') is null then raise exception 'Enter a reason for the refund.'; end if;
    select coalesce(sum(amount),0) into method_balance from public.payments where sale_id=p_sale and method=p_method and paid_at<=stamp;
    if p_amount > least(method_balance,sale.amount_paid,(select coalesce(sum(amount),0) from public.payments where sale_id=p_sale and method=p_method)) then raise exception 'The refund exceeds the amount available for this payment method.'; end if;
    effective_amount := -p_amount;
  else
    if p_amount > sale.balance then raise exception 'The payment exceeds the remaining balance.'; end if;
    effective_amount := p_amount;
  end if;
  insert into public.payments(sale_id,event_id,collection_event_id,amount,method,reference,paid_at,recorded_by,request_id)
  values(p_sale,sale.event_id,bazaar_private.collection_event(stamp),effective_amount,p_method,coalesce(btrim(p_reference),''),stamp,auth.uid(),p_request)
  returning * into payment;
  update public.sales set amount_paid=amount_paid+effective_amount where id=p_sale;
  return payment.id;
end $$;

create or replace function public.correct_bazaar_purchase_cost(p_id uuid, p_expense uuid,p_total numeric,p_date date,p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare original public.expenses%rowtype; adjustment numeric; paid numeric; difference numeric; purchase_product public.products.id%type;
begin
  perform bazaar_private.require_member(true);
  if p_id is null or p_total is null or p_total not between 0 and 999999999999.99 or scale(p_total)>2
    or p_date is null or p_date>(now() at time zone 'Asia/Manila')::date
    or nullif(btrim(p_reason),'') is null or length(btrim(p_reason))>500 then
    raise exception 'Enter a valid corrected total, date, and reason.';
  end if;
  perform pg_advisory_xact_lock_shared(431002);
  select * into original from public.expenses where id=p_expense for update;
  if not found or original.voided_at is not null or original.accounting_type<>'stock_purchase' then
    raise exception 'Select a recorded inventory purchase.';
  end if;
  perform pg_advisory_xact_lock(431007);
  if exists(select 1 from public.expenses where id=p_id and purchase_origin_id=p_expense) then return p_id; end if;
  if p_date < original.record_date or exists(select 1 from public.expenses
    where purchase_origin_id=p_expense and record_date>p_date and voided_at is null) then
    raise exception 'Use the purchase date or a date after the last correction.';
  end if;
  select coalesce(sum(amount-profit_share_amount),0) into paid from public.bazaar_reimbursement_payments where expense_id=p_expense;
  if p_total<paid then raise exception 'The corrected total cannot be lower than the amount already reimbursed.'; end if;
  select coalesce(sum(amount),0) into adjustment from public.expenses where purchase_origin_id=p_expense and voided_at is null;
  difference := p_total-original.amount-adjustment;
  if difference=0 then return null; end if;
  select m.product_id into purchase_product from public.inventory_purchase_batches b
    join public.inventory_movements m on m.id=b.movement_id where b.expense_id=p_expense;
  if not found then raise exception 'The purchase batch could not be verified.'; end if;
  insert into public.expenses(id,name,category_id,amount,record_date,purchaser,method,event_id,accounting_type,description,
    funding_source,advance_contributor,advance_notes,purchase_product_id,purchase_origin_id)
  values(p_id,left(original.name || ' cost correction',160),original.category_id,difference,p_date,original.purchaser,
    original.method,original.event_id,'stock_cost_adjustment',btrim(p_reason),original.funding_source,
    original.advance_contributor,original.advance_notes,purchase_product,p_expense);
  return p_id;
end $$;

create or replace function public.bazaar_profit_deposit_status(p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare bazaar public.bazaar_events%rowtype; started_tracking timestamptz; profit numeric;
begin
  perform bazaar_private.require_member(true);
  select * into bazaar from public.bazaar_events where id=p_event_id;
  if not found or bazaar.status<>'completed' then
    return jsonb_build_object('status','not_completed');
  end if;
  if exists(select 1 from public.bazaar_product_profit_shares where event_id=p_event_id and cancelled_at is null) then
    return jsonb_build_object('status','uses_collections');
  end if;

  select amount into profit from public.bazaar_available_funds_ledger where event_id=p_event_id and kind='profit';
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

notify pgrst,'reload schema';
commit;
