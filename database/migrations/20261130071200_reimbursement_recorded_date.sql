begin;

create or replace view public.bazaar_reimbursement_payables with (security_invoker=true) as
select e.id,e.advance_contributor as contributor,e.name,e.description,e.advance_notes as notes,
  e.event_id,e.record_date,e.receipt_path,e.amount as advanced,
  coalesce(p.total,0) as reimbursed,e.amount-coalesce(p.total,0) as remaining,
  case when p.total is null then 'Unpaid' when p.total=e.amount then 'Fully Reimbursed' else 'Partially Paid' end as status,
  e.created_at as recorded_at
from public.expenses e left join lateral (
  select sum(amount) as total from public.bazaar_reimbursement_payments where expense_id=e.id
) p on true
where e.funding_source='personal' and e.voided_at is null;
notify pgrst,'reload schema';
commit;
