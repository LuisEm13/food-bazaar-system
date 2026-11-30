-- Optional menu. Existing rows with matching names are preserved.
begin;
insert into public.categories(kind,name) values ('product','Tusok-Tusok'),('product','Drinks') on conflict do nothing;
with menu(name,category,serving_size,price) as (
  values ('Kwek-kwek','Tusok-Tusok','3 pieces',20),('Hotdog','Tusok-Tusok','3 pieces',20),
    ('Cheesestick','Tusok-Tusok','6 pieces',20),('Penoy','Tusok-Tusok','1 piece',20),
    ('Kikiam','Tusok-Tusok','4 pieces',10),('Gulaman','Drinks','1 cup',10)
), added as (
  insert into public.products(product_name,category_id,serving_size,price,low_stock_threshold)
  select menu.name,categories.id,menu.serving_size,menu.price,settings.default_threshold
  from menu join public.categories on kind='product' and lower(categories.name)=lower(menu.category)
  cross join public.system_settings settings
  where not exists(select 1 from public.products p where lower(btrim(p.product_name))=lower(menu.name))
  returning id,stock
)
insert into public.inventory_movements(product_id,kind,quantity,delta,stock_after,reason)
select id,'opening',stock,0,stock,'Menu item created without stock' from added;
commit;
