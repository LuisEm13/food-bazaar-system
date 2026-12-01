begin;

alter table public.bazaar_opening_funds
  add column event_id uuid references public.bazaar_events(id);

drop function public.set_bazaar_opening_funds(numeric,numeric,date,text);

create function public.set_bazaar_opening_funds(
  p_cash numeric,p_gcash numeric,p_date date,p_notes text,p_event_id uuid
) returns void
language plpgsql security definer set search_path='' as $$
declare
  current_opening public.bazaar_opening_funds%rowtype;
  event_name text;
begin
  perform bazaar_private.require_member(true);
  if p_cash is null or p_gcash is null or p_date is null or p_event_id is null
    or p_cash not between 0 and 999999999999.99 or p_gcash not between 0 and 999999999999.99
    or scale(p_cash)>2 or scale(p_gcash)>2 or p_date>(now() at time zone 'Asia/Manila')::date then
    raise exception 'Enter valid balances, a bazaar, and an effective date on or before today.';
  end if;
  select name into event_name from public.bazaar_events
    where id=p_event_id and status<>'cancelled';
  if event_name is null then raise exception 'Choose a valid bazaar.'; end if;

  perform pg_advisory_xact_lock(431007);
  select * into current_opening from public.bazaar_opening_funds;
  if found then
    if (current_opening.cash,current_opening.gcash,current_opening.effective_date,current_opening.notes,current_opening.event_id)
       = (p_cash,p_gcash,p_date,coalesce(btrim(p_notes),''),p_event_id) then return; end if;
    raise exception 'An opening balance already exists.';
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

revoke all on function public.set_bazaar_opening_funds(numeric,numeric,date,text,uuid) from public,anon;
grant execute on function public.set_bazaar_opening_funds(numeric,numeric,date,text,uuid) to authenticated;

commit;
