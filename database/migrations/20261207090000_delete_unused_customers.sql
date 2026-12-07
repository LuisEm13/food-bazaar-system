begin;

create function public.delete_bazaar_customer(p_customer uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform bazaar_private.require_member(true);

  delete from public.customers where id=p_customer;
  if found then
    insert into public.audit_logs(actor_id,table_name,record_id,action)
    values(auth.uid(),'customers',p_customer::text,'DELETE');
  end if;
exception when foreign_key_violation then
  raise exception 'This customer has linked records. Edit their name to correct it.';
end $$;

revoke all on function public.delete_bazaar_customer(uuid) from public,anon;
grant execute on function public.delete_bazaar_customer(uuid) to authenticated;

notify pgrst, 'reload schema';

commit;
