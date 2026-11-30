begin;

create table public.previous_bazaar_summaries (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 160),
  event_date date not null,
  recording_method text not null check (recording_method in ('profit_only','complete')),
  reported_profit numeric(14,2),
  capital numeric(14,2) check (capital >= 0),
  sales numeric(14,2) check (sales >= 0),
  cost_of_goods numeric(14,2) check (cost_of_goods >= 0),
  operating_expenses numeric(14,2) check (operating_expenses >= 0),
  net_profit numeric generated always as (
    case when recording_method='profit_only' then reported_profit else sales-cost_of_goods-operating_expenses end
  ) stored,
  notes text not null default '' check (length(notes) <= 500),
  recorded_by uuid not null default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (recording_method='profit_only' and reported_profit is not null and capital is null and sales is null
      and cost_of_goods is null and operating_expenses is null)
    or
    (recording_method='complete' and reported_profit is null and sales is not null
      and cost_of_goods is not null and operating_expenses is not null)
  )
);

alter table public.previous_bazaar_summaries enable row level security;
revoke all on public.previous_bazaar_summaries from public,anon,authenticated;
grant select on public.previous_bazaar_summaries to authenticated;
grant insert(id,name,event_date,recording_method,reported_profit,capital,sales,cost_of_goods,operating_expenses,notes),
  update(id,name,event_date,recording_method,reported_profit,capital,sales,cost_of_goods,operating_expenses,notes)
  on public.previous_bazaar_summaries to authenticated;
create policy previous_bazaar_read on public.previous_bazaar_summaries for select to authenticated using ((select bazaar_private.admin()));
create policy previous_bazaar_write on public.previous_bazaar_summaries for insert to authenticated
  with check ((select bazaar_private.admin()) and event_date <= (now() at time zone 'Asia/Manila')::date);
create policy previous_bazaar_update on public.previous_bazaar_summaries for update to authenticated
  using ((select bazaar_private.admin()))
  with check ((select bazaar_private.admin()) and event_date <= (now() at time zone 'Asia/Manila')::date);
create index previous_bazaar_date on public.previous_bazaar_summaries(event_date desc);
create trigger bazaar_touch before update on public.previous_bazaar_summaries for each row execute function bazaar_private.touch();
create trigger bazaar_audit after insert or update on public.previous_bazaar_summaries for each row execute function bazaar_private.audit();
notify pgrst,'reload schema';
commit;
