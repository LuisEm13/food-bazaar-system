-- Read-only. Run in Supabase SQL Editor before schema.sql.
select column_name,data_type,udt_name,is_nullable,column_default,is_identity,numeric_precision,numeric_scale
from information_schema.columns where table_schema='public' and table_name='products' order by ordinal_position;
select conname,pg_get_constraintdef(oid) from pg_constraint where conrelid=to_regclass('public.products');
select polname,polcmd,pg_get_expr(polqual,polrelid),pg_get_expr(polwithcheck,polrelid)
from pg_policy where polrelid=to_regclass('public.products');
select table_name from information_schema.tables where table_schema='public' order by table_name;
