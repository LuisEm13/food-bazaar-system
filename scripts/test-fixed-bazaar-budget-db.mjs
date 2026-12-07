import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { profitAfterReceivables } from '../src/utils/profitReceivables.js';

export async function testFixedBazaarBudget(db, admin, staff, migration) {
  const sample = { profit:763,unpaid:350,contributorShares:0 };
  assert.equal(profitAfterReceivables(sample).adjusted,413);
  assert.equal(profitAfterReceivables({ ...sample,unpaid:250 }).adjusted,513);
  assert.equal(profitAfterReceivables({ ...sample,unpaid:0 }).adjusted,763);
  assert.equal(profitAfterReceivables({ ...sample,profit:null }).adjusted,null);
  assert.equal(profitAfterReceivables({ ...sample,contributorShares:null }).adjusted,null);
  const dated = { ...sample,sharedProductIds:new Set(['42']) };
  assert.equal(profitAfterReceivables(dated,[{sale_items:[{product_id:'41'}]}]).adjusted,413);
  assert.equal(profitAfterReceivables(dated,[{sale_items:[{product_id:'42'}]}]).partialShareScope,true);
  const rows = async (sql, args = []) => (await db.query(sql,args)).rows;
  const value = async (...args) => (await rows(...args))[0]?.value;
  async function as(user, role = 'authenticated') {
    await db.exec('reset role');
    await rows("select set_config('request.jwt.claim.sub',$1,false)",[user]);
    await db.exec('set role ' + role);
  }
  const event = randomUUID();
  const next = randomUUID();
  const today = await value("select (now() at time zone 'Asia/Manila')::date::text as value");
  const budget = (id = event, atCompletion = false) => value('select public.bazaar_event_budget($1,$2) as value',[id,atCompletion]);
  const funds = () => value('select public.bazaar_available_funds() as value');
  const create = (id,date) => rows("select public.create_date_bazaar($1,$2,'[]')",[id,date]);
  const summary = (id) => value('select public.bazaar_financial_summary($1) as value',[id]);
  const share = () => value('select public.bazaar_product_share_summary($1) as value',[event]);
  async function receivableProfit() {
    const report = await summary(event);
    return profitAfterReceivables({ ...report,contributorShares:(await share()).contributor_shares });
  }
  const allocate = (request,amount) => rows("select public.allocate_bazaar_budget($1,$2,$3,'Cash','Extra stock budget')",[request,event,amount]);
  const reimb = (expense,amount,source,part = 'advance',request=randomUUID()) => rows(
    "select public.record_bazaar_funded_reimbursement($1,$2,$3,'Cash',$4,null,null,$5,$6)",[request,expense,amount,today,part,source]);
  const order = (product,qty,price,paid) => value("select public.create_bazaar_order($1,$2,$3,null,null,null,'','Cash',$4,$4,'') as value",
    [randomUUID(),JSON.stringify([{id:product,quantity:qty,unit_price:price}]),event,paid]);
  async function buy(name,cost,price,advance) {
    return value('select public.save_bazaar_catalog_product($1,null,$2,$3) as value',[
      JSON.stringify({product_name:name,price,event_id:event}),randomUUID(),
      JSON.stringify({event,unit:'pieces',packs:1,units_per_pack:10,units_per_serving:1,purchase_cost:cost,selling_price:price,
        purchase_date:today,method:'Cash',advance}),
    ]);
  }

  await as(admin);
  const legacy = randomUUID();
  await create(legacy,'2027-02-13');
  await rows("select public.set_bazaar_opening_funds(900,100,$1,'Existing opening fixture',$2)",[today,legacy]);
  const legacyReport = await summary(legacy);
  const legacyFunds = await funds();
  await db.exec('reset role');
  await db.exec(migration);
  await as(admin);
  assert.deepEqual(await summary(legacy),legacyReport);
  assert.deepEqual(await funds(),legacyFunds);
  assert.equal((await budget(legacy)).fixed,false);

  await rows("select public.add_bazaar_cash_funds($1,10000,'Cash',$2)",[randomUUID(),today]);
  const before = (await funds()).available;
  await create(event,'2027-02-20');
  await create(event,'2027-02-20');
  assert.deepEqual(await budget(),{
    fixed:true,starting:1600,additional:0,expense:0,spent:0,budget_repayments:0,remaining:1600,
    collected:0,outstanding:0,product_costs:0,personal_advances:0,returned:0,sales_expense:0,allocations:[],
  });
  assert.equal((await funds()).available,before-1600);
  await assert.rejects(rows("select public.set_bazaar_opening_funds(1600,0,$1,'Duplicate',$2)",[today,event]),/fixed starting budget/);
  const shop = await buy('Budget stock fixture',500,60);
  const expense = await value(`insert into public.expenses(name,category_id,event_id,amount,method,record_date,purchaser,funding_source)
    values ('Packaging fixture',(select id from public.categories where kind='expense' and active limit 1),$1,467,'Cash',$2,'Fixture','capital') returning id as value`,[event,today]);
  assert.equal((await budget()).remaining,633);
  assert.equal((await budget()).spent,967);
  assert.equal((await funds()).available,before-1600,'Allocated funds must not be debited a second time');
  await rows("select public.void_bazaar_finance('expenses',$1,'Budget reversal fixture')",[expense]);
  assert.equal((await budget()).remaining,1100);
  await rows(`insert into public.expenses(name,category_id,event_id,amount,method,record_date,purchaser,funding_source)
    values ('Corrected packaging fixture',(select id from public.categories where kind='expense' and active limit 1),$1,467,'Cash',$2,'Fixture','capital')`,[event,today]);
  const over = await value(`insert into public.expenses(name,category_id,event_id,amount,method,record_date,purchaser,funding_source)
    values ('Overspend fixture',(select id from public.categories where kind='expense' and active limit 1),$1,700,'Cash',$2,'Fixture','capital') returning id as value`,[event,today]);
  assert.equal((await budget()).remaining,-67);
  await rows("select public.void_bazaar_finance('expenses',$1,'Restore original budget totals')",[over]);

  const personal = await buy('Personal advance fixture',200,60,{contributor:'Member A',date:today,profit_share_percentage:50,confirm_product_share:true});
  assert.equal((await budget()).product_costs,700);
  assert.equal((await budget()).personal_advances,200);
  assert.equal((await budget()).remaining,633);
  const payable = (await share()).rows.find((row) => row.product_id === personal);
  const previousActive = await value("select id as value from public.bazaar_events where status='active'");
  assert.equal(previousActive,undefined);
  await rows("select public.transition_bazaar($1,'active')",[event]);
  assert.equal((await budget()).starting,1600);
  await order(personal,5,60,300);
  const oldDebt = await order(shop,1,60,0);
  const activeProfit = await receivableProfit();
  assert.equal(activeProfit.adjusted,activeProfit.retained-60);
  assert.ok(activeProfit.adjusted<0);
  assert.deepEqual([(await budget()).collected,(await budget()).outstanding,(await budget()).remaining],[300,60,633]);
  const paidGeneral = (await funds()).available;
  await reimb(payable.expense_id,20,'general');
  assert.equal((await funds()).available,paidGeneral-20);
  assert.equal((await budget()).remaining,633);
  const budgetPayment = randomUUID();
  await reimb(payable.expense_id,50,'budget','advance',budgetPayment);
  await reimb(payable.expense_id,50,'budget','advance',budgetPayment);
  assert.equal((await funds()).available,paidGeneral-20);
  assert.equal((await budget()).remaining,583);
  assert.equal((await budget()).product_costs,700);
  const additional = randomUUID();
  await allocate(additional,100);
  await allocate(additional,100);
  assert.deepEqual([(await budget()).additional,(await budget()).remaining,(await budget()).allocations.length],[100,683,1]);
  const closing = (await share()).rows[0];
  assert.deepEqual([closing.distributable_profit,closing.contributor_share,closing.retained_profit],[200,100,100]);
  const review = { [shop]:{expected:9,action:'keep'},[personal]:{expected:5,action:'keep'},confirm_profit_sharing:true,
    reviewed_profit_shares:{ [personal]:{ expense:closing.expense_id,percentage:closing.percentage,mixed:closing.mixed_funding,
      profit:closing.distributable_profit,paid:closing.reimbursed,payable:closing.total_payable } } };
  const held = (await funds()).available;
  await rows('select public.complete_date_bazaar($1,$2)',[event,JSON.stringify(review)]);
  const snapshot = await budget();
  assert.deepEqual([snapshot.closed,snapshot.remaining,snapshot.returned,snapshot.contributor_shares],[true,683,683,100]);
  assert.equal(snapshot.retained_earnings,snapshot.finance_at_completion.profit-100);
  assert.equal((await funds()).available,held+683);
  await assert.rejects(reimb(payable.expense_id,50,'budget'),/upcoming or active/);
  await reimb(payable.expense_id,100,'sales','share');
  assert.equal((await funds()).available,held+583);
  assert.deepEqual(await budget(),snapshot);
  assert.equal((await share()).rows[0].profit_share_remaining,0);

  await create(next,'2027-02-27');
  assert.equal((await budget(next)).remaining,1600);
  await rows("select public.transition_bazaar($1,'active')",[next]);
  const outstanding = await summary(event);
  const nextBeforePayment = await summary(next);
  const balanceBeforePayment = await funds();
  assert.deepEqual(await receivableProfit(),activeProfit);
  await rows("select public.record_bazaar_payment($1,$2,20,'Cash','',null)",[oldDebt,randomUUID()]);
  assert.deepEqual([(await summary(event)).unpaid,(await receivableProfit()).adjusted],[40,activeProfit.adjusted+20]);
  assert.equal((await funds()).cash,balanceBeforePayment.cash+20);
  await rows("select public.record_bazaar_payment($1,$2,40,'GCash','Profit test',null)",[oldDebt,randomUUID()]);
  assert.deepEqual(await summary(next),nextBeforePayment);
  assert.equal((await funds()).gcash,balanceBeforePayment.gcash+40);
  const settled = await summary(event);
  assert.deepEqual([settled.sales,settled.profit,settled.orders,settled.unpaid],[outstanding.sales,outstanding.profit,outstanding.orders,0]);
  assert.equal((await receivableProfit()).adjusted,snapshot.retained_earnings);
  assert.equal((await budget(next)).collected,0,'Past bazaar payments are not sales for the active bazaar');
  assert.deepEqual(await budget(event,true),snapshot,'Completion snapshot preserves receivables as they stood on close');
  assert.deepEqual([(await budget()).collected,(await budget()).outstanding,(await budget()).remaining],[360,0,683]);
  await rows("select public.record_bazaar_payment($1,$2,10,'GCash','Fixture refund',null,true)",[oldDebt,randomUUID()]);
  assert.equal((await receivableProfit()).adjusted,snapshot.retained_earnings-10);
  assert.equal((await funds()).gcash,balanceBeforePayment.gcash+30);
  assert.deepEqual(await summary(next),nextBeforePayment);
  await as(staff);
  await assert.rejects(budget(),/Access denied/);
  await assert.rejects(allocate(randomUUID(),100),/Access denied/);
  await as('','anon');
  await assert.rejects(budget(),/permission denied/);
  await db.exec('reset role');
  console.log('Passed: fixed budget, retained profit, late Cash and GCash collections, event isolation, closing snapshots, Abono, profit sharing, and access controls.');
}
