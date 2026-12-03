create or replace function public.search_customer_balances(p_name text) returns jsonb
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
    where starts_with(lower(c.name),term)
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
