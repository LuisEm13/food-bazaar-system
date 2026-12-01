begin;

alter table public.bazaar_available_funds_ledger
  add column previous_bazaar_id uuid references public.previous_bazaar_summaries(id),
  add constraint bazaar_previous_profit_deposit_check check (
    previous_bazaar_id is null or (kind='deposit' and payment_method is not null and movement_date is not null)
  );

create unique index bazaar_previous_profit_once_per_method
  on public.bazaar_available_funds_ledger(previous_bazaar_id,payment_method) where previous_bazaar_id is not null;

create function public.deposit_previous_bazaar_profit(p_previous uuid,p_cash numeric,p_gcash numeric) returns void
language plpgsql security definer set search_path='' as $$
declare
  previous public.previous_bazaar_summaries%rowtype;
  movement_day date := (now() at time zone 'Asia/Manila')::date;
  recorded_cash numeric;
  recorded_gcash numeric;
begin
  perform bazaar_private.require_member(true);
  if p_cash is null or p_gcash is null or p_cash<0 or p_gcash<0 or scale(p_cash)>2 or scale(p_gcash)>2 then
    raise exception 'Enter valid Cash and GCash amounts to the nearest centavo.';
  end if;

  select * into previous from public.previous_bazaar_summaries where id=p_previous for share;
  if not found then raise exception 'Previous bazaar was not found.'; end if;
  perform pg_advisory_xact_lock(431007);

  select coalesce(sum(amount) filter (where payment_method='Cash'),0),
    coalesce(sum(amount) filter (where payment_method='GCash'),0)
    into recorded_cash,recorded_gcash
  from public.bazaar_available_funds_ledger where previous_bazaar_id=p_previous;
  if recorded_cash+recorded_gcash>0 then
    if (p_cash,p_gcash)=(recorded_cash,recorded_gcash) then return; end if;
    raise exception 'The net profit from this bazaar was already added to Available Funds.';
  end if;

  if previous.net_profit<=0 or previous.event_date>movement_day then
    raise exception 'Only positive net profit from a previous bazaar can be added.';
  end if;
  if p_cash+p_gcash is distinct from previous.net_profit then
    raise exception 'Cash and GCash must add up to the previous bazaar net profit.';
  end if;
  if exists (select 1 from public.capital_contributions where source_previous_id=p_previous and voided_at is null) then
    raise exception 'This bazaar already has a capital transfer. Adding its profit could count the funds twice.';
  end if;
  if exists (select 1 from public.bazaar_opening_funds where event_id is null and effective_date>=movement_day) then
    raise exception 'Available Funds already covers today through the opening balance. Post this profit after the opening balance date.';
  end if;

  insert into public.bazaar_available_funds_ledger(kind,amount,recorded_by,payment_method,movement_date,previous_bazaar_id)
  select 'deposit',split.amount,auth.uid(),split.method,movement_day,p_previous
  from (values ('Cash',p_cash),('GCash',p_gcash)) as split(method,amount)
  where split.amount>0;
end $$;

create function bazaar_private.prevent_duplicate_previous_funds() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(431007);
  if exists (select 1 from public.bazaar_available_funds_ledger where previous_bazaar_id=new.source_previous_id) then
    raise exception 'This previous bazaar profit is already in Available Funds.';
  end if;
  return new;
end $$;

create trigger bazaar_prevent_duplicate_previous_funds before insert or update on public.capital_contributions
for each row when (new.source_previous_id is not null and new.voided_at is null)
execute function bazaar_private.prevent_duplicate_previous_funds();

create function bazaar_private.keep_posted_previous_profit() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if (new.net_profit,new.event_date) is distinct from (old.net_profit,old.event_date)
    and exists (select 1 from public.bazaar_available_funds_ledger where previous_bazaar_id=new.id) then
    raise exception 'The net profit and date are fixed once the profit is added to Available Funds.';
  end if;
  return null;
end $$;

create trigger bazaar_keep_posted_previous_profit after update on public.previous_bazaar_summaries
for each row execute function bazaar_private.keep_posted_previous_profit();

revoke all on function public.deposit_previous_bazaar_profit(uuid,numeric,numeric),
  bazaar_private.prevent_duplicate_previous_funds(),bazaar_private.keep_posted_previous_profit() from public,anon,authenticated;
grant execute on function public.deposit_previous_bazaar_profit(uuid,numeric,numeric) to authenticated;
notify pgrst,'reload schema';
commit;
