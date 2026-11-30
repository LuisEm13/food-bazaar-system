begin;

create function public.set_bazaar_product_picture(p_product text,p_path text) returns void
language plpgsql security definer set search_path='' as $$
declare target public.products.id%type;
begin
  perform bazaar_private.require_member(true);
  target := (jsonb_populate_record(null::public.products,jsonb_build_object('id',p_product))).id;
  if p_path is null or p_path !~ '^[0-9a-f-]{36}\.(jpeg|png|webp)$'
    or not exists (select 1 from storage.objects where bucket_id='bazaar-product-images' and name=p_path) then
    raise exception 'Upload a valid product picture first.';
  end if;
  update public.products set image_path=p_path where id=target;
  if not found then raise exception 'Product was not found.'; end if;
end $$;

revoke all on function public.set_bazaar_product_picture(text,text) from public,anon,authenticated;
grant execute on function public.set_bazaar_product_picture(text,text) to authenticated;
notify pgrst,'reload schema';
commit;
