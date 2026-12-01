begin;

alter table public.expenses
  add column purchase_origin_id uuid references public.expenses(id),
  drop constraint expenses_amount_check,
  drop constraint expenses_accounting_type_check,
  add constraint bazaar_expense_type check (accounting_type in ('operating','stock_purchase','stock_cost_adjustment')),
  add constraint bazaar_expense_amount check (
    (accounting_type <> 'stock_cost_adjustment' and amount between 0.01 and 999999999999.99 and purchase_origin_id is null)
    or (accounting_type = 'stock_cost_adjustment' and amount <> 0 and abs(amount)<=999999999999.99 and purchase_origin_id is not null)
  );
create index bazaar_expense_adjustment_source on public.expenses(purchase_origin_id) where purchase_origin_id is not null;

create function bazaar_private.protect_purchase_adjustment() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.purchase_origin_id is not null or exists(select 1 from public.expenses
    where purchase_origin_id=old.id and voided_at is null) then
    raise exception 'Use an audited purchase cost adjustment to correct this record.';
  end if;
  return new;
end $$;
create trigger bazaar_keep_purchase_adjustments before update on public.expenses
for each row execute function bazaar_private.protect_purchase_adjustment();

create function public.correct_bazaar_purchase_cost(p_id uuid, p_expense uuid,p_total numeric,p_date date,p_reason text) returns uuid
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
  select coalesce(sum(amount),0) into paid from public.bazaar_reimbursement_payments where expense_id=p_expense;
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

-- The original advance remains the only payable. Its principal includes signed corrections.
create or replace view public.bazaar_reimbursement_payables with (security_invoker=true) as
select e.id,e.advance_contributor as contributor,e.name,e.description,e.advance_notes as notes,
  e.event_id,e.record_date,e.receipt_path, (e.amount + coalesce(c.total,0))::numeric(14,2) as advanced,
  coalesce(p.total,0) as reimbursed, e.amount+coalesce(c.total,0)-coalesce(p.total,0) as remaining,
  case when coalesce(p.total,0)=e.amount+coalesce(c.total,0) then 'Fully Reimbursed'
    when p.total is null then 'Unpaid' else 'Partially Paid' end as status,
  e.created_at as recorded_at
from public.expenses e
left join lateral (select sum(amount) as total from public.bazaar_reimbursement_payments where expense_id=e.id) p on true
left join lateral (select sum(amount) as total from public.expenses where purchase_origin_id=e.id and voided_at is null) c on true
where e.funding_source='personal' and e.voided_at is null and e.purchase_origin_id is null;

create or replace function public.record_bazaar_reimbursement(
  p_id uuid,p_expense uuid,p_amount numeric,p_method text,p_date date,p_reference text,p_notes text
) returns void language plpgsql security definer set search_path='' as $$
declare principal public.expenses%rowtype; paid numeric; adjustments numeric;
begin
  perform bazaar_private.require_member(true);
  if p_id is null or p_expense is null or p_amount is null or p_amount not between 0.01 and 999999999999.99
    or scale(p_amount)>2 or p_method is null or p_method not in ('Cash','GCash') or p_date is null
    or p_date>(now() at time zone 'Asia/Manila')::date then
    raise exception 'Enter a valid reimbursement amount, method, and date.';
  end if;
  perform pg_advisory_xact_lock(431007);
  if exists(select 1 from public.bazaar_reimbursement_payments where id=p_id) then
    if exists(select 1 from public.bazaar_reimbursement_payments where id=p_id and expense_id=p_expense
              and amount=p_amount and method=p_method and payment_date=p_date) then return; end if;
    raise exception 'This reimbursement request was already used.';
  end if;
  select * into principal from public.expenses where id=p_expense and funding_source='personal' and voided_at is null;
  if not found then raise exception 'The personal advance is unavailable.'; end if;
  if p_date<principal.record_date then raise exception 'Reimbursement cannot be dated before the purchase.'; end if;
  select coalesce(sum(amount),0) into paid from public.bazaar_reimbursement_payments where expense_id=p_expense;
  select coalesce(sum(amount),0) into adjustments from public.expenses
    where purchase_origin_id=p_expense and record_date<=p_date and voided_at is null;
  if p_amount>principal.amount+adjustments-paid then raise exception 'The payment exceeds the outstanding reimbursement.'; end if;

  insert into public.bazaar_reimbursement_payments(id,expense_id,amount,method,payment_date,reference,notes,recorded_by)
  values(p_id,p_expense,p_amount,p_method,p_date,coalesce(btrim(p_reference),''),coalesce(btrim(p_notes),''),auth.uid());
end $$;

revoke all on function bazaar_private.protect_purchase_adjustment() from public,anon,authenticated;
revoke all on function public.correct_bazaar_purchase_cost(uuid,uuid,numeric,date,text) from public,anon,authenticated;
grant execute on function public.correct_bazaar_purchase_cost(uuid,uuid,numeric,date,text) to authenticated;

notify pgrst,'reload schema';
commit;
