import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { normalizeBundlePrices, quotePricing } from '../src/utils/bundlePricing.js';

const pair = [{ quantity:2,price:40 }];
const choices = [...pair,{ quantity:3,price:55 },{ quantity:5,price:85 }];

export async function testBundlePricing(db,admin,pending,nextActive) {
  const rows = async (sql,params = []) => (await db.query(sql,params)).rows;
  const one = async (...args) => (await rows(...args))[0];
  const event = randomUUID();
  const staff = randomUUID();
  async function as(id,role = 'authenticated') {
    await db.exec('reset role');
    await rows("select set_config('request.jwt.claim.sub',$1,false)",[id]);
    await db.exec(`set role ${role}`);
  }
  const encoded = JSON.stringify;
  const close = (id,review = {}) => rows('select public.complete_date_bazaar($1,$2)',[id,encoded(review)]);
  const activate = (id) => rows("select public.transition_bazaar($1,'active')",[id]);
  const create = (id,date,products = []) => rows('select public.create_date_bazaar($1,$2,$3)',[id,date,encoded(products)]);
  const save = async (name,bundles,id = null,opts = {}) => (await one('select public.save_bazaar_catalog_product($1,$2,$3,$4) as id',[
    encoded({ product_name:name,price:25,event_id:event,configuration:{ bundle_prices:bundles },save_template:!id,
      confirm_bundle_below_cost:opts.confirm }),id,id ? null : randomUUID(),id ? null : encoded({ event,unit:'pieces',packs:1,
      units_per_pack:60,units_per_serving:2,purchase_cost:300,selling_price:25,method:'Cash' }),
  ])).id;
  const order = async (id,qty,{ regular = 25,bundles = pair,snapshot = quotePricing(qty,{regular,bundles}),paid = 0,request = randomUUID() } = {}) =>
    (await one(`select public.create_bazaar_order($1,$2,$3,(select id from public.customers where name='Bundle test buyer'),
      'Bundle test buyer','','','Cash',$4,$4,'') as id`,[request,encoded([{ id,quantity:qty,unit_price:regular,
      ...(bundles.length ? { bundle_prices:bundles,subtotal:snapshot.subtotal } : {}),
    }]),event,paid])).id;
  const adjust = (id,expected,current,next,regular = 25,confirm = false) => rows(
    'select public.adjust_bazaar_product_pricing($1,$2,$3,$4,$5,$6,false,$7)',
    [event,id,expected,regular,encoded(current),encoded(next),confirm]);
  const stock = async (id) => (await one('select stock from public.products where id::text=$1',[id])).stock;
  const line = (id) => one('select quantity,unit_price,subtotal,pricing_snapshot from public.sale_items where sale_id=$1',[id]);
  const performance = async (id) => (await one('select public.bazaar_product_performance($1) as report',[event])).report.rows.find((row) => row.id===id);

  assert.deepEqual([1,2,3,4,5,6].map((qty) => quotePricing(qty,{regular:25,bundles:pair}).subtotal),[25,40,65,80,105,120]);
  assert.equal(quotePricing(6,{ regular:25,bundles:choices }).subtotal,110,'Two 3-packs beat the largest bundle plus one');
  assert.throws(() => normalizeBundlePrices([...pair,...pair]),/unique/);
  assert.throws(() => normalizeBundlePrices([{quantity:2,price:'40.001'}]),/two decimal/);
  assert.throws(() => normalizeBundlePrices([{quantity:1.5,price:40}]),/whole/);
  for (const rules of [pair,choices,[{quantity:8,price:39},{quantity:13,price:61},{quantity:22,price:155}]]) {
    for (const qty of [1,2,3,6,22,47,341,999999999]) {
      const { quote } = await one('select bazaar_private.quote_bundle_price($1,25,$2) as quote',[qty,encoded(rules)]);
      assert.deepEqual(quote,quotePricing(qty,{regular:25,bundles:rules}));
    }
  }
  await rows("insert into auth.users(id,email,email_confirmed_at) values($1,'bundle-staff@example.test',now())",[staff]);
  await rows("update public.profiles set active=true,approval_status='approved',role='staff' where id=$1",[staff]);
  await as(admin);
  const templateConfiguration = {unit:'pieces',units_per_pack:20,units_per_serving:5,reference_purchase_cost:108};
  const directTemplate = await one(`insert into public.bazaar_product_templates(product_name,price,configuration)
    values('Direct template fixture',25,$1) returning id,configuration`,[encoded({...templateConfiguration,bundle_prices:pair,stock:50})]);
  assert.deepEqual(directTemplate.configuration,{...templateConfiguration,bundle_prices:pair});
  const updateTemplate = (configuration) => rows(`update public.bazaar_product_templates
    set configuration=$2 where id=$1 returning configuration`,[directTemplate.id,encoded(configuration)]);
  assert.deepEqual(await updateTemplate({...templateConfiguration,reference_purchase_cost:110}),[
    {configuration:{...templateConfiguration,reference_purchase_cost:110,bundle_prices:pair}},
  ]);
  await assert.rejects(updateTemplate({...templateConfiguration,bundle_prices:[...pair,...pair]}),/unique/);
  assert.deepEqual(await updateTemplate({...templateConfiguration,bundle_prices:[]}),[
    {configuration:{...templateConfiguration,bundle_prices:[]}},
  ]);
  if (nextActive) await close(nextActive);
  await create(event,'2027-03-22');
  await assert.rejects(save('Invalid quantity bundle',[{quantity:1,price:40}]),/whole/);
  await assert.rejects(save('Invalid price bundle',[{quantity:2,price:0}]),/positive/);
  await assert.rejects(save('Duplicate quantity bundle',[...pair,...pair]),/unique/);
  await assert.rejects(save('Unconfirmed clearance bundle',[{quantity:2,price:19}]),/below-cost/);
  assert.deepEqual(await rows("select id from public.products where product_name='Unconfirmed clearance bundle'"),[]);
  const clearance = await save('Confirmed clearance bundle',[{quantity:2,price:19}],null,{confirm:true});
  assert.equal(await stock(clearance),30);
  const hotdog = await save('Hotdog bundle fixture',pair);
  const legacy = await save('Regular price bundle fixture',[]);
  const produced = (await one(`select public.save_bazaar_produced_product($1,$2,$3,$4,12,12,0,null,null) as id`,[
    encoded({ product_name:'Produced bundle fixture',price:25,event_id:event,configuration:{bundle_prices:choices},
      category_id:(await one("select id from public.categories where kind='product' and lower(name)='drinks' and active")).id }),
    randomUUID(),event,encoded([{name:'Fixture ingredient',cost:60}]),
  ])).id;
  assert.deepEqual((await one('select configuration from public.products where id::text=$1',[produced])).configuration.bundle_prices,choices);
  await activate(event);
  const request = randomUUID();
  const first = await order(hotdog,3,{ paid:65,request });
  assert.equal(await order(hotdog,3,{paid:65,request}),first);
  assert.deepEqual(await line(first),{quantity:3,unit_price:'25.00',subtotal:'65.00',
    pricing_snapshot:{regular_price:25,regular_units:1,subtotal:65,savings:10,bundles:[{quantity:2,price:40,count:1}]}});
  assert.equal(await stock(hotdog),27);
  let report = await performance(hotdog);
  assert.deepEqual([report.units_sold,report.regular_units_sold,report.bundle_units_sold,report.sales_revenue,report.cogs,report.gross_profit],[3,1,2,65,30,35]);
  await assert.rejects(order(hotdog,3,{snapshot:{subtotal:1}}),{code:'BZ001'});
  await assert.rejects(order(hotdog,3,{bundles:[]}),{code:'BZ001'});
  const paidAt = await order(hotdog,2,{paid:10});
  assert.deepEqual(await one('select total,amount_paid,balance,status from public.sales where id=$1',[paidAt]),
    {total:'40.00',amount_paid:'10.00',balance:'30.00',status:'partial'});
  const regularOrder = await order(legacy,2,{bundles:[]});
  assert.deepEqual(await line(regularOrder),{quantity:2,unit_price:'25.00',subtotal:'50.00',pricing_snapshot:null});
  await assert.rejects(adjust(hotdog,25,pair,[{quantity:2,price:19}]),/below-cost/);
  await adjust(hotdog,25,pair,pair,20);
  assert.deepEqual(await one('select adjusted_price,adjusted_bundle_prices from public.products where id::text=$1',[hotdog]),
    {adjusted_price:'20.00',adjusted_bundle_prices:null});
  const temporary = [{quantity:2,price:35}];
  await adjust(hotdog,20,pair,temporary,20);
  await assert.rejects(adjust(hotdog,20,pair,choices,20),/Another user changed/);
  await assert.rejects(order(hotdog,2,{regular:20,bundles:pair}),{code:'BZ001'});
  const newOrder = await order(hotdog,2,{regular:20,bundles:temporary});
  assert.equal((await line(newOrder)).subtotal,'35.00');

  const copied = (await one('select public.bazaar_reusable_lineup($1) as lineup',[event])).lineup;
  const second = randomUUID();
  await create(second,'2027-03-23',copied);
  const copy = await one(`select price,configuration,stock,adjusted_price,adjusted_bundle_prices from public.products
    where event_id=$1 and product_name='Hotdog bundle fixture'`,[second]);
  assert.deepEqual([copy.price,copy.configuration.bundle_prices,copy.stock,copy.adjusted_price,copy.adjusted_bundle_prices],['25.00',pair,0,null,null]);
  const template = await one("select price,configuration from public.bazaar_product_templates where product_name='Hotdog bundle fixture'");
  assert.deepEqual([template.price,template.configuration.bundle_prices],['25.00',pair]);
  await save('Produced bundle fixture',pair,produced);
  await save('Produced bundle fixture',[],produced);
  assert.deepEqual((await one('select configuration from public.products where id::text=$1',[produced])).configuration.bundle_prices,[]);

  await as(pending);
  assert.deepEqual(await rows('select pricing_snapshot from public.sale_items where sale_id=$1',[first]),[]);
  await assert.rejects(order(hotdog,2,{regular:20,bundles:temporary}),/Access denied/);
  await as(staff);
  assert.deepEqual(await updateTemplate(templateConfiguration),[]);
  await assert.rejects(rows("insert into public.bazaar_product_templates(product_name,price,configuration) values ('Staff template fixture',25,$1)",
    [encoded(templateConfiguration)]),{code:'42501'});
  await assert.rejects(adjust(hotdog,20,temporary,pair,20),/Access denied/);
  await assert.rejects(rows("update public.sale_items set pricing_snapshot='{}' where sale_id=$1",[first]),/permission denied/);
  await assert.rejects(save('Bundle staff attempt',pair),/Access denied/);
  const attempts = await Promise.allSettled([order(hotdog,14,{regular:20,bundles:temporary}),order(hotdog,14,{regular:20,bundles:temporary})]);
  assert.equal(attempts.filter(({status}) => status==='fulfilled').length,1,attempts.map((item) => item.reason?.message).join(' | '));
  assert.match(attempts.find(({status}) => status==='rejected').reason.message,/Insufficient stock/);
  assert.equal(await stock(hotdog),9);
  await as(admin);
  await rows('select public.void_bazaar_order($1,$2)',[newOrder,'Bundle test restore']);
  assert.equal(await stock(hotdog),11);
  assert.equal((await line(first)).subtotal,'65.00');
  report = await performance(hotdog);
  assert.deepEqual([report.units_sold,report.regular_units_sold,report.bundle_units_sold,report.sales_revenue,report.cogs,report.gross_profit],[19,1,18,350,190,160]);
  await as('','anon');
  await assert.rejects(rows('select pricing_snapshot from public.sale_items'),/permission denied/);
  await rows("select set_config('request.headers','{\"cf-connecting-ip\":\"192.0.2.117\"}',false)");
  const { result:lookup } = await one("select public.search_customer_balances('Bundle test buyer') as result");
  const { result:statement } = await one('select public.get_customer_balance($1) as result',[lookup.matches[0].selection]);
  assert.ok(statement.events[0].items.some(({pricing_snapshot:snapshot}) => snapshot?.subtotal===65 && snapshot.savings===10));
  assert.deepEqual([statement.total,statement.paid,statement.balance],[400,75,325]);
  await db.exec('reset role');
  console.log('Passed: bundle calculation parity, existing and bundled checkout, valid/invalid pack and ingredient rules, snapshots, shared stock, overselling, payments, reporting, template copying, direct admin template saves, and RLS.');
}
