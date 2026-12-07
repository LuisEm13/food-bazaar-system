import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resizePieceServing } from '../src/utils/pieceServing.js';

export async function testPieceServing(db,admin,staff) {
  const rows = async (sql,args = []) => (await db.query(sql,args)).rows;
  const value = async (...args) => (await rows(...args))[0]?.value;
  const event = randomUUID();
  const encode = JSON.stringify;
  async function as(id,role = 'authenticated') {
    await db.exec('reset role');
    await rows("select set_config('request.jwt.claim.sub',$1,false)",[id]);
    await db.exec(`set role ${role}`);
  }
  const close = (id,review) => rows('select public.complete_date_bazaar($1,$2)',[id,encode(review)]);
  await as(admin);
  const previous = await value("select id as value from public.bazaar_events where status='active'");
  if (previous) {
    const remaining = await rows('select id::text,stock from public.products where event_id=$1 and stock>0',[previous]);
    await close(previous,Object.fromEntries(remaining.map(({ id,stock }) => [id,{action:'keep',expected:stock}])));
  }
  await rows("select public.create_date_bazaar($1,'2027-03-25','[]')",[event]);
  const pair = [{quantity:2,price:72}];
  const batch = (units,perServing,cost) => encode({event,unit:'pieces',packs:1,units_per_pack:units,
    units_per_serving:perServing,purchase_cost:cost,selling_price:40,method:'Cash'});
  const product = await value('select public.save_bazaar_catalog_product($1,null,$2,$3) as value',[
    encode({product_name:'Serving resize fixture',event_id:event,price:40,configuration:{bundle_prices:pair},save_template:true}),
    randomUUID(),batch(18,2,90),
  ]);
  await rows("select public.transition_bazaar($1,'active')",[event]);
  const inventory = async () => (await rows(`select p.serving_size,p.stock,p.loose_pieces,v.stock_value,p.configuration
    from public.products p join public.bazaar_inventory_values() v on v.id=p.id::text where p.id::text=$1`,[product]))[0];
  const financials = () => value('select public.bazaar_financial_summary($1) as value',[event]);
  const sell = (quantity,serving_size,subtotal) => value(`select public.create_bazaar_order($1,$2,$3,null,null,null,'','Cash',0,0,'') as value`,[
    randomUUID(),encode([{id:product,quantity,unit_price:40,serving_size,bundle_prices:pair,subtotal}]),event,
  ]);
  const voidOrder = (sale) => rows("select public.void_bazaar_order($1,'Fixture restore')",[sale]);
  const resize = (size,before,stock,loose,request=randomUUID()) => value('select public.save_bazaar_catalog_product($1,$2,$3,null) as value',[
    encode({ product_name:'Serving resize fixture',price:40,event_id:event,update_template:true,
      serving_change:{size,before,stock,loose,request} }),product,request,
  ]);
  const original = await sell(1,'2 pieces',40);
  const before = await financials();
  const request = randomUUID();
  assert.deepEqual(resizePieceServing({stock:8,current:2,next:5}),{stock:3,loose:1});
  await assert.rejects(resize(5,2,9,0),/stock changed/);
  await assert.rejects(resize(0,2,8,0),/positive whole number/);
  await resize(5,2,8,0,request);
  await resize(5,2,8,0,request);
  const resized = await inventory();
  assert.deepEqual([resized.serving_size,resized.stock,resized.loose_pieces,Number(resized.stock_value)],['5 pieces',3,1,80]);
  assert.deepEqual(resized.configuration.bundle_prices,pair);
  assert.equal(resized.configuration.units_per_serving,5);
  assert.deepEqual(await financials(),before,'Repacking creates no expenses or sales');
  assert.equal((await rows("select quantity,delta from public.inventory_movements where product_id::text=$1 and kind='serving_resize'",[product])).length,1);
  assert.equal(await value(`select (configuration->>'units_per_serving')::int as value from public.bazaar_product_templates where product_name='Serving resize fixture'`),5);
  assert.equal(await value('select serving_size as value from public.sale_items where sale_id=$1',[original]),'2 pieces');
  await assert.rejects(sell(1,'2 pieces',40),{code:'BZ001'});
  // A price between the cost of 5 pieces and the entire pool divided by 3 is valid.
  await rows('select public.adjust_bazaar_selling_price($1,$2,40,26,false)',[event,product]);
  await rows('select public.adjust_bazaar_selling_price($1,$2,26,40,false)',[event,product]);
  const newOrder = await sell(3,'5 pieces',112);
  assert.deepEqual([(await inventory()).stock,(await inventory()).loose_pieces,Number((await inventory()).stock_value)],[0,1,5]);
  assert.equal((await financials()).cost,before.cost+75);
  await voidOrder(original);
  assert.deepEqual([(await inventory()).stock,(await inventory()).loose_pieces,Number((await inventory()).stock_value)],[0,3,15]);
  assert.equal(await value("select delta as value from public.inventory_movements where sale_id=$1 and kind='restore'",[original]),0);
  await voidOrder(newOrder);
  assert.deepEqual([(await inventory()).stock,(await inventory()).loose_pieces,Number((await inventory()).stock_value)],[3,3,90]);
  await assert.rejects(rows('select public.receive_bazaar_purchase($1,$2,$3)',[randomUUID(),product,batch(10,2,50)]),/same unit and units per serving/);
  await rows('select public.receive_bazaar_purchase($1,$2,$3)',[randomUUID(),product,batch(10,5,50)]);
  assert.deepEqual([(await inventory()).stock,(await inventory()).loose_pieces,Number((await inventory()).stock_value)],[5,3,140]);
  const smallBatch = randomUUID();
  const small = await value('select public.save_bazaar_catalog_product($1,null,$2,$3) as value',[
    encode({product_name:'Single serving fixture',event_id:event,price:40}),smallBatch,batch(5,5,25),
  ]);
  const resizeSmall = randomUUID();
  await value('select public.save_bazaar_catalog_product($1,$2,$3,null) as value',[encode({product_name:'Single serving fixture',price:40,
    serving_change:{size:4,before:5,stock:1,loose:0,request:resizeSmall}}),small,resizeSmall]);
  const originalExpense = await value('select expense_id as value from public.inventory_purchase_batches where id=$1',[smallBatch]);
  await assert.rejects(rows("select public.void_bazaar_purchase_expense($1,'Fixture reversal')",[originalExpense]),/later stock activity/);
  await as(staff);
  await assert.rejects(resize(7,5,5,3),/Access denied/);
  await as(admin);
  await close(event,{[product]:{action:'keep',expected:5},[small]:{action:'keep',expected:1}});
  assert.equal(await value('select closing_loose_pieces as value from public.products where id::text=$1',[product]),3);
  await assert.rejects(resize(7,5,5,3),/active or upcoming/);
  await db.exec('reset role');
  console.log('Passed: editable piece servings, loose inventory and exact COGS, old order restoration, Realtime-safe quotes, restocking, templates, closure and permissions.');
}
