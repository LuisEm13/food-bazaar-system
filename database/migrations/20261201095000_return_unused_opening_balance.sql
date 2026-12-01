begin;

alter table public.bazaar_available_funds_ledger
  drop constraint bazaar_available_funds_ledger_kind_check,
  drop constraint bazaar_available_funds_ledger_check,
  add constraint bazaar_available_funds_ledger_kind_check
    check (kind in ('starting','deposit','opening','profit','opening_return')),
  add constraint bazaar_available_funds_ledger_check check (
    (kind='starting' and event_id is null and recorded_by is null) or
    (kind='deposit' and event_id is null and recorded_by is not null and amount>0) or
    (kind='opening' and event_id is not null and recorded_by is not null and amount<=0) or
    (kind in ('profit','opening_return') and event_id is not null and recorded_by is not null and amount>0)
  );

alter table public.capital_contributions
  add column opening_return_ledger_id uuid references public.bazaar_available_funds_ledger(id),
  add constraint bazaar_capital_opening_return_kind check (opening_return_ledger_id is null or kind='return'),
  add constraint bazaar_capital_opening_return_method unique (opening_return_ledger_id,method);

create function bazaar_private.protect_opening_return() returns trigger
language plpgsql set search_path='' as $$
begin
  raise exception 'An automatic opening balance return cannot be edited or voided.';
end $$;

create trigger bazaar_protect_opening_return
  before update or delete on public.capital_contributions
  for each row when (old.opening_return_ledger_id is not null)
  execute function bazaar_private.protect_opening_return();

create function bazaar_private.return_unused_opening_funds() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  opening public.bazaar_opening_funds%rowtype;
  allocation numeric;
  through date := (new.closed_at at time zone 'Asia/Manila')::date;
  summary jsonb;
  unused numeric;
  cash_limit numeric;
  gcash_limit numeric;
  cash_return numeric;
  gcash_return numeric;
  return_id uuid;
begin
  select -amount into allocation from public.bazaar_available_funds_ledger
    where event_id=new.id and kind='opening';
  if not found or allocation<=0 then return new; end if;

  -- Closing already holds the bazaar row lock. Avoid waiting on a financial
  -- writer that may also need that row. The whole close can be retried.
  if not pg_try_advisory_xact_lock(431007) then
    raise exception 'A financial update is in progress. Try completing the bazaar again.';
  end if;
  if exists (
    select 1 from public.bazaar_available_funds_ledger where event_id=new.id and kind='opening_return'
  ) then return new; end if;

  select * into strict opening from public.bazaar_opening_funds where event_id=new.id;
  summary := public.bazaar_financial_summary(new.id,null,through,true);
  unused := greatest(0, least(
    allocation-(summary->>'expenses')::numeric-(summary->>'capital_returns')::numeric
      -(summary->>'capital_transfers_out')::numeric,
    (summary->>'available')::numeric
  ));
  if unused=0 then return new; end if;

  -- Respect both the physical balance and the capital available in each account.
  with accounts(method,allocated,available) as (
    values ('Cash',opening.cash,(summary->>'cash')::numeric),
      ('GCash',opening.gcash,(summary->>'gcash')::numeric)
  ), limits as (
    select a.method, greatest(0,least(a.allocated,a.available,
      coalesce((
        select sum(case
          when c.event_id=new.id and c.kind in ('initial','additional','transfer') then c.amount
          when (c.event_id=new.id and c.kind='return')
            or (c.source_event_id=new.id and c.source_funding='capital') then -c.amount
          else 0 end)
        from public.capital_contributions c
        where c.method=a.method and c.voided_at is null and c.record_date<=through
          and (c.event_id=new.id or c.source_event_id=new.id)
      ),0) - coalesce((
        select sum(e.amount) from public.expenses e
        where e.event_id=new.id and e.method=a.method and e.funding_source='capital'
          and e.voided_at is null and e.record_date<=through
      ),0)
    )) as amount
    from accounts a
  )
  select max(amount) filter (where method='Cash'), max(amount) filter (where method='GCash')
  into cash_limit,gcash_limit from limits;

  cash_return := least(unused,cash_limit);
  gcash_return := least(unused-cash_return,gcash_limit);
  if cash_return+gcash_return=0 then return new; end if;

  insert into public.bazaar_available_funds_ledger(kind,amount,event_id,recorded_by)
  values('opening_return',cash_return+gcash_return,new.id,auth.uid())
  returning id into return_id;

  insert into public.capital_contributions(
    contributor,kind,amount,record_date,method,event_id,notes,recorded_by,opening_return_ledger_id
  )
  select 'Opening Balance Returned','return',balance.amount,through,balance.method,new.id,
    'Unused opening funds returned to Available Funds when the bazaar was completed.',auth.uid(),return_id
  from (values ('Cash',cash_return),('GCash',gcash_return)) as balance(method,amount)
  where balance.amount>0;
  return new;
end $$;

create trigger bazaar_return_unused_opening_funds
  after update of status on public.bazaar_events
  for each row when (old.status='active' and new.status='completed')
  execute function bazaar_private.return_unused_opening_funds();

revoke all on function bazaar_private.protect_opening_return(),bazaar_private.return_unused_opening_funds()
  from public,anon,authenticated;

notify pgrst,'reload schema';
commit;
