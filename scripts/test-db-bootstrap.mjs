// Local stand-ins for the Supabase-managed schemas used by the SQL migrations.
export const testDbBootstrap = `
  create role anon;
  create role authenticated;
  create role service_role;
  create schema auth;
  create schema storage;
  grant usage on schema auth,storage to anon,authenticated,service_role;
  create table auth.users(
    id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,
    email_confirmed_at timestamptz,confirmation_sent_at timestamptz,recovery_sent_at timestamptz,
    is_anonymous boolean default false,deleted_at timestamptz
  );
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
  $$;
  create function auth.jwt() returns jsonb language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb)
  $$;
  create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id) on delete cascade);
  create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
  create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,owner uuid,owner_id text,name text,created_at timestamptz default now());
  alter table storage.objects enable row level security;
  create schema realtime;
  grant usage on schema realtime to anon,authenticated;
  create table realtime.messages(topic text,extension text,payload jsonb,event text,private boolean);
  alter table realtime.messages enable row level security;
  grant select on realtime.messages to anon,authenticated;
  create function realtime.topic() returns text language sql stable as $$
    select current_setting('realtime.topic',true)
  $$;
  create function realtime.send(payload jsonb,event text,topic text,private boolean) returns void language sql as $$
    insert into realtime.messages values(topic,'broadcast',payload,event,private)
  $$;
  revoke execute on function realtime.send(jsonb,text,text,boolean) from public;
`;
