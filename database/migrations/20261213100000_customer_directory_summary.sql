begin;

create function public.bazaar_customer_directory(p_active uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  with orders as (
    select customer_id,
      count(*) filter (where voided_at is null) as orders_count,
      coalesce(sum(total) filter (where voided_at is null),0) as purchase_total,
      coalesce(sum(balance) filter (where voided_at is null and event_id=p_active),0) as current_due,
      coalesce(sum(balance) filter (where voided_at is null and (p_active is null or event_id is distinct from p_active)),0) as older_due,
      max(created_at) as latest
    from public.sales where customer_id is not null group by customer_id
  ), payments as (
    select s.customer_id, sum(p.amount) as paid
    from public.payments p join public.sales s on s.id=p.sale_id
    where s.customer_id is not null group by s.customer_id
  ), imports as (
    select customer_id, coalesce(sum(balance) filter (where voided_at is null),0) as due
    from public.bazaar_previous_receivables group by customer_id
  ), collections as (
    select customer_id, sum(amount) as paid
    from public.bazaar_previous_collections group by customer_id
  )
  select jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object(
    'id',c.id,'name',c.name,'notes',c.notes,'created_at',c.created_at,'updated_at',c.updated_at,'archived',c.archived,
    'count',coalesce(o.orders_count,0),'total',coalesce(o.purchase_total,0),
    'paid',coalesce(p.paid,0)+coalesce(pc.paid,0),
    'currentOutstanding',coalesce(o.current_due,0),
    'previousOutstanding',coalesce(o.older_due,0)+coalesce(i.due,0),
    'balance',coalesce(o.current_due,0)+coalesce(o.older_due,0)+coalesce(i.due,0),
    'latest',o.latest
  ) order by c.created_at desc,c.id),'[]'::jsonb))
  from public.customers c
  left join orders o on o.customer_id=c.id
  left join payments p on p.customer_id=c.id
  left join imports i on i.customer_id=c.id
  left join collections pc on pc.customer_id=c.id;
$$;

revoke all on function public.bazaar_customer_directory(uuid) from public,anon,authenticated;
grant execute on function public.bazaar_customer_directory(uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
