begin;

create function public.delete_previous_bazaar(p_previous uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform bazaar_private.require_member(true);

  if not exists (select 1 from public.previous_bazaar_summaries where id=p_previous for update) then
    raise exception 'Previous bazaar was not found.';
  end if;

  if exists (select 1 from public.bazaar_available_funds_ledger where previous_bazaar_id=p_previous)
    or exists (select 1 from public.capital_contributions where source_previous_id=p_previous) then
    raise exception 'This previous bazaar is linked to Available Funds or a capital transfer and cannot be deleted.';
  end if;

  delete from public.previous_bazaar_summaries where id=p_previous;
end $$;

revoke all on function public.delete_previous_bazaar(uuid) from public,anon,authenticated;
grant execute on function public.delete_previous_bazaar(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
