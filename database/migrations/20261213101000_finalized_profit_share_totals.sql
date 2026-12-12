begin;

create function public.bazaar_profit_share_totals() returns jsonb
language sql stable security invoker set search_path='' as $$
  with by_event as (
    select share.event_id,
      bool_and(share.finalized_at is not null) as finalized,
      sum(payable.profit_share) as total
    from public.bazaar_product_profit_shares share
    join public.bazaar_reimbursement_payables payable on payable.id=share.expense_id
    where share.cancelled_at is null and payable.share_percentage>0
    group by share.event_id
  )
  select jsonb_build_object(
    'finalized_total',coalesce(sum(total) filter (where finalized),0),
    'pending_events',coalesce(jsonb_agg(event_id order by event_id) filter (where not finalized),'[]'::jsonb)
  ) from by_event;
$$;

revoke all on function public.bazaar_profit_share_totals() from public,anon,authenticated;
grant execute on function public.bazaar_profit_share_totals() to authenticated;
notify pgrst, 'reload schema';
commit;
