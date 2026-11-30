begin;

create table public.bazaar_opening_funds (
  id uuid primary key default '00000000-0000-0000-0000-000000431008'
    check (id='00000000-0000-0000-0000-000000431008'),
  cash numeric(14,2) not null check (cash>=0),
  gcash numeric(14,2) not null check (gcash>=0),
  effective_date date not null,
  notes text not null default '' check (length(notes)<=500),
  recorded_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now()
);
create table public.bazaar_funds_adjustments (
  id uuid primary key,
  kind text not null check (kind in ('adjustment','transfer')),
  cash_delta numeric(14,2) not null,
  gcash_delta numeric(14,2) not null,
  record_date date not null,
  reason text not null check (length(btrim(reason)) between 1 and 500),
  recorded_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  check ((kind='adjustment' and ((cash_delta=0)<>(gcash_delta=0))) or
    (kind='transfer' and cash_delta<>0 and cash_delta+gcash_delta=0))
);
create index bazaar_funds_adjustment_date on public.bazaar_funds_adjustments(record_date,created_at);

alter table public.bazaar_opening_funds enable row level security;
alter table public.bazaar_funds_adjustments enable row level security;
revoke all on public.bazaar_opening_funds,public.bazaar_funds_adjustments from public,anon,authenticated;
grant select on public.bazaar_opening_funds,public.bazaar_funds_adjustments to authenticated;
create policy bazaar_opening_funds_read on public.bazaar_opening_funds for select to authenticated using ((select bazaar_private.admin()));
create policy bazaar_funds_adjustments_read on public.bazaar_funds_adjustments for select to authenticated using ((select bazaar_private.admin()));
create trigger bazaar_audit after insert on public.bazaar_opening_funds for each row execute function bazaar_private.audit();
create trigger bazaar_audit after insert on public.bazaar_funds_adjustments for each row execute function bazaar_private.audit();

create function public.set_bazaar_opening_funds(p_cash numeric,p_gcash numeric,p_date date,p_notes text) returns void
language plpgsql security definer set search_path='' as $$
declare current_opening public.bazaar_opening_funds%rowtype;
begin
  perform bazaar_private.require_member(true);
  if p_cash is null or p_gcash is null or p_date is null
    or p_cash not between 0 and 999999999999.99 or p_gcash not between 0 and 999999999999.99
    or scale(p_cash)>2 or scale(p_gcash)>2 or p_date>(now() at time zone 'Asia/Manila')::date then
    raise exception 'Enter valid balances and an effective date on or before today.';
  end if;
  perform pg_advisory_xact_lock(431007);
  select * into current_opening from public.bazaar_opening_funds;
  if found then
    if (current_opening.cash,current_opening.gcash,current_opening.effective_date,current_opening.notes)
       = (p_cash,p_gcash,p_date,coalesce(btrim(p_notes),'')) then return; end if;
    raise exception 'An opening balance already exists. Record a balance adjustment for any correction.';
  end if;
  insert into public.bazaar_opening_funds(cash,gcash,effective_date,notes,recorded_by)
  values(p_cash,p_gcash,p_date,coalesce(btrim(p_notes),''),auth.uid());
end $$;

create function public.bazaar_available_funds(p_from date default null,p_to date default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  snapshot public.bazaar_opening_funds%rowtype;
  through date := coalesce(p_to,(now() at time zone 'Asia/Manila')::date);
  output jsonb;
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
      where voided_at is null and (snapshot.id is null or record_date>snapshot.effective_date) and record_date<=through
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
  return output;
end $$;

create function public.record_bazaar_funds_adjustment(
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
  select effective_date into cutoff from public.bazaar_opening_funds;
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

revoke all on function public.set_bazaar_opening_funds(numeric,numeric,date,text),
  public.bazaar_available_funds(date,date),public.record_bazaar_funds_adjustment(uuid,text,numeric,numeric,date,text) from public,anon,authenticated;
grant execute on function public.set_bazaar_opening_funds(numeric,numeric,date,text),
  public.bazaar_available_funds(date,date),public.record_bazaar_funds_adjustment(uuid,text,numeric,numeric,date,text) to authenticated;
notify pgrst,'reload schema';
commit;
