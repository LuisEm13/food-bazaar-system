begin;

alter table public.expenses
  drop constraint expenses_funding_source_check,
  add constraint expenses_funding_source_check check (funding_source in ('capital','sales','personal')),
  add column advance_contributor text check (length(btrim(advance_contributor)) between 1 and 160),
  add column advance_notes text check (length(advance_notes)<=500),
  add constraint expenses_personal_advance_fields check (
    (funding_source is not distinct from 'personal' and advance_contributor is not null and event_id is not null)
    or (funding_source is distinct from 'personal' and advance_contributor is null and advance_notes is null)
  );
grant insert(advance_contributor,advance_notes),update(advance_contributor,advance_notes) on public.expenses to authenticated;

create table public.bazaar_reimbursement_payments (
  id uuid primary key,
  expense_id uuid not null references public.expenses(id),
  amount numeric(14,2) not null check (amount>0),
  method text not null check (method in ('Cash','GCash')),
  payment_date date not null,
  reference text not null default '' check (length(reference)<=160),
  notes text not null default '' check (length(notes)<=500),
  recorded_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now()
);
create index bazaar_reimbursement_expense on public.bazaar_reimbursement_payments(expense_id,payment_date);
create index bazaar_reimbursement_date on public.bazaar_reimbursement_payments(payment_date);
alter table public.bazaar_reimbursement_payments enable row level security;
revoke all on public.bazaar_reimbursement_payments from public,anon,authenticated;
grant select on public.bazaar_reimbursement_payments to authenticated;
create policy bazaar_reimbursement_read on public.bazaar_reimbursement_payments for select to authenticated using ((select bazaar_private.admin()));
create trigger bazaar_audit after insert on public.bazaar_reimbursement_payments for each row execute function bazaar_private.audit();

-- The expense is the payable principal. Payments are recorded separately.
create view public.bazaar_reimbursement_payables with (security_invoker=true) as
select e.id,e.advance_contributor as contributor,e.name,e.description,e.advance_notes as notes,
  e.event_id,e.record_date,e.receipt_path,e.amount as advanced,
  coalesce(p.total,0) as reimbursed,e.amount-coalesce(p.total,0) as remaining,
  case when p.total is null then 'Unpaid' when p.total=e.amount then 'Fully Reimbursed' else 'Partially Paid' end as status
from public.expenses e left join lateral (
  select sum(amount) as total from public.bazaar_reimbursement_payments where expense_id=e.id
) p on true
where e.funding_source='personal' and e.voided_at is null;
revoke all on public.bazaar_reimbursement_payables from public,anon,authenticated;
grant select on public.bazaar_reimbursement_payables to authenticated;

create function bazaar_private.protect_reimbursed_expense() returns trigger
language plpgsql security definer set search_path='' as $$
declare paid numeric; first_payment date;
begin
  perform pg_advisory_xact_lock(431007);
  if old.funding_source is distinct from 'personal' then return new; end if;
  select sum(amount),min(payment_date) into paid,first_payment
  from public.bazaar_reimbursement_payments where expense_id=old.id;
  if paid is not null and (
    new.voided_at is not null or new.funding_source is distinct from 'personal'
    or new.advance_contributor is distinct from old.advance_contributor
    or new.event_id is distinct from old.event_id or new.amount<paid or new.record_date>first_payment
  ) then
    raise exception 'This advance has reimbursement payments. Keep its contributor and bazaar, and do not reduce it below what was paid.';
  end if;
  return new;
end $$;
create trigger bazaar_protect_reimbursed_expense before update on public.expenses
for each row execute function bazaar_private.protect_reimbursed_expense();
revoke all on function bazaar_private.protect_reimbursed_expense() from public,anon,authenticated;

create function public.record_bazaar_reimbursement(
  p_id uuid,p_expense uuid,p_amount numeric,p_method text,p_date date,p_reference text,p_notes text
) returns void language plpgsql security definer set search_path='' as $$
declare principal public.expenses%rowtype; paid numeric;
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
  if p_amount>principal.amount-paid then raise exception 'The payment exceeds the outstanding reimbursement.'; end if;

  insert into public.bazaar_reimbursement_payments(id,expense_id,amount,method,payment_date,reference,notes,recorded_by)
  values(p_id,p_expense,p_amount,p_method,p_date,coalesce(btrim(p_reference),''),coalesce(btrim(p_notes),''),auth.uid());
end $$;
revoke all on function public.record_bazaar_reimbursement(uuid,uuid,numeric,text,date,text,text) from public,anon,authenticated;
grant execute on function public.record_bazaar_reimbursement(uuid,uuid,numeric,text,date,text,text) to authenticated;

create or replace function public.receive_bazaar_purchase(p_id uuid,p_product text,p_batch jsonb) returns text
language plpgsql security definer set search_path='' as $$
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
  purchase_date date := (now() at time zone 'Asia/Manila')::date;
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
  perform pg_advisory_xact_lock_shared(431002);
  if event_id is not null then
    perform 1 from public.bazaar_events e where e.id=event_id and e.status in ('active','upcoming') for share;
    if not found then raise exception 'Choose an active or upcoming bazaar for the purchase.'; end if;
  end if;
  target := (jsonb_populate_record(null::public.products,jsonb_build_object('id',p_product))).id;
  select * into item from public.products where id=target for update;
  if not found then raise exception 'Product was not found.'; end if;
  if event_id is null and item.stock > 0 then
    raise exception 'Choose a bazaar for purchases of products that already have stock.';
  end if;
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
    cost_per_serving=case when item.stock=0 then round(total/servings,2)
      when item.cost_per_serving is not null then round((item.stock*item.cost_per_serving+total)/next_stock,2)
    end
  where id=target;
  insert into public.inventory_movements(product_id,event_id,kind,quantity,delta,stock_after,reason,recorded_by)
  values(target,event_id,case when event_id is null then 'opening' else 'addition' end,
    servings,case when event_id is null then 0 else servings end,next_stock,'Inventory purchase batch',auth.uid())
  returning id into movement;
  if total>0 then expense := gen_random_uuid(); end if;
  insert into public.inventory_purchase_batches
    (id,movement_id,expense_id,unit,packs,units_per_pack,units_per_serving,servings,purchase_cost,production_cost,selling_price,prior_cost_per_serving,has_prior_cost_snapshot)
  values(p_id,movement,expense,unit_name,pack_count,per_pack,per_serving,servings,purchase,extra,serving_price,item.cost_per_serving,true);
  if expense is not null then
    insert into public.categories(kind,name) values('expense','Inventory purchases')
    on conflict (kind,lower(btrim(name))) do update set active=true returning id into category;
    insert into public.expenses(id,name,category_id,amount,record_date,purchaser,method,event_id,accounting_type,description,
      funding_source,advance_contributor,advance_notes,receipt_path)
    values(expense,left(item.product_name || ' inventory purchase',160),category,total,purchase_date,
      coalesce(btrim(advance->>'contributor'),(select display_name from public.profiles where id=auth.uid())),
      method_name,event_id,'stock_purchase',coalesce(nullif(btrim(advance->>'description'),''),'Recorded automatically from an inventory purchase batch.'),
      case when advance is not null then 'personal' end,btrim(advance->>'contributor'),nullif(btrim(advance->>'notes'),''),advance->>'receipt');
  end if;
  return p_product;
end $$;

create function public.save_bazaar_produced_product(
  p_values jsonb,p_id uuid,p_event uuid,p_ingredients jsonb,p_quantity integer,
  p_cup_size numeric,p_additional_cost numeric,p_product text,p_advance jsonb
) returns text
language plpgsql security definer set search_path='' as $$
declare
  category_name text;
  ingredient jsonb;
  ingredient_name text;
  ingredient_cost numeric;
  cost_total numeric := 0;
  normalized jsonb := '[]'::jsonb;
  unit_name text;
  serving_label text;
  product_id text;
  existing public.products%rowtype;
  prior_cup_size numeric;
begin
  perform bazaar_private.require_member(true);
  if p_id is null then raise exception 'A batch request ID is required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,431004));
  select m.product_id::text into product_id from public.inventory_purchase_batches b
  join public.inventory_movements m on m.id=b.movement_id where b.id=p_id;
  if found then return product_id; end if;

  select lower(btrim(name)) into category_name from public.categories
  where id=(p_values->>'category_id')::uuid and kind='product' and active;
  if category_name is null or category_name not in ('food','dessert','desserts','drink','drinks') then
    raise exception 'Choose an active Food, Dessert, or Drinks category.';
  end if;
  if category_name in ('drink','drinks') then
    if p_cup_size is null or p_cup_size not between 0.01 and 999.99 or scale(p_cup_size)>2 then
      raise exception 'Enter a valid cup size in ounces.';
    end if;
    unit_name := 'cups';
    serving_label := trim_scale(p_cup_size)::text || ' oz cup';
  else
    unit_name := 'servings';
    serving_label := '1 serving';
    p_cup_size := null;
  end if;
  if p_quantity is null or p_quantity<1 then raise exception 'Enter the number of cups or servings produced.'; end if;
  if jsonb_typeof(p_ingredients) is distinct from 'array' then raise exception 'Enter the ingredients and their costs.'; end if;
  if jsonb_array_length(p_ingredients) not between 1 and 100 then raise exception 'Enter between 1 and 100 ingredients.'; end if;

  for ingredient in select value from jsonb_array_elements(p_ingredients) loop
    ingredient_name := btrim(ingredient->>'name');
    ingredient_cost := (ingredient->>'cost')::numeric;
    if ingredient_name is null or length(ingredient_name) not between 1 and 120 or
       ingredient_cost is null or ingredient_cost not between 0 and 999999999999.99 or scale(ingredient_cost)>2 then
      raise exception 'Enter a valid name and cost for each ingredient.';
    end if;
    cost_total := cost_total + ingredient_cost;
    normalized := normalized || jsonb_build_array(jsonb_build_object('name',ingredient_name,'cost',ingredient_cost));
  end loop;

  if p_product is not null then
    perform pg_advisory_xact_lock_shared(431002);
    if p_event is not null then
      perform 1 from public.bazaar_events where id=p_event and status in ('active','upcoming') for share;
      if not found then raise exception 'Choose an active or upcoming bazaar.'; end if;
    end if;
    select * into existing from public.products where id::text=p_product for update;
    if not found then raise exception 'Product was not found.'; end if;
    if existing.stock>0 and p_cup_size is not null then
      select b.cup_size_oz into prior_cup_size from public.inventory_purchase_batches b
      join public.inventory_movements m on m.id=b.movement_id
      where m.product_id=existing.id and b.cup_size_oz is not null
      order by b.created_at desc,b.id desc limit 1;
      if found and prior_cup_size<>p_cup_size then
        raise exception 'Use the same cup size while existing stock remains.';
      end if;
    end if;
  end if;

  product_id := public.save_bazaar_catalog_product(
    p_values || jsonb_build_object('serving_size',serving_label),
    p_product,p_id,
    jsonb_build_object('event',p_event,'unit',unit_name,'method','Cash','packs',1,
      'units_per_pack',p_quantity,'units_per_serving',1,'purchase_cost',cost_total,
      'production_cost',coalesce(p_additional_cost,0),'selling_price',p_values->>'price','advance',p_advance)
  );
  update public.inventory_purchase_batches set ingredients=normalized,cup_size_oz=p_cup_size where id=p_id;
  update public.products p set serving_size=serving_label where p.id::text=product_id;
  return product_id;
end $$;

revoke all on function public.save_bazaar_produced_product(jsonb,uuid,uuid,jsonb,integer,numeric,numeric,text,jsonb) from public,anon,authenticated;
grant execute on function public.save_bazaar_produced_product(jsonb,uuid,uuid,jsonb,integer,numeric,numeric,text,jsonb) to authenticated;

create function bazaar_private.reimbursement_totals(p_event uuid,p_to date) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('advanced',coalesce(sum(e.amount),0),'reimbursed',coalesce(sum(p.total),0),
    'outstanding',coalesce(sum(e.amount-coalesce(p.total,0)),0))
  from public.expenses e left join lateral (
    select coalesce(sum(amount),0) as total from public.bazaar_reimbursement_payments
    where expense_id=e.id and payment_date<=p_to
  ) p on true
  where e.funding_source='personal' and e.voided_at is null and e.record_date<=p_to
    and (p_event is null or e.event_id=p_event)
$$;
revoke all on function bazaar_private.reimbursement_totals(uuid,date) from public,anon,authenticated;

create or replace function public.bazaar_available_funds(p_from date default null,p_to date default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  snapshot public.bazaar_opening_funds%rowtype;
  through date := coalesce(p_to,(now() at time zone 'Asia/Manila')::date);
  output jsonb;
  obligations jsonb;
begin
  perform bazaar_private.require_member(true);
  if p_from > through then raise exception 'The end date must follow the start date.'; end if;
  select * into snapshot from public.bazaar_opening_funds;

  with movements as (
    select record_date as date,method,
      case when kind='return' then 'outflows' else 'capital' end as kind,
      case when kind='return' then -amount else amount end as value
    from public.capital_contributions where voided_at is null
      and (kind in ('initial','additional','return') or (snapshot.id is null and source_previous_id is not null))
      and (snapshot.id is null or record_date>snapshot.effective_date) and record_date<=through
    union all
    select (paid_at at time zone 'Asia/Manila')::date,method,'collected',amount
    from public.payments
    where (snapshot.id is null or paid_at >= ((snapshot.effective_date+1)::timestamp at time zone 'Asia/Manila'))
      and paid_at < ((through+1)::timestamp at time zone 'Asia/Manila')
    union all
    select record_date,method,'expenses',-amount from public.expenses
      where voided_at is null and funding_source is distinct from 'personal'
        and (snapshot.id is null or record_date>snapshot.effective_date) and record_date<=through
    union all
    select payment_date,method,'reimbursements',-amount from public.bazaar_reimbursement_payments
      where (snapshot.id is null or payment_date>snapshot.effective_date) and payment_date<=through
    union all
    select a.record_date,entry.method,case when a.kind='transfer' then 'transfers' else 'adjustments' end,entry.delta
    from public.bazaar_funds_adjustments a cross join lateral
      (values ('Cash',a.cash_delta),('GCash',a.gcash_delta)) entry(method,delta)
    where a.record_date<=through and a.record_date>=snapshot.effective_date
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
    'configured',snapshot.id is not null,'effective_date',snapshot.effective_date,'notes',snapshot.notes,
    'before_cutoff',coalesce(through<snapshot.effective_date,false),
    'opening_cash',seed_cash,'opening_gcash',seed_gcash,'opening_total',seed_cash+seed_gcash,
    'cash',seed_cash+current_cash,'gcash',seed_gcash+current_gcash,'available',seed_cash+seed_gcash+current_cash+current_gcash,
    'starting_cash',seed_cash+prior_cash,'starting_gcash',seed_gcash+prior_gcash,
    'movements',coalesce((select jsonb_object_agg(kind,jsonb_build_object('cash',f.cash,'gcash',f.gcash,'total',f.cash+f.gcash)) from flow f),'{}'::jsonb)
  ) into output from totals cross join base;
  obligations := bazaar_private.reimbursement_totals(null,through);
  return output || jsonb_build_object('personal_advances',obligations->'advanced',
    'reimbursed',obligations->'reimbursed','outstanding_reimbursements',obligations->'outstanding',
    'funds_after_obligations',(output->>'available')::numeric-(obligations->>'outstanding')::numeric);
end $$;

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
    not exists(select 1 from valid_items where unit_cost is null) as complete_cost,
    (select coalesce(sum(quantity*unit_cost),0) from valid_items) as cost,
    (external_capital+transfers_in) as capital, external_capital, transfers_in, transfers_out, capital_transfers_out, capital_returns,
    (select coalesce(sum(amount),0) from valid_expenses where funding_source='capital') as capital_expenses,
    (select coalesce(sum(amount),0) from valid_expenses where funding_source is null) as unassigned_expenses,
    (select coalesce(sum(amount),0) from valid_payments) as collected,
    (select coalesce(sum(amount),0) from valid_expenses) as expenses,
    (select coalesce(sum(amount),0) from valid_reimbursements) as reimbursement_outflows,
    (select coalesce(sum(amount),0) from valid_expenses where accounting_type='operating') as operating,
    capital_cash +
    (select coalesce(sum(amount),0) from valid_payments where method='Cash') -
    (select coalesce(sum(amount),0) from valid_expenses where method='Cash' and funding_source is distinct from 'personal') -
    (select coalesce(sum(amount),0) from valid_reimbursements where method='Cash') as cash,
    capital_gcash +
    (select coalesce(sum(amount),0) from valid_payments where method='GCash') -
    (select coalesce(sum(amount),0) from valid_expenses where method='GCash' and funding_source is distinct from 'personal') -
    (select coalesce(sum(amount),0) from valid_reimbursements where method='GCash') as gcash
    from capital_totals
  )
  select to_jsonb(a) || jsonb_build_object('available',cash+gcash,
    'remaining_capital',capital-capital_expenses-capital_returns-capital_transfers_out,
    'gross',case when complete_cost then sales-cost end,
    'profit',case when complete_cost then sales-cost-operating end)
  into output from aggregates a;
  return output || jsonb_build_object('outstanding_reimbursements',
    bazaar_private.reimbursement_totals(p_event,coalesce(p_to,(now() at time zone 'Asia/Manila')::date))->'outstanding');
end $$;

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
    select coalesce(sum(amount) filter (where funding_source is distinct from 'personal'),0) as total,
      coalesce(sum(amount) filter (where funding_source='capital'),0) as capital,
      coalesce(sum(amount) filter (where funding_source='sales'),0) as sales
    from public.expenses where event_id=origin and method=new.method
      and voided_at is null and record_date<=new.record_date
  ), collections as (
    select coalesce(sum(amount),0) as total from public.payments
    where collection_event_id=origin and method=new.method
      and paid_at < (new.record_date+1)::timestamp at time zone 'Asia/Manila'
  )
  select f.capital-s.capital,c.total-s.sales-f.sales_used,f.net+c.total-s.total-(select coalesce(sum(p.amount),0)
    from public.bazaar_reimbursement_payments p join public.expenses e on e.id=p.expense_id
    where e.event_id=origin and p.method=new.method and p.payment_date<=new.record_date)
  into capital_balance,sales_balance,cash_balance from funds f cross join spending s cross join collections c;
  if new.amount>cash_balance or (new.source_funding='sales' and new.amount>sales_balance)
      or ((new.kind='return' or new.source_funding='capital') and new.amount>capital_balance) then
    raise exception 'The source bazaar has insufficient funds for this payment method and funding source.';
  end if;
  return new;
end $$;

notify pgrst,'reload schema';

commit;
