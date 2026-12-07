import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function testProfitSharing(db, admin, staff) {
  const rows = async (sql, params = []) => (await db.query(sql,params)).rows;
  const value = async (...args) => (await rows(...args))[0].value;
  const event = randomUUID();
  const next = randomUUID();
  const today = await value("select (now() at time zone 'Asia/Manila')::date::text as value");
  const funds = () => value('select public.bazaar_available_funds() as value');
  const summary = () => value('select public.bazaar_product_share_summary($1) as value',[event]);
  const close = (id,review) => rows('select public.complete_date_bazaar($1,$2)',[id,JSON.stringify(review)]);
  const pay = (expense, amount, allocation, request = randomUUID(), method = 'Cash') => rows(
    'select public.record_bazaar_contributor_payment($1,$2,$3,$4,$5,null,null,$6)',[request,expense,amount,method,today,allocation]);
  const advance = (percent, confirmed = true) => ({
    contributor:'Member A',date:today,profit_share_percentage:percent,confirm_product_share:confirmed,
  });
  const bundles = [{quantity:2,price:40}];
  const batch = (cost, share, price = 20) => JSON.stringify({event,unit:'pieces',packs:1,units_per_pack:20,units_per_serving:1,
    purchase_cost:cost,selling_price:price,method:'Cash',advance:share});
  const buy = (name,cost,share,request = randomUUID(),bundled = false) => value('select public.save_bazaar_catalog_product($1,null,$2,$3) as value',[
    JSON.stringify({product_name:name,price:bundled ? 25 : 20,event_id:event,configuration:bundled ? {bundle_prices:bundles} : undefined}),
    request,batch(cost,share,bundled ? 25 : 20),
  ]);
  const sell = (product,quantity,price,paid = 0,bundled = false) => value(
    `select public.create_bazaar_order($1,$2,$3,(select id from public.customers where name='Profit sharing fixture'),
      'Profit sharing fixture','','','Cash',$4,$4,'') as value`,
    [randomUUID(),JSON.stringify([{id:product,quantity,unit_price:price,...(bundled ? {bundle_prices:bundles,subtotal:400} : {})}]),event,paid]);
  const payable = (id) => value('select to_jsonb(p) as value from public.bazaar_reimbursement_payables p where id=$1',[id]);

  await rows("select set_config('request.jwt.claim.sub',$1,false)",[admin]);
  await db.exec('set role authenticated');
  const [active] = await rows("select id from public.bazaar_events where status='active'");
  if (active) await close(active.id,Object.fromEntries((await rows('select id::text,stock from public.products where event_id=$1 and stock>0',[active.id]))
    .map(({id,stock}) => [id,{action:'keep',expected:stock}])));
  await rows("select public.create_date_bazaar($1,'2027-01-02','[]')",[event]);
  const request = randomUUID();
  const hotdog = await buy('Hotdog profit fixture',200,advance(50),request,true);
  assert.equal(await buy('Hotdog profit fixture',200,advance(50),request,true),hotdog);
  const fries = await buy('Fries profit fixture',200,advance(30));
  const mixed = await buy('Mixed price profit fixture',200,advance(50));
  const loss = await buy('Loss profit fixture',200,advance(100));
  const breakEven = await buy('Zero profit fixture',200,advance(50));
  const ordinary = await buy('Ordinary abono fixture',10,advance(0));
  await buy('Bazaar funds fixture',20,null);
  const lineup = await value('select public.bazaar_reusable_lineup($1) as value',[event]);
  assert.ok(lineup.some(({product_name}) => product_name === 'Hotdog profit fixture'));
  await rows("select public.create_date_bazaar($1,'2027-01-03',$2)",[next,JSON.stringify(lineup)]);
  assert.equal(await value('select count(*) as value from public.bazaar_reimbursement_payables where event_id=$1',[next]),0);
  await assert.rejects(buy('Invalid rate low',200,advance(-1)),/profit share from 0 to 100/);
  await assert.rejects(buy('Invalid rate high',200,advance(100.01)),/profit share from 0 to 100/);
  await assert.rejects(buy('Unconfirmed agreement',200,advance(20,false)),/Confirm that this agreement/);
  await assert.rejects(rows('select public.receive_bazaar_purchase($1,$2,$3)',[randomUUID(),fries,batch(200,advance(20))]),/already has a profit-share agreement/);
  await rows('select public.receive_bazaar_purchase($1,$2,$3)',[randomUUID(),fries,batch(200,null)]);
  await rows("select public.transition_bazaar($1,'active')",[event]);
  await sell(hotdog,20,25,400,true);
  await rows('select public.adjust_bazaar_selling_price($1,$2,20,30,false)',[event,mixed]);
  await sell(mixed,10,30);
  await rows('select public.adjust_bazaar_selling_price($1,$2,30,20,false)',[event,mixed]);
  await sell(mixed,10,20);
  const friesOrder = await sell(fries,10,20,200);
  await rows('select public.adjust_bazaar_selling_price($1,$2,20,7,true)',[event,loss]);
  await sell(loss,10,7);
  await rows('select public.adjust_bazaar_selling_price($1,$2,20,10,false)',[event,breakEven]);
  await sell(breakEven,20,10);
  await rows("select public.adjust_bazaar_stock_once($1,$2,$3,'waste',1,'Fixture loss',null)",[randomUUID(),fries,event]);
  await rows("select public.add_bazaar_cash_funds($1,1000,'Cash',$2)",[randomUUID(),today]);
  await rows("select public.add_bazaar_cash_funds($1,1000,'GCash',$2)",[randomUUID(),today]);
  const estimates = await summary();
  const find = (data,product) => data.rows.find((row) => row.product_id===product);
  const hot = find(estimates,hotdog);
  const mixedShare = find(estimates,mixed);
  const friesShare = find(estimates,fries);
  assert.equal(estimates.rows.length,5);
  assert.deepEqual([hot.original_advance,hot.actual_sales,hot.cogs,hot.distributable_profit,hot.contributor_share,hot.retained_profit,hot.total_payable],
    [200,400,200,200,100,100,200]);
  assert.deepEqual([mixedShare.actual_sales,mixedShare.cogs,mixedShare.distributable_profit,mixedShare.contributor_share],[500,200,300,150]);
  assert.deepEqual([friesShare.distributable_profit,friesShare.mixed_funding,friesShare.contributor_share],[90,true,27]);
  assert.equal(find(estimates,loss).contributor_share,0);
  assert.deepEqual([find(estimates,breakEven).distributable_profit,find(estimates,breakEven).contributor_share],[0,0]);
  assert.equal(find(estimates,ordinary),undefined);
  assert.deepEqual([estimates.product_gross,estimates.direct_costs_and_losses,estimates.contributor_shares,estimates.outstanding_share],[570,10,277,0]);
  await assert.rejects(pay(hot.expense_id,1,'share'),/exceeds the outstanding/);
  const gcash = (await funds()).gcash;
  const adjustFunds = (delta) => rows("select public.record_bazaar_funds_adjustment($1,'adjustment',0,$2,$3,'Fixture GCash adjustment')",[randomUUID(),delta,today]);
  await adjustFunds(-gcash);
  await assert.rejects(pay(hot.expense_id,1,'advance',randomUUID(),'GCash'),/selected fund is insufficient/);
  assert.equal((await payable(hot.expense_id)).remaining,200);
  await adjustFunds(gcash);
  const beforePrepayment = await funds();
  await pay(hot.expense_id,75,'advance');
  assert.equal((await funds()).cash, beforePrepayment.cash-75);
  const review = {
    [fries]:{expected:29,action:'transfer',quantity:2,destination:next},
    [loss]:{expected:10,action:'donation',quantity:10,reason:'Fixture donation'},
    [ordinary]:{expected:20,action:'keep'},
  };
  for (const {id,stock} of await rows('select id::text,stock from public.products where event_id=$1 and stock>0',[event])) {
    review[id] ??= { expected:stock,action:'keep' };
  }
  await assert.rejects(close(event,review),/mixed funding/);
  const beforeFinalization = await funds();
  await rows("select set_config('realtime.topic','kkc-bazaar-admin',false)");
  const financeMessages = () => value("select count(*) as value from realtime.messages where topic='kkc-bazaar-admin' and event='finance' and payload='{}' and private");
  const messagesBeforeClose = await financeMessages();
  const confirmed = { ...review,confirm_profit_sharing:true,
    reviewed_profit_shares:Object.fromEntries(estimates.rows.map((row) => [row.product_id,{
      expense:row.expense_id,percentage:row.percentage,mixed:row.mixed_funding,
      profit:row.product_id === loss ? -130 : row.distributable_profit,
      paid:row.product_id === hotdog ? 75 : row.reimbursed,payable:row.total_payable,
    }])) };
  await assert.rejects(close(event,{ ...confirmed,reviewed_profit_shares:{...confirmed.reviewed_profit_shares,
    [hotdog]:{...confirmed.reviewed_profit_shares[hotdog],paid:0}} }),/profit-sharing review changed/);
  await close(event,confirmed);
  await close(event,{...review,confirm_profit_sharing:true});
  assert.equal(await financeMessages(),messagesBeforeClose+1);
  assert.equal((await funds()).cash,beforeFinalization.cash);
  const final = await summary();
  assert.deepEqual([find(final,hotdog).total_payable,find(final,hotdog).remaining,find(final,loss).retained_profit],[300,225,-130]);
  assert.deepEqual([final.contributor_shares,final.outstanding_share],[277,277]);
  assert.deepEqual([final.product_earnings,final.direct_costs_and_losses,find(final,fries).mixed_funding],[460,110,true]);
  assert.equal((await value('select public.bazaar_profit_deposit_status($1) as value',[event])).status,'uses_collections');
  await assert.rejects(rows('select public.deposit_bazaar_net_profit($1,460)',[event]),/There is no net profit available/);
  const payment = randomUUID();
  await pay(hot.expense_id,160,'combined',payment);
  await pay(hot.expense_id,160,'combined',payment);
  assert.deepEqual(await rows('select amount,profit_share_amount from public.bazaar_reimbursement_payments where id=$1',[payment]),[{amount:'160.00',profit_share_amount:'35.00'}]);
  assert.deepEqual([(await payable(hot.expense_id)).advance_remaining,(await payable(hot.expense_id)).profit_share_remaining],[0,65]);
  await assert.rejects(pay(hot.expense_id,66,'share'),/exceeds the outstanding/);
  const beforeSharePayment = await funds();
  await pay(hot.expense_id,65,'share',randomUUID(),'GCash');
  assert.equal((await funds()).gcash,beforeSharePayment.gcash-65);
  assert.equal((await payable(hot.expense_id)).remaining,0);
  await rows("select public.record_bazaar_payment($1,$2,15,'Cash','Review after closure',null,true)",[friesOrder,randomUUID()]);
  const affected = find(await summary(),fries);
  assert.equal(affected.needs_adjustment,true);
  assert.equal(affected.contributor_share,27);
  const correction = randomUUID();
  await rows('select public.adjust_bazaar_profit_share($1,$2,$3)',[correction,friesShare.expense_id,'Reviewed fixture adjustment']);
  assert.equal(find(await summary(),fries).contributor_share,22.5);
  await rows('select public.adjust_bazaar_profit_share($1,$2,$3)',[correction,friesShare.expense_id,'Reviewed fixture adjustment']);
  assert.equal(await value('select count(*) as value from public.bazaar_profit_share_adjustments where expense_id=$1',[friesShare.expense_id]),1);
  assert.equal(await value('select count(*) as value from public.bazaar_product_profit_shares where event_id=$1',[next]),0);
  const drinkCategory = await value("select id as value from public.categories where lower(name)='drinks'");
  const produced = await value('select public.save_bazaar_produced_product($1,$2,$3,$4,10,12,10,null,$5) as value',[
    JSON.stringify({product_name:'Ingredient profit fixture',category_id:drinkCategory,price:35,event_id:next}),randomUUID(),next,
    JSON.stringify([{name:'Mango',cost:60}]),JSON.stringify(advance(30)),
  ]);
  const producedShare = find(await value('select public.bazaar_product_share_summary($1) as value',[next]),produced);
  assert.deepEqual([producedShare.original_advance,producedShare.percentage,producedShare.contributor_share],[70,30,0]);
  await rows("select set_config('request.jwt.claim.sub',$1,false)",[staff]);
  await assert.rejects(summary(),/Access denied/);
  assert.deepEqual(await rows('select expense_id from public.bazaar_product_profit_shares'),[]);
  assert.equal(await financeMessages(),0);
  await db.exec('reset role');
  await db.exec('set role anon');
  await assert.rejects(summary(),/permission denied/);
  await db.exec('reset role');
  console.log('Passed: product-share percentages and prices, both purchase forms, inventory, closing review, copied lineups, audited refunds, cash and split payments, and private Realtime/RLS.');
}
