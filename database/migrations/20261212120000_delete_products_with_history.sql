begin;

alter table public.products add column deleted_at timestamptz;
grant select(deleted_at) on public.products to authenticated;

create or replace function public.delete_bazaar_product(p_product text) returns void
language plpgsql security definer set search_path='' as $$
declare item public.products%rowtype;
begin
  perform bazaar_private.require_member(true);
  perform pg_advisory_xact_lock_shared(431002);
  select * into item from public.products
    where id=(jsonb_populate_record(null::public.products,jsonb_build_object('id',p_product))).id for update;
  if not found or item.deleted_at is not null then return; end if;
  if item.event_id is not null then
    perform 1 from public.bazaar_events where id=item.event_id and status in ('active','upcoming') for share;
    if not found then raise exception 'This bazaar is closed to catalog changes.'; end if;
  end if;
  update public.products set deleted_at=clock_timestamp(), is_active=false where id=item.id;
end $$;

create or replace function bazaar_private.reject_duplicate_event_product() returns trigger
language plpgsql security definer set search_path='' as $$
declare product_name_key text := lower(btrim(regexp_replace(new.product_name,'[[:space:]]+',' ','g')));
begin
  perform pg_advisory_xact_lock(hashtextextended(new.event_id::text || ':' || product_name_key,431009));
  if exists (select 1 from public.products p where p.event_id=new.event_id and p.deleted_at is null
    and lower(btrim(regexp_replace(p.product_name,'[[:space:]]+',' ','g')))=product_name_key) then
    raise exception 'This product already exists in this bazaar. Use Add Stock.';
  end if;
  return new;
end $$;

notify pgrst, 'reload schema';
commit;
