begin;

create or replace function bazaar_private.keep_posted_previous_profit() returns trigger
language plpgsql security definer set search_path='' as $$
declare first_posting date;
begin
  if (new.net_profit,new.event_date) is not distinct from (old.net_profit,old.event_date) then
    return null;
  end if;

  select min(movement_date) into first_posting from public.bazaar_available_funds_ledger
    where previous_bazaar_id=new.id;
  if first_posting is not null then
    if new.net_profit is distinct from old.net_profit then
      raise exception 'Net profit is fixed once it is added to Available Funds.';
    end if;
    if new.event_date>first_posting then
      raise exception 'Choose a bazaar date on or before the profit deposit date.';
    end if;
  end if;
  return null;
end $$;

commit;
