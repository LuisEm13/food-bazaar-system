begin;

alter table public.previous_bazaar_balances
  add column previous_bazaar_id uuid references public.previous_bazaar_summaries(id) on delete set null,
  add column previous_bazaar_name text;
create index previous_bazaar_balance_summary on public.previous_bazaar_balances(previous_bazaar_id)
  where previous_bazaar_id is not null;

create or replace view public.bazaar_previous_receivables with (security_invoker=true) as
select b.id,b.customer_id,b.event_id,b.bazaar_date,b.original_amount,b.previously_paid,b.opening_balance,
  b.notes,b.purchased_items,b.recorded_by,b.created_at,b.updated_at,b.correction_reason,b.voided_at,
  coalesce(p.collected,0) as collected,b.opening_balance-coalesce(p.collected,0) as balance,
  case when b.voided_at is not null then 'voided'
    when b.opening_balance=coalesce(p.collected,0) then 'paid'
    when b.previously_paid+coalesce(p.collected,0)>0 then 'partial' else 'unpaid' end as status,
  b.previous_bazaar_id,b.previous_bazaar_name
from public.previous_bazaar_balances b
left join lateral (select sum(a.amount) as collected from public.previous_bazaar_allocations a where a.balance_id=b.id) p on true;

create function bazaar_private.save_previous_receivable(
  p_id uuid,p_customer uuid,p_customer_name text,p_event uuid,p_date date,
  p_original numeric,p_previously_paid numeric,p_opening numeric,p_notes text,p_items text,p_reason text,
  p_previous uuid,p_from_history boolean
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  existing public.previous_bazaar_balances%rowtype;
  customer uuid := p_customer;
  selected_name text := regexp_replace(btrim(coalesce(p_customer_name,'')),'[[:space:]]+',' ','g');
  target_date date;
  previous_name text;
  today date := (now() at time zone 'Asia/Manila')::date;
  collected numeric;
  paid numeric := coalesce(p_previously_paid,0);
begin
  perform bazaar_private.require_member(true);
  perform pg_advisory_xact_lock(431007);
  if p_id is null or p_opening is null or p_opening<=0 or p_opening>99999999999999.99
    or p_opening<>round(p_opening,2) or paid<0 or paid<>round(paid,2) or paid>99999999999999.99
    or (p_original is null and paid<>0)
    or (p_original is not null and (p_original<>round(p_original,2) or p_original>99999999999999.99 or p_original-paid<>p_opening)) then
    raise exception 'Enter a positive outstanding balance with valid amounts to the nearest centavo.';
  end if;

  select * into existing from public.previous_bazaar_balances where id=p_id for update;
  if existing.voided_at is not null then raise exception 'This previous balance was voided.'; end if;
  if p_from_history and p_previous is null then
    if p_reason is null or existing.id is null then raise exception 'Choose a record from Previous Bazaars.'; end if;
    p_previous := existing.previous_bazaar_id;
    p_event := existing.event_id;
    p_date := existing.bazaar_date;
  end if;

  -- Preserve the original historical date and name if the record is resaved after the summary changes.
  if p_previous is not null then
    if p_previous=existing.previous_bazaar_id then
      p_date := existing.bazaar_date;
      previous_name := existing.previous_bazaar_name;
    else
      select s.event_date,s.name into p_date,previous_name
      from public.previous_bazaar_summaries s where s.id=p_previous for share;
      if not found or p_date>today then raise exception 'Choose an available record from Previous Bazaars.'; end if;
    end if;
    p_event := null;
  elsif existing.id is not null and (p_event,p_date) is not distinct from (existing.event_id,existing.bazaar_date) then
    p_previous := existing.previous_bazaar_id;
    previous_name := existing.previous_bazaar_name;
  elsif p_date is null then raise exception 'Choose the original bazaar date.';
  elsif p_event is not null then
    select event_date into target_date from public.bazaar_events where id=p_event and status='completed' for share;
    if not found or target_date<>p_date or p_date>today then raise exception 'Choose a completed bazaar with the original date.'; end if;
  elsif p_date>=today then raise exception 'Enter an original date before today or select a completed bazaar.'; end if;

  if existing.id is not null then
    if p_reason is null then
      if existing.recorded_by=auth.uid() and (existing.event_id,existing.bazaar_date,existing.original_amount,
          existing.previously_paid,existing.opening_balance,existing.notes,existing.purchased_items,existing.previous_bazaar_id)
        is not distinct from (p_event,p_date,p_original,paid,p_opening,coalesce(p_notes,''),coalesce(p_items,''),p_previous)
        and (existing.customer_id=p_customer or (p_customer is null and exists (
          select 1 from public.customers where id=existing.customer_id and lower(name)=lower(selected_name)
        ))) then return existing.id; end if;
      raise exception 'This balance request was already used.';
    end if;
    if btrim(p_reason)='' or char_length(p_reason)>500 then raise exception 'Enter a correction reason of up to 500 characters.'; end if;
    if existing.customer_id is distinct from customer then raise exception 'The customer cannot be changed. Void and add a new balance if eligible.'; end if;
    select coalesce(sum(amount),0) into collected from public.previous_bazaar_allocations where balance_id=p_id;
    if p_opening<collected then raise exception 'The opening balance cannot be less than collections already recorded.'; end if;
    if collected>0 and (existing.event_id,existing.bazaar_date,existing.previous_bazaar_id) is distinct from (p_event,p_date,p_previous) then
      raise exception 'The original bazaar cannot be changed after a payment.';
    end if;
  elsif p_reason is not null then raise exception 'Previous balance not found.';
  end if;

  if customer is null then
    if char_length(selected_name) not between 1 and 160 then raise exception 'Enter a customer name.'; end if;
    if exists (select 1 from public.customers where lower(regexp_replace(btrim(name),'[[:space:]]+',' ','g'))=lower(selected_name)) then
      raise exception 'That name already exists. Select the customer from the suggestions.';
    end if;
    insert into public.customers(name) values(selected_name) returning id into customer;
  else
    select name into selected_name from public.customers where id=customer;
    if not found then raise exception 'Choose an existing customer.'; end if;
  end if;

  if exists (
    select 1 from public.sales s join public.bazaar_events e on e.id=s.event_id
    where s.voided_at is null and s.balance>0 and (e.event_date=p_date or (s.created_at at time zone 'Asia/Manila')::date=p_date)
      and (s.customer_id=customer or (s.customer_id is null and lower(regexp_replace(btrim(s.customer_name),'[[:space:]]+',' ','g'))=
        lower(regexp_replace(btrim(selected_name),'[[:space:]]+',' ','g'))))
  ) then raise exception 'This customer already has an unpaid order on that date. Collect it from the existing order.'; end if;

  insert into public.previous_bazaar_balances(id,customer_id,event_id,bazaar_date,original_amount,previously_paid,opening_balance,
    notes,purchased_items,correction_reason,previous_bazaar_id,previous_bazaar_name)
  values (p_id,customer,p_event,p_date,p_original,paid,p_opening,coalesce(p_notes,''),coalesce(p_items,''),nullif(btrim(p_reason),''),
    p_previous,previous_name)
  on conflict (id) do update set event_id=excluded.event_id,bazaar_date=excluded.bazaar_date,original_amount=excluded.original_amount,
    previously_paid=excluded.previously_paid,opening_balance=excluded.opening_balance,notes=excluded.notes,
    purchased_items=excluded.purchased_items,correction_reason=excluded.correction_reason,
    previous_bazaar_id=excluded.previous_bazaar_id,previous_bazaar_name=excluded.previous_bazaar_name;
  return p_id;
exception when unique_violation then
  raise exception 'A previous balance for this customer and bazaar date already exists. Open that record to correct the amount.';
end $$;

create or replace function public.save_previous_bazaar_balance(
  p_id uuid,p_customer uuid,p_customer_name text,p_event uuid,p_date date,
  p_original numeric,p_previously_paid numeric,p_opening numeric,p_notes text,p_items text,p_reason text default null
) returns uuid language sql security definer set search_path='' as $$
  select bazaar_private.save_previous_receivable(p_id,p_customer,p_customer_name,p_event,p_date,p_original,
    p_previously_paid,p_opening,p_notes,p_items,p_reason,null,false);
$$;

create function public.save_previous_history_balance(
  p_id uuid,p_customer uuid,p_customer_name text,p_previous uuid,
  p_original numeric,p_previously_paid numeric,p_opening numeric,p_notes text,p_items text,p_reason text default null
) returns uuid language sql security definer set search_path='' as $$
  select bazaar_private.save_previous_receivable(p_id,p_customer,p_customer_name,null,null,p_original,
    p_previously_paid,p_opening,p_notes,p_items,p_reason,p_previous,true);
$$;

revoke all on function bazaar_private.save_previous_receivable(uuid,uuid,text,uuid,date,numeric,numeric,numeric,text,text,text,uuid,boolean)
  from public,anon,authenticated;
revoke all on function public.save_previous_history_balance(uuid,uuid,text,uuid,numeric,numeric,numeric,text,text,text)
  from public,anon,authenticated;
grant execute on function public.save_previous_history_balance(uuid,uuid,text,uuid,numeric,numeric,numeric,text,text,text)
  to authenticated;

notify pgrst,'reload schema';
commit;
