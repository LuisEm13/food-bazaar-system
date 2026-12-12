import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function testQuickRestock(db, admin, staff) {
  const rows = async (sql, args = []) => (await db.query(sql,args)).rows;
  const first = async (...args) => (await rows(...args))[0];
  const value = async (...args) => (await first(...args))?.value;
  const event = randomUUID();
  const other = randomUUID();
  const bundles = [{quantity:2,price:40}];
  async function as(user) {
    await db.exec('reset role');
    await rows("select set_config('request.jwt.claim.sub',$1,false)",[user]);
    await db.exec('set role authenticated');
  }
  const create = (id,date) => rows("select public.create_date_bazaar($1,$2,'[]')",[id,date]);
  const add = (name, servingSize, configuration) => value('select public.save_bazaar_product($1,null) as value',[
    JSON.stringify({product_name:name,event_id:event,serving_size:servingSize,price:25,configuration}),
  ]);
  const config = {unit:'pieces',units_per_pack:20,units_per_serving:3,bundle_prices:bundles};
  await as(admin);
  const date = await value("select (now() at time zone 'Asia/Manila')::date::text as value");
  await create(event,'2027-04-20');
  await create(other,'2027-04-21');
  const item = await add('Quick Hotdog','3 pieces',config);
  const unused = await add('Unused inventory product','3 pieces',config);
  const shared = await value('select public.save_bazaar_product($1,null) as value',[JSON.stringify({product_name:'Unused shared product',price:25})]);
  const remove = (id) => rows('select public.delete_bazaar_product($1)',[id]);
  await assert.rejects(add(' quick  hotdog ','3 pieces',config),/already exists/);
  const recipe = {unit:'servings',ingredients:[{name:'Flour',reference_cost:50}]};
  const dessert = await add('Quick dessert','1 serving',recipe);
  const drink = await add('Quick drink','12 oz cup',{...recipe,unit:'cups',cup_size_oz:12});
  const receive = (id,type,quantity,cost,{request=randomUUID(),eventId=event,advance=null,serving='3 pieces',
    pieces=3,pack=20,production=false,funding=null}={}) => value('select public.receive_bazaar_purchase($1,$2,$3) as value',[
    request,id,JSON.stringify({event:eventId,method:'Cash',purchase_date:date,advance,funding_source:funding,purchase_cost:production ? 0 : cost,
      production_cost:production ? cost : 0, restock:{type,quantity,serving_size:serving,pieces_per_serving:pieces,pieces_per_pack:pack}}),
  ]);
  async function inventory(id) {
    const row = await first(`select p.stock,p.loose_pieces,p.serving_size,p.price,p.configuration,v.stock_value
      from public.products p join public.bazaar_inventory_values() v on v.id=p.id::text where p.id::text=$1`,[id]);
    return {...row,stock_value:Number(row.stock_value)};
  }
  const stock = async (id = item) => {
    const row = await inventory(id);
    return [row.stock,row.loose_pieces,row.stock_value];
  };
  const reversal = async (request) => {
    const id = await value('select expense_id as value from public.inventory_purchase_batches where id=$1',[request]);
    return rows("select public.void_bazaar_purchase_expense($1,'Fixture correction')",[id]);
  };
  await as(staff);
  await assert.rejects(receive(item,'pack',2,200),/Access denied/);
  await assert.rejects(remove(unused),/Access denied/);
  await as(admin);
  await remove(unused);
  await remove(unused);
  await remove(shared);
  assert.equal(await value('select count(*)::int as value from public.products where id::text in ($1,$2) and deleted_at is not null and not is_active',[unused,shared]),2);
  const stockedDelete = await add('Stocked deletion test','3 pieces',config);
  await receive(stockedDelete,'pack',1,100);
  await remove(stockedDelete);
  assert.deepEqual(await stock(stockedDelete),[6,2,100]);
  assert.equal(await value('select deleted_at is not null and not is_active as value from public.products where id::text=$1',[stockedDelete]),true);
  await add('Stocked deletion test','3 pieces',config);
  await assert.rejects(receive(item,'pack',2,200,{eventId:other}),/different inventory/);
  await assert.rejects(receive(item,'pack',2,200,{pack:18}),/configuration changed/);
  const loose = randomUUID();
  await receive(item,'pieces',2,10,{request:loose});
  assert.deepEqual(await stock(),[0,2,10]);
  await reversal(loose);
  assert.deepEqual(await stock(),[0,0,0]);
  const packRequest = randomUUID();
  await Promise.all([receive(item,'pack',2,200,{request:packRequest}),receive(item,'pack',2,200,{request:packRequest})]);
  assert.deepEqual(await stock(),[13,1,200]);
  await receive(item,'pack',2,200);
  assert.deepEqual(await stock(),[26,2,400]);
  const piecesRequest = randomUUID();
  await receive(item,'pieces',10,55,{request:piecesRequest});
  assert.deepEqual(await stock(),[30,0,455]);
  await reversal(piecesRequest);
  assert.deepEqual(await stock(),[26,2,400]);
  assert.deepEqual((await inventory(item)).configuration,config);
  await Promise.all([receive(item,'pieces',1,5),receive(item,'pieces',2,10)]);
  assert.deepEqual(await stock(),[27,2,415]);
  assert.equal((await first('select amount from public.expenses where id=(select expense_id from public.inventory_purchase_batches where id=$1)',[packRequest])).amount,'200.00');

  const advance = {contributor:'Restock contributor',date,profit_share_percentage:30,confirm_product_share:true};
  await receive(dessert,'servings',10,60,{serving:'1 serving',pieces:null,pack:null,production:true,advance});
  await assert.rejects(receive(dessert,'servings',2,20,{serving:'1 serving',pieces:null,pack:null,production:true,advance}),/already has a profit-share agreement/);
  assert.deepEqual(await stock(dessert),[10,0,60]);
  await receive(dessert,'servings',2,20,{serving:'1 serving',pieces:null,pack:null,production:true,advance:{...advance,profit_share_percentage:0}});
  await receive(drink,'cups',10,25,{serving:'12 oz cup',pieces:null,pack:null,production:true});
  assert.deepEqual(await stock(dessert),[12,0,80]);
  assert.deepEqual(await stock(drink),[10,0,25]);
  assert.deepEqual((await inventory(dessert)).configuration,recipe);
  assert.equal((await inventory(drink)).serving_size,'12 oz cup');
  assert.equal((await value('select public.bazaar_product_share_summary($1) as value',[event])).rows.length,1);
  assert.deepEqual((await rows('select original_advance from public.bazaar_reimbursement_payables where event_id=$1 order by original_advance',[event]))
    .map((row) => Number(row.original_advance)),[20,60]);

  await rows("select public.transition_bazaar($1,'active')",[event]);
  const order = await value("select public.create_bazaar_order($1,$2,$3,null,'Quick stock customer',null,'','Cash',40,40,'') as value",[
    randomUUID(),JSON.stringify([{id:item,quantity:2,unit_price:25,bundle_prices:bundles,subtotal:40,serving_size:'3 pieces'}]),event,
  ]);
  const recordedItem = () => first('select product_id,quantity,serving_size,unit_price,subtotal,pricing_snapshot from public.sale_items where sale_id=$1',[order]);
  const recorded = await recordedItem();
  const salesFunded = randomUUID();
  await receive(item,'pieces',3,9,{request:salesFunded,funding:'sales'});
  const expenseId = (batch) => value('select expense_id as value from public.inventory_purchase_batches where id=$1',[batch]);
  const expense = await expenseId(salesFunded);
  const funding = () => first('select funding_source,advance_contributor,advance_notes from public.expenses where id=$1',[expense]);
  const editableValues = async (id) => value(`select jsonb_build_object('product_name',product_name,'price',price,
    'serving_size',serving_size,'configuration',configuration,'event_id',event_id) as value from public.products where id::text=$1`,[id]);
  const hotdogValues = await editableValues(item);
  const saveFunding = (values, product, batch, source, contributor = null, notes = null) => value(
    'select public.save_bazaar_product_with_purchase_funding($1,$2,$3) as value',
    [JSON.stringify(values),product,JSON.stringify({batch,source,contributor,notes})]);
  const threshold = () => value('select low_stock_threshold as value from public.products where id::text=$1',[item]);
  assert.equal((await funding()).funding_source,'sales');
  const originalStock = await stock();
  await as(staff);
  await assert.rejects(saveFunding(hotdogValues,item,salesFunded,'capital'),/Access denied/);
  await as(admin);
  assert.equal((await funding()).funding_source,'sales');
  await saveFunding({...hotdogValues,low_stock_threshold:7},item,salesFunded,'personal','Funding correction','Paid from personal cash');
  assert.equal(await threshold(),7);
  assert.equal(Number(await value('select original_advance as value from public.bazaar_reimbursement_payables where id=$1',[expense])),9);
  assert.deepEqual(await funding(),{funding_source:'personal',advance_contributor:'Funding correction',advance_notes:'Paid from personal cash'});
  const protectedBatch = await value(`select b.id as value from public.inventory_purchase_batches b
    join public.bazaar_product_profit_shares s on s.expense_id=b.expense_id where s.event_id=$1`,[event]);
  await assert.rejects(saveFunding({...hotdogValues,low_stock_threshold:12},item,protectedBatch,'capital'),/Choose a recorded purchase batch/);
  assert.equal(await threshold(),7);
  await assert.rejects(saveFunding(await editableValues(dessert),dessert,protectedBatch,'capital'),/audited correction for this profit-share advance/);
  await assert.rejects(rows('update public.expenses set amount=10 where id=$1',[expense]),/amounts can only be changed/);
  await saveFunding(hotdogValues,item,salesFunded,'capital');
  assert.deepEqual(await funding(),{funding_source:'capital',advance_contributor:null,advance_notes:null});
  assert.equal(await value('select count(*)::int as value from public.bazaar_reimbursement_payables where id=$1',[expense]),0);
  assert.deepEqual(await stock(),originalStock);
  assert.deepEqual(await recordedItem(),recorded);
  const performance = (await value('select public.bazaar_product_performance($1) as value',[event])).rows.find((row) => row.id===item);
  assert.equal(performance.units_sold,2);
  assert.equal(performance.prepared,28);
  assert.equal(performance.purchase_cost,424);
  const review = {[item]:{action:'keep',expected:26},[dessert]:{action:'keep',expected:12},[drink]:{action:'keep',expected:10},
    [stockedDelete]:{action:'keep',expected:6},confirm_profit_sharing:true};
  await rows('select public.complete_date_bazaar($1,$2)',[event,JSON.stringify(review)]);
  const closed = await value('select public.bazaar_financial_summary($1) as value',[event]);
  await assert.rejects(receive(item,'pack',1,100),/active or upcoming/);
  await assert.rejects(remove(item),/closed to catalog changes/);
  await assert.rejects(saveFunding(hotdogValues,item,salesFunded,'sales'),/bazaar is completed|bazaar is closed/i);
  assert.deepEqual(await value('select public.bazaar_financial_summary($1) as value',[event]),closed);
  await db.exec('reset role');
  console.log('Passed: quick stock intake, loose pieces and reversals, duplicate and concurrent requests, adjustments, recipe and bundles, expenses, advances, sales history, and RLS.');
}
