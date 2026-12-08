import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function testTusokIngredients(db, admin, staff) {
  const rows = async (sql, args = []) => (await db.query(sql,args)).rows;
  const first = async (...args) => (await rows(...args))[0];
  const value = async (...args) => (await first(...args))?.value;
  const event = randomUUID();
  const copy = randomUUID();
  const bundlePrices = [{quantity:2,price:35}];
  const ingredients = [
    {name:'Quail Eggs',cost:200},{name:'Flour',cost:30},{name:'Cooking Oil',cost:50},{name:'Sauce',cost:20},
  ];
  async function as(user) {
    await db.exec('reset role');
    await rows("select set_config('request.jwt.claim.sub',$1,false)",[user]);
    await db.exec('set role authenticated');
  }
  const create = (id,date,items = []) => rows('select public.create_date_bazaar($1,$2,$3)',[id,date,JSON.stringify(items)]);
  const inventory = (id) => first(`select p.stock,p.serving_size,p.configuration,p.template_id,v.stock_value
    from public.products p join public.bazaar_inventory_values() v on v.id=p.id::text where p.id::text=$1`,[id]);
  const report = (id) => value('select public.bazaar_financial_summary($1) as value',[id]);
  const share = (id) => value('select public.bazaar_product_share_summary($1) as value',[id]);

  const category = await value("select id as value from public.categories where kind='product' and lower(name)='tusok-tusok'")
    ?? await value("insert into public.categories(kind,name) values ('product','Tusok-Tusok') returning id as value");
  await as(admin);
  const date = await value("select (now() at time zone 'Asia/Manila')::date::text as value");
  const product = {product_name:'Kwek-kwek ingredients fixture',event_id:event,category_id:category,price:20};
  const advance = {contributor:'Ingredients contributor', date,profit_share_percentage:30,confirm_product_share:true};
  const produce = (request, id = null) => value(`select public.save_bazaar_produced_product($1,$2,$3,$4,50,null,0,$5,$6) as value`,[
    JSON.stringify({...product,configuration:{bundle_prices:bundlePrices},save_template:id == null}),
    request,event,JSON.stringify(ingredients),id,JSON.stringify(advance),
  ]);
  const buyPack = (eventId,id) => value('select public.save_bazaar_catalog_product($1,$2,$3,$4) as value',[
    JSON.stringify({...product,event_id:eventId,serving_size:'3 pieces',configuration:{unit:'pieces',bundle_prices:bundlePrices}}),
    id,randomUUID(),JSON.stringify({event:eventId,unit:'pieces',packs:1,units_per_pack:9,units_per_serving:3,
      purchase_cost:15,selling_price:20,method:'Cash',purchase_date:date}),
  ]);
  await create(event,'2027-04-10');
  const request = randomUUID();
  const id = await produce(request);
  assert.equal(await produce(request),id);
  const saved = await inventory(id);
  assert.deepEqual([saved.stock,saved.serving_size,Number(saved.stock_value),saved.configuration.unit],[50,'1 serving',300,'servings']);
  assert.equal(saved.configuration.cup_size_oz,undefined);
  assert.deepEqual(saved.configuration.ingredients,ingredients.map(({name,cost}) => ({name,reference_cost:cost})));
  assert.deepEqual(saved.configuration.bundle_prices,bundlePrices);
  const template = await value('select configuration as value from public.bazaar_product_templates where id=$1',[saved.template_id]);
  assert.deepEqual(template,saved.configuration);
  const expenses = await rows('select amount,funding_source from public.expenses where event_id=$1 and voided_at is null',[event]);
  assert.deepEqual(expenses.map(({amount,funding_source}) => [Number(amount),funding_source]),[[300,'personal']]);
  assert.equal((await share(event)).rows[0].original_advance,300);
  await assert.rejects(buyPack(event,id),/remaining servings and loose pieces/);
  assert.deepEqual(await inventory(id),saved);

  await as(staff);
  await assert.rejects(produce(randomUUID()),/Access denied/);
  await as(admin);
  await rows("select public.transition_bazaar($1,'active')",[event]);
  const sale = await value("select public.create_bazaar_order($1,$2,$3,null,'Tusok costing customer',null,'','Cash',35,35,'') as value",[
    randomUUID(),JSON.stringify([{id,quantity:2,unit_price:20,serving_size:'1 serving',bundle_prices:bundlePrices,subtotal:35}]),event,
  ]);
  assert.deepEqual([Number((await report(event)).sales),Number((await report(event)).cost),(await inventory(id)).stock],[35,12,48]);
  const snapshot = await first('select serving_size,quantity,subtotal,pricing_snapshot from public.sale_items where sale_id=$1',[sale]);
  const estimate = (await share(event)).rows[0];
  const closeReview = JSON.stringify({[id]:{action:'keep',expected:48},confirm_profit_sharing:true,
    reviewed_profit_shares:{[id]:{expense:estimate.expense_id,percentage:estimate.percentage,mixed:estimate.mixed_funding,
      profit:estimate.distributable_profit,paid:estimate.reimbursed,payable:estimate.total_payable}}});
  await rows('select public.complete_date_bazaar($1,$2)',[event,closeReview]);
  const closed = await report(event);
  const finalized = (await share(event)).rows[0];
  assert.deepEqual([finalized.original_advance,finalized.contributor_share],[300,6.9]);
  await assert.rejects(produce(randomUUID(),id),/active or upcoming/);

  const lineup = await value('select public.bazaar_reusable_lineup($1) as value',[event]);
  assert.deepEqual(lineup[0].configuration,saved.configuration);
  await create(copy,'2027-04-11',lineup);
  const copiedId = await value('select id::text as value from public.products where event_id=$1',[copy]);
  const copied = await inventory(copiedId);
  assert.deepEqual([copied.stock,Number(copied.stock_value),copied.configuration],[0,0,saved.configuration]);
  assert.deepEqual(await rows('select id from public.expenses where event_id=$1',[copy]),[]);
  assert.deepEqual((await share(copy)).rows,[]);
  const defaults = randomUUID();
  await rows('update public.bazaar_product_templates set is_default=true where id=$1',[saved.template_id]);
  const defaultProduct = await first(`select product_name,category_id,price,serving_size,configuration,id as template_id
    from public.bazaar_product_templates where id=$1 and is_default`,[saved.template_id]);
  await create(defaults,'2027-04-12',[defaultProduct]);
  const defaultId = await value('select id::text as value from public.products where event_id=$1',[defaults]);
  assert.deepEqual((await inventory(defaultId)).configuration,saved.configuration);
  assert.equal((await inventory(defaultId)).stock,0);
  assert.deepEqual(await rows('select id from public.expenses where event_id=$1',[defaults]),[]);
  await buyPack(copy,copiedId);
  const pack = await inventory(copiedId);
  assert.deepEqual([pack.stock,pack.configuration.unit,pack.configuration.ingredients,Number(pack.stock_value)],[3,'pieces',undefined,15]);
  assert.deepEqual(await report(event),closed);
  assert.deepEqual(await first('select serving_size,quantity,subtotal,pricing_snapshot from public.sale_items where sale_id=$1',[sale]),snapshot);
  await db.exec('reset role');
  console.log('Passed: Tusok-tusok production, one expense and advance, bundle COGS and finalized shares, authorization, cost-method changes, and zero-stock copying without financial history.');
}
