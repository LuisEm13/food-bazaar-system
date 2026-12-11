begin;

create function public.manage_bazaar_customers(p_ids uuid[],p_action text,p_archived boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  expected integer := cardinality(p_ids);
  affected integer;
  review jsonb;
  stale_message constant text := 'The customer list changed. Close this dialog and select the customers again.';
  protected_message constant text := 'Some customers now have financial records. Review the updated list before removing anyone.';
begin
  perform bazaar_private.require_member(true);
  if expected is null or expected not between 1 and 100 or p_archived is null
    or p_action is null or p_action not in ('archive','restore','preview_remove','remove')
    or (p_action='archive' and p_archived) or (p_action='restore' and not p_archived)
    or expected <> (select count(distinct id) from unnest(p_ids) as input(id)) then
    raise exception 'Select valid customers for this action.';
  end if;

  if p_action <> 'preview_remove' then
    -- Serialize changes and block concurrent financial links until removal is decided.
    perform id from public.customers where id=any(p_ids) and archived=p_archived order by id for update;
    get diagnostics affected=row_count;
    if affected <> expected then raise exception '%',stale_message; end if;
  end if;

  if p_action in ('preview_remove','remove') then
    select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'protected',
      exists (select 1 from public.sales s where s.customer_id=c.id)
      or exists (select 1 from public.previous_bazaar_balances b where b.customer_id=c.id)
      or exists (select 1 from public.previous_bazaar_receipts r where r.customer_id=c.id)
      or exists (select 1 from public.bazaar_customer_payment_receipts r where r.customer_id=c.id)
      or exists (select 1 from bazaar_private.payment_submissions s where s.customer_id=c.id)
    ) order by lower(c.name),c.id),'[]'::jsonb) into review
    from public.customers c where c.id=any(p_ids) and c.archived=p_archived;

    if jsonb_array_length(review) <> expected then raise exception '%',stale_message; end if;
    if p_action='preview_remove' then return review; end if;
    if exists (select 1 from jsonb_array_elements(review) as items(entry) where (entry->>'protected')::boolean) then
      raise exception '%',protected_message using errcode='BZ003';
    end if;

    with removed as (
      delete from public.customers where id=any(p_ids) returning id
    )
    insert into public.audit_logs(actor_id,table_name,record_id,action)
    select auth.uid(),'customers',id::text,'DELETE' from removed;
  else
    update public.customers set archived=(p_action='archive') where id=any(p_ids);
  end if;

  get diagnostics affected=row_count;
  return to_jsonb(affected);
exception when foreign_key_violation then
  raise exception '%',protected_message using errcode='BZ003';
end $$;

revoke all on function public.manage_bazaar_customers(uuid[],text,boolean) from public,anon;
grant execute on function public.manage_bazaar_customers(uuid[],text,boolean) to authenticated;
notify pgrst,'reload schema';

commit;
