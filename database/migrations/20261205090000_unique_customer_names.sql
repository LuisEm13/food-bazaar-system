begin;

create function bazaar_private.customer_name_key(p_name text) returns text
language sql immutable strict set search_path='' as $$
  select lower(btrim(regexp_replace(p_name,
    U&'[[:space:]\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+',' ','g')));
$$;
revoke all on function bazaar_private.customer_name_key(text) from public,anon,authenticated;

-- Count existing names so legacy duplicates keep their customer IDs and history.
-- The primary key also serializes concurrent attempts to claim the same name.
create table bazaar_private.customer_name_claims (
  name_key text primary key,
  customer_count bigint not null check (customer_count >= 0)
);
revoke all on bazaar_private.customer_name_claims from public,anon,authenticated;

lock table public.customers in share row exclusive mode;
insert into bazaar_private.customer_name_claims(name_key,customer_count)
select bazaar_private.customer_name_key(name),count(*) from public.customers group by 1;

create function bazaar_private.maintain_customer_name_claim() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  old_key text;
  new_key text;
  remaining bigint;
begin
  if tg_op <> 'INSERT' then old_key := bazaar_private.customer_name_key(old.name); end if;
  if tg_op <> 'DELETE' then new_key := bazaar_private.customer_name_key(new.name); end if;
  if new_key is not distinct from old_key then return null; end if;

  if new_key is not null then
    if new_key = '' then raise exception 'Enter the customer name.'; end if;
    insert into bazaar_private.customer_name_claims(name_key,customer_count) values(new_key,1)
    on conflict (name_key) do nothing;
    if not found then
      raise exception using errcode='BZ002',
        message='A customer with this name already exists. Check Active and Archived customers.';
    end if;
  end if;

  if old_key is not null then
    update bazaar_private.customer_name_claims set customer_count=customer_count-1 where name_key=old_key
    returning customer_count into remaining;
    if remaining = 0 then
      delete from bazaar_private.customer_name_claims where name_key=old_key;
    end if;
  end if;
  return null;
end $$;
revoke all on function bazaar_private.maintain_customer_name_claim() from public,anon,authenticated;

create trigger bazaar_customer_name_claim
after insert or update of name or delete on public.customers
for each row execute function bazaar_private.maintain_customer_name_claim();

commit;
