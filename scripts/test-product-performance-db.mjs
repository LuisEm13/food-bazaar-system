import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function testProductPerformance(db, admin, staff, activeEvent) {
  const query = async (sql, values = []) => (await db.query(sql,values)).rows;
  const value = async (...args) => (await query(...args))[0].value;
  const event = randomUUID();
  const next = randomUUID();
  async function caller(id, role = 'authenticated') {
    await db.exec('reset role');
    await query("select set_config('request.jwt.claim.sub',$1,false)",[id]);
    await db.exec(`set role ${role}`);
  }
  async function purchase(name, price, qty, cost) {
    return value('select public.save_bazaar_catalog_product($1,null,$2,$3) as value',[
      JSON.stringify({product_name:name,price,event_id:event,save_template:true}),randomUUID(),
      JSON.stringify({event,unit:'cups',packs:1,units_per_pack:qty,units_per_serving:1,purchase_cost:cost,selling_price:price,method:'Cash'}),
    ]);
  }
  const adjust = (product, current, price, confirmed = false, bazaar = event) => query(
    'select public.adjust_bazaar_selling_price($1,$2,$3,$4,$5)',[bazaar,product,current,price,confirmed]);
  const order = (items, paid, request = randomUUID()) => value(
    `select public.create_bazaar_order($1,$2,$3,(select id from public.customers where name='Product performance fixture'),
      'Product performance fixture','','','Cash',$4,$4,'') as value`,
    [request,JSON.stringify(items.map(([id,quantity,unit_price]) => ({id,quantity,unit_price}))),event,paid]);
  const performance = () => value('select public.bazaar_product_performance($1) as value',[event]);

  await caller(admin);
  await query("select public.complete_date_bazaar($1,'{}')",[activeEvent]);
  await query("select public.create_date_bazaar($1,'2026-12-31','[]')",[event]);
  const mango = await purchase('Mango Tapioca price fixture',40,30,600);
  const snack = await purchase('Snack price fixture',15,4,40);
  const jelly = await purchase('Jelly price fixture',7,3,15);
  await query('select public.receive_bazaar_purchase($1,$2,$3)',[randomUUID(),snack,JSON.stringify({
    event,unit:'cups',packs:1,units_per_pack:2,units_per_serving:1,purchase_cost:40,selling_price:15,method:'Cash',
  })]);
  await assert.rejects(adjust(mango,40,25),/active bazaar/);
  await query("select public.transition_bazaar($1,'active')",[event]);
  const original = await order([[mango,20,40]],800);
  const financialBefore = await value('select public.bazaar_financial_summary($1) as value',[event]);
  await assert.rejects(adjust(mango,40,-1),/valid selling price/);
  await assert.rejects(adjust(mango,40,25.001),/valid selling price/);
  await assert.rejects(adjust(mango,40,19),/below-cost/);
  await caller(staff);
  await assert.rejects(adjust(mango,40,25,true),/Access denied/);
  await assert.rejects(performance(),/Access denied/);
  await caller('', 'anon');
  await assert.rejects(performance(),/permission denied/);
  await caller(admin);
  await query("select set_config('realtime.topic','kkc-bazaar',false)");
  const notices = () => value("select count(*) as value from realtime.messages where event='catalog' and private");
  const before = await notices();
  await adjust(mango,40,25);
  assert.equal(await notices(),before+1);
  assert.deepEqual(await value('select public.bazaar_financial_summary($1) as value',[event]),financialBefore);
  await assert.rejects(adjust(mango,40,30),/Another user changed/);
  await assert.rejects(order([[mango,10,40]],400),{code:'BZ001'});
  const reduced = await order([[mango,10,25]],0);
  await adjust(mango,25,40);
  assert.equal(await value('select adjusted_price as value from public.products where id::text=$1',[mango]),null);
  await adjust(mango,40,25);
  assert.deepEqual(await query('select total,amount_paid,balance from public.sales where id in ($1,$2) order by total desc',[original,reduced]),[
    {total:'800.00',amount_paid:'800.00',balance:'0.00'},{total:'250.00',amount_paid:'0.00',balance:'250.00'},
  ]);
  assert.deepEqual(await query('select unit_price from public.sale_items where sale_id in ($1,$2) order by unit_price desc',[original,reduced]),[
    {unit_price:'40.00'},{unit_price:'25.00'},
  ]);

  await adjust(snack,15,10,true);
  const mixed = await order([[snack,3,10],[jelly,1,7]],37);
  await query("select public.record_bazaar_payment($1,$2,5.01,'Cash','Partial refund',null,true)",[mixed,randomUUID()]);
  const cancelled = await order([[jelly,1,7]],7);
  await query("select public.void_bazaar_order($1,'Returned')",[cancelled]);
  await query("select public.adjust_bazaar_stock_once($1,$2,$3,'waste',1,'Damaged',null)",[randomUUID(),jelly,event]);
  const result = () => performance().then(({rows}) => Object.fromEntries(rows.map((row) => [row.id,row])));
  let products = await result();
  assert.deepEqual([products[mango].prepared,products[mango].units_sold,products[mango].sales_revenue,products[mango].cogs,products[mango].gross_profit,products[mango].margin],
    [30,30,1050,600,450,42.86]);
  assert.deepEqual([products[snack].purchase_cost,products[snack].remaining,products[snack].remaining_value,products[snack].sales_revenue,products[snack].cogs,products[snack].gross_profit],
    [80,3,40,25.94,40,-14.06]);
  assert.deepEqual([products[jelly].units_sold,products[jelly].sales_revenue,products[jelly].waste_cost,products[jelly].profit_after_direct],[1,6.05,5,-3.95]);
  const lineup = await value('select public.bazaar_reusable_lineup($1) as value',[event]);
  assert.deepEqual(lineup.map(({price}) => price),[7,40,15]);
  assert.equal(await value('select t.price as value from public.bazaar_product_templates t join public.products p on p.template_id=t.id where p.id::text=$1',[mango]),'40.00');
  await query("select public.create_date_bazaar($1,'2027-01-01',$2)",[next,JSON.stringify(lineup)]);
  await query('select public.complete_date_bazaar($1,$2)',[event,JSON.stringify({
    [jelly]:{expected:1,action:'donation',quantity:1,reason:'Donated'},
    [snack]:{expected:3,action:'transfer',quantity:1,destination:next},
  })]);
  products = await result();
  assert.deepEqual([products[snack].remaining,products[snack].carried_out_value,products[jelly].donated_units,products[jelly].donated_cost],[2,13.33,1,5]);
  await assert.rejects(adjust(mango,25,35),/active bazaar/);
  const closed = await performance();
  const upcoming = await query('select price,adjusted_price from public.products where event_id=$1 order by product_name',[next]);
  assert.deepEqual(upcoming,[{price:'7.00',adjusted_price:null},{price:'40.00',adjusted_price:null},{price:'15.00',adjusted_price:null}]);
  await query("select public.transition_bazaar($1,'active')",[next]);
  assert.deepEqual(await performance(),closed);
  assert.equal(await value("select count(*) as value from public.audit_logs where table_name='products' and record_id=$1 and before_values->'adjusted_price' is distinct from after_values->'adjusted_price' and action='UPDATE' and actor_id=$2",[mango,admin]),3);
  await db.exec('reset role');
  console.log('Passed: event-only pricing, staff and public permissions, price audit, stale checkout, Realtime, mixed-price and weighted costs, refunds, voids, write-offs, closure, and regular-price lineup copy.');
}
