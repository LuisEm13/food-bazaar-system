begin;

alter table public.system_settings
  add column public_balance_checker_enabled boolean not null default false;
grant update (public_balance_checker_enabled) on public.system_settings to authenticated;

create table bazaar_private.balance_request_windows (
  window_start timestamptz not null,
  bucket text not null,
  hits integer not null default 1,
  primary key (window_start, bucket)
);

create table bazaar_private.balance_selections (
  token uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete cascade,
  expires_at timestamptz not null
);
create index balance_selections_expiration on bazaar_private.balance_selections(expires_at);

-- The global bucket also applies when no proxy IP is available.
create function bazaar_private.balance_request_error(p_operation text) returns text
language plpgsql set search_path='' as $$
declare
  minute_start timestamptz := date_trunc('minute', statement_timestamp());
  headers jsonb := coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb;
  network_key text := coalesce(nullif(headers->>'cf-connecting-ip',''),'unknown');
  global_limit integer := case p_operation when 'search' then 300 else 120 end;
  network_limit integer := case p_operation when 'search' then 30 else 12 end;
  counted integer;
begin
  perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
  if not exists (select 1 from public.system_settings where id and public_balance_checker_enabled) then
    perform set_config('response.status','403',true);
    return 'Public balance checking is currently unavailable.';
  end if;

  insert into bazaar_private.balance_request_windows as w(window_start,bucket)
    values (minute_start,p_operation||':global')
    on conflict (window_start,bucket) do update set hits=w.hits+1 where w.hits<global_limit
    returning hits into counted;
  if counted=1 then
    delete from bazaar_private.balance_request_windows where window_start<minute_start-interval '1 minute';
    if p_operation='search' then
      delete from bazaar_private.balance_selections where expires_at<=statement_timestamp();
    end if;
  end if;
  if counted is not null then
    insert into bazaar_private.balance_request_windows as w(window_start,bucket)
      values (minute_start,p_operation||':'||encode(sha256(convert_to(left(network_key,128),'UTF8')),'hex'))
      on conflict (window_start,bucket) do update set hits=w.hits+1 where w.hits<network_limit
      returning hits into counted;
    if counted is not null then return null; end if;
  end if;

  perform set_config('response.status','429',true);
  perform set_config('response.headers','[{"Cache-Control":"no-store"},{"Retry-After":"60"}]',true);
  return 'Too many requests. Please wait a minute and try again.';
end $$;

create function public.search_customer_balances(p_name text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  problem text := bazaar_private.balance_request_error('search');
  term text := lower(btrim(p_name));
  matches jsonb;
begin
  if problem is not null then return jsonb_build_object('error',problem); end if;
  if term is null or term='' or char_length(term)>160 or term ~ '[[:cntrl:]]' then
    perform set_config('response.status','400',true);
    return jsonb_build_object('error','Enter a name with up to 160 characters.');
  end if;

  with matched as (
    select c.id,c.name,
      row_number() over (partition by lower(c.name) order by c.created_at,c.id) as name_number,
      count(*) over (partition by lower(c.name)) as same_names
    from public.customers c
    where strpos(lower(c.name),term)>0
    order by (lower(c.name)=term) desc, lower(c.name),name_number
    limit 10
  ), selections as (
    insert into bazaar_private.balance_selections(customer_id,expires_at)
    select id,statement_timestamp()+interval '15 minutes' from matched
    returning customer_id,token
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'name',m.name,'selection',s.token,'name_number',case when m.same_names>1 then m.name_number end
  ) order by (lower(m.name)=term) desc,lower(m.name),m.name_number),'[]'::jsonb)
  into matches
  from matched m join selections s on s.customer_id=m.id;
  return jsonb_build_object('matches',matches);
end $$;

create function public.get_customer_balance(p_selection text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  problem text := bazaar_private.balance_request_error('balance');
  customer uuid;
  customer_name text;
  details jsonb;
begin
  if problem is not null then return jsonb_build_object('error',problem); end if;
  if p_selection ~ '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$' then
    select c.id,c.name into customer,customer_name
    from bazaar_private.balance_selections t join public.customers c on c.id=t.customer_id
    where t.token=p_selection::uuid and t.expires_at>statement_timestamp();
  end if;
  if customer is null then
    perform set_config('response.status','404',true);
    return jsonb_build_object('error','This selection has expired or is unavailable. Search for your name again.');
  end if;

  -- The order and payment RPCs maintain amount_paid and the generated balance.
  -- Keep item and payment rows separate from those totals so they never multiply them.
  with orders as (
    select s.id,s.event_id,e.event_date,s.total,s.amount_paid,s.balance,s.created_at
    from public.sales s join public.bazaar_events e on e.id=s.event_id
    where s.customer_id=customer and s.voided_at is null
  ), event_totals as (
    select event_id,event_date,sum(total) as total,sum(amount_paid) as paid,sum(balance) as balance
    from orders group by event_id,event_date
  ), event_items as (
    select o.event_id,jsonb_agg(jsonb_build_object(
      'product_name',i.product_name,'quantity',i.quantity,'unit_price',i.unit_price,'subtotal',i.subtotal
    ) order by o.created_at,o.id,i.created_at,i.id) as items
    from orders o join public.sale_items i on i.sale_id=o.id group by o.event_id
  ), payment_history as (
    select coalesce(jsonb_agg(jsonb_build_object(
      'paid_at',p.paid_at,'event_date',o.event_date,'amount',p.amount,'method',p.method
    ) order by p.paid_at desc,p.id),'[]'::jsonb) as payments
    from orders o join public.payments p on p.sale_id=o.id
  ), totals as (
    select coalesce(sum(total),0) as total,coalesce(sum(paid),0) as paid,coalesce(sum(balance),0) as balance
    from event_totals
  )
  select jsonb_build_object(
    'name',customer_name,'total',t.total,'paid',t.paid,'balance',t.balance,
    'status',case when t.balance=0 then 'paid' when t.paid=0 then 'unpaid' else 'partial' end,
    'events',coalesce((
      select jsonb_agg(jsonb_build_object(
        'event_date',e.event_date,'total',e.total,'paid',e.paid,'balance',e.balance,
        'status',case when e.balance=0 then 'paid' when e.paid=0 then 'unpaid' else 'partial' end,
        'items',coalesce(i.items,'[]'::jsonb)
      ) order by e.event_date desc,e.event_id)
      from event_totals e left join event_items i on i.event_id=e.event_id
    ),'[]'::jsonb),
    'payments',p.payments
  ) into details from totals t cross join payment_history p;
  return details;
end $$;

revoke all on bazaar_private.balance_request_windows,bazaar_private.balance_selections from public,anon,authenticated;
revoke all on function bazaar_private.balance_request_error(text) from public,anon,authenticated;
revoke all on function public.search_customer_balances(text),public.get_customer_balance(text) from public,anon,authenticated;
grant execute on function public.search_customer_balances(text),public.get_customer_balance(text) to anon,authenticated;
notify pgrst,'reload schema';
commit;
