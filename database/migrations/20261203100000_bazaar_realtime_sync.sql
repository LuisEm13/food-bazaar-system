begin;

create policy bazaar_receive_change_notifications on realtime.messages
  for select to authenticated
  using (
    extension = 'broadcast'
    and topic = (select realtime.topic())
    and case (select realtime.topic())
      when 'kkc-bazaar' then (select bazaar_private.member())
      when 'kkc-bazaar-admin' then (select bazaar_private.admin())
      else false
    end
  );

create function bazaar_private.broadcast_bazaar_change() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  topic text := tg_argv[0];
  domain text := tg_argv[1];
  sent text[] := coalesce(nullif(current_setting('bazaar.realtime_sent',true),'')::text[],array[]::text[]);
begin
  -- Only a change category leaves the database. Reads still go through application RLS.
  -- A committed transaction sends each category once, even when it updates many rows.
  if not (domain=any(sent)) then
    perform realtime.send('{}'::jsonb,domain,topic,true);
    perform set_config('bazaar.realtime_sent',array_append(sent,domain)::text,true);
  end if;
  return null;
end $$;

revoke all on function bazaar_private.broadcast_bazaar_change() from public,anon,authenticated;

do $$
declare
  source record;
begin
  for source in select * from (values
    ('bazaar_events','kkc-bazaar','events'),
    ('products','kkc-bazaar','catalog'),
    ('categories','kkc-bazaar','catalog'),
    ('customers','kkc-bazaar','customers'),
    ('sales','kkc-bazaar','orders'),
    ('sale_items','kkc-bazaar','orders'),
    ('payments','kkc-bazaar','orders'),
    ('previous_bazaar_balances','kkc-bazaar','receivables'),
    ('previous_bazaar_receipts','kkc-bazaar','receivables'),
    ('previous_bazaar_allocations','kkc-bazaar','receivables'),
    ('inventory_movements','kkc-bazaar-admin','inventory'),
    ('inventory_purchase_batches','kkc-bazaar-admin','inventory'),
    ('bazaar_product_templates','kkc-bazaar-admin','templates'),
    ('previous_bazaar_summaries','kkc-bazaar-admin','history'),
    ('capital_contributions','kkc-bazaar-admin','finance'),
    ('expenses','kkc-bazaar-admin','finance'),
    ('bazaar_opening_funds','kkc-bazaar-admin','openings'),
    ('bazaar_available_funds_ledger','kkc-bazaar-admin','finance'),
    ('bazaar_funds_adjustments','kkc-bazaar-admin','finance'),
    ('bazaar_reimbursement_payments','kkc-bazaar-admin','finance')
  ) as sources(relation,topic,domain) loop
    execute format('create trigger bazaar_realtime_change after insert or update or delete on public.%I
      for each row execute function bazaar_private.broadcast_bazaar_change(%L,%L)',
      source.relation,source.topic,source.domain);
  end loop;
end $$;

commit;
