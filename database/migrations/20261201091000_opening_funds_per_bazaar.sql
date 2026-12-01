begin;

do $$
declare check_name text;
begin
  select conname into check_name from pg_constraint
  where conrelid='public.bazaar_opening_funds'::regclass and contype='c'
    and pg_get_constraintdef(oid) like '%00000000-0000-0000-0000-000000431008%';
  if check_name is not null then
    execute format('alter table public.bazaar_opening_funds drop constraint %I',check_name);
  end if;
end $$;
alter table public.bazaar_opening_funds alter column id set default gen_random_uuid();
create unique index bazaar_opening_funds_event_once on public.bazaar_opening_funds(event_id) where event_id is not null;

create or replace function public.set_bazaar_opening_funds(
  p_cash numeric,p_gcash numeric,p_date date,p_notes text,p_event_id uuid
) returns void
language plpgsql security definer set search_path='' as $$
declare
  current_opening public.bazaar_opening_funds%rowtype;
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
  values(p_cash,p_gcash,p_date,coalesce(btrim(p_notes),''),auth.uid(),p_event_id);

  insert into public.capital_contributions(contributor,kind,amount,record_date,method,event_id,notes,recorded_by)
  select 'Opening Balance','initial',funds.amount,p_date,funds.method,p_event_id,
    'Opening funds allocated to '||event_name||case when coalesce(btrim(p_notes),'')='' then '' else ': '||btrim(p_notes) end,
    auth.uid()
  from (values ('Cash'::text,p_cash),('GCash'::text,p_gcash)) as funds(method,amount)
  where funds.amount>0;
end $$;
revoke all on function public.set_bazaar_opening_funds(numeric,numeric,date,text,uuid) from public,anon,authenticated;
grant execute on function public.set_bazaar_opening_funds(numeric,numeric,date,text,uuid) to authenticated;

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
  -- Event opening funds already appear in the capital ledger.
  select * into snapshot from public.bazaar_opening_funds where event_id is null;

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
    'configured',snapshot.id is not null,'effective_date',snapshot.effective_date,'notes',snapshot.notes,'event_id',snapshot.event_id,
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

create or replace function public.record_bazaar_funds_adjustment(
  p_id uuid,p_kind text,p_cash numeric,p_gcash numeric,p_date date,p_reason text
) returns void language plpgsql security definer set search_path='' as $$
declare cutoff date; balances jsonb;
begin
  perform bazaar_private.require_member(true);
  if p_id is null or p_kind not in ('adjustment','transfer') or p_kind is null
    or p_cash is null or p_gcash is null or greatest(abs(p_cash),abs(p_gcash))>999999999999.99
    or scale(p_cash)>2 or scale(p_gcash)>2 or p_date is null
    or p_date>(now() at time zone 'Asia/Manila')::date or coalesce(length(btrim(p_reason)),0) not between 1 and 500 then
    raise exception 'Enter a valid movement, effective date, and reason.';
  end if;
  perform pg_advisory_xact_lock(431007);
  if exists(select 1 from public.bazaar_funds_adjustments where id=p_id) then return; end if;
  select effective_date into cutoff from public.bazaar_opening_funds where event_id is null;
  if not found or p_date<cutoff then raise exception 'Enter an adjustment on or after the opening balance date.'; end if;
  if p_kind='transfer' then
    balances := public.bazaar_available_funds(null,p_date);
    if (p_cash<0 and (balances->>'cash')::numeric < -p_cash)
      or (p_gcash<0 and (balances->>'gcash')::numeric < -p_gcash) then
      raise exception 'The source account has insufficient funds on that date.';
    end if;
  end if;
  insert into public.bazaar_funds_adjustments(id,kind,cash_delta,gcash_delta,record_date,reason,recorded_by)
  values(p_id,p_kind,p_cash,p_gcash,p_date,btrim(p_reason),auth.uid());
end $$;

notify pgrst,'reload schema';
commit;
