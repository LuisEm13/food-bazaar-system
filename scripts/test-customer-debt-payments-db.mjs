import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function testCustomerDebtPayments(db,admin) {
  const rows = async (sql,args = []) => (await db.query(sql,args)).rows;
  const first = async (...args) => (await rows(...args))[0];
  const value = async (...args) => (await first(...args))?.value;
  const oldEvent = randomUUID(), newEvent = randomUUID(), customer = randomUUID(), historical = randomUUID();
  const staff = randomUUID();
  const historicalDate = '2020-07-01', oldDate = '2020-07-11', newDate = '2020-07-18';
  async function as(user,role='authenticated') {
    await db.exec('reset role');
    await rows("select set_config('request.jwt.claim.sub',$1,false)",[user]);
    await db.exec('set role '+role);
  }
  async function setupEvent(event,date) {
    await rows("select public.create_date_bazaar($1,$2,'[]')",[event,date]);
    const product = await value('select public.save_bazaar_catalog_product($1,null,$2,$3) as value',[
      JSON.stringify({product_name:'Test debt product',event_id:event,price:50}),randomUUID(),
      JSON.stringify({event,unit:'pieces',packs:1,units_per_pack:20,units_per_serving:1,purchase_cost:100,selling_price:50,method:'Cash'}),
    ]);
    await rows("select public.transition_bazaar($1,'active')",[event]);
    return product;
  }
  const charge = (event,product,quantity) => value("select public.create_bazaar_order($1,$2,$3,$4,null,null,'','Cash',0,0,'') as value",
    [randomUUID(),JSON.stringify([{id:product,quantity,unit_price:50}]),event,customer]);
  const allocation = (kind,id,date,balance,amount) => ({kind,id,date,balance,amount});
  const apply = ({request=randomUUID(),event=null,total,method='Cash',reference='',plan}) => value(
    'select public.record_customer_debt_payment($1,$2,$3,$4,$5,$6,null,$7) as value',
    [request,customer,event,total,method,reference,JSON.stringify(plan)],
  );
  const funds = () => value('select public.bazaar_available_funds() as value');
  const summary = (event) => value('select public.bazaar_financial_summary($1) as value',[event]);
  const performance = async (event,id) => (await value('select public.bazaar_product_performance($1) as value',[event])).rows.find((entry) => entry.id===id);
  const outstanding = async (id) => Number(await value('select balance as value from public.sales where id=$1',[id]));
  const reverse = (id) => value("select public.reverse_customer_debt_payment($1,'Returned payment in fixture') as value",[id]);
  await db.exec('reset role');
  await rows("insert into auth.users(id,email,email_confirmed_at) values($1,'debt-fixture-staff@example.test',now())",[staff]);
  await rows("update public.profiles set active=true,approval_status='approved',role='staff' where id=$1",[staff]);
  await rows("insert into public.customers(id,name) values ($1,'Consolidated payment fixture')",[customer]);
  await as(admin);
  const oldProduct = await setupEvent(oldEvent,oldDate);
  const firstOrder = await charge(oldEvent,oldProduct,2);
  const secondOrder = await charge(oldEvent,oldProduct,3);
  await rows('select public.complete_date_bazaar($1,$2)',[oldEvent,JSON.stringify({[oldProduct]:{action:'keep',expected:15}})]);
  const newProduct = await setupEvent(newEvent,newDate);
  const currentOrder = await charge(newEvent,newProduct,2);
  await rows("select public.save_previous_bazaar_balance($1,$2,null,null,$3,null,0,50,'','',null)",[historical,customer,historicalDate]);
  await rows('update public.customers set archived=true where id=$1',[customer]);
  const before = await Promise.all([summary(oldEvent),summary(newEvent),funds(),performance(oldEvent,oldProduct),performance(newEvent,newProduct)]);
  const firstPlan = [allocation('order',firstOrder,oldDate,100,100),allocation('order',secondOrder,oldDate,150,100)];
  const firstPayment = {request:randomUUID(),event:oldEvent,total:200,plan:firstPlan};
  await assert.rejects(apply({...firstPayment,total:0}),/valid payment/);
  await assert.rejects(apply({...firstPayment,total:251}),/balances changed/);
  await assert.rejects(apply({...firstPayment,plan:[...firstPlan].reverse()}),/balances changed/);
  const receipt = await apply(firstPayment);
  assert.equal((await apply(firstPayment)).id,receipt.id);
  assert.equal(receipt.customer_name,'Consolidated payment fixture');
  assert.equal(receipt.remaining,50);
  assert.deepEqual(await Promise.all([firstOrder,secondOrder,currentOrder].map(outstanding)),[0,50,100]);
  assert.equal(Number((await funds()).cash)-Number(before[2].cash),200);
  assert.equal(await value('select count(*) as value from public.payments where customer_payment_id=$1',[receipt.id]),2);
  assert.equal((await summary(oldEvent)).profit,before[0].profit);
  assert.equal((await summary(oldEvent)).profit-(await summary(oldEvent)).unpaid,before[0].profit-before[0].unpaid+200);

  const secondPlan = [allocation('previous',historical,historicalDate,50,50),
    allocation('order',secondOrder,oldDate,50,50),allocation('order',currentOrder,newDate,100,100)];
  await as(staff);
  await assert.rejects(apply({total:200,method:'GCash',plan:secondPlan}),/balances changed/);
  await as(admin);
  const secondReceipt = await apply({total:200,method:'GCash',reference:'CONSOLIDATED-REF-1',plan:secondPlan});
  assert.equal(secondReceipt.remaining,0);
  const history = await first('select amount,customer_payment_id from public.bazaar_previous_collections where balance_id=$1',[historical]);
  assert.deepEqual([Number(history.amount),history.customer_payment_id],[50,secondReceipt.id]);
  assert.equal(Number((await funds()).gcash)-Number(before[2].gcash),200);
  assert.equal((await summary(oldEvent)).collected-before[0].collected,250);
  assert.equal((await summary(newEvent)).collected-before[1].collected,100);
  assert.equal((await summary(newEvent)).sales,before[1].sales);
  assert.equal((await summary(newEvent)).profit,before[1].profit);
  assert.deepEqual(await Promise.all([firstOrder,secondOrder,currentOrder].map(outstanding)),[0,0,0]);
  assert.equal(await value("select status as value from public.bazaar_events where id=$1",[oldEvent]),'completed');
  await as(staff);
  await assert.rejects(reverse(secondReceipt.id),/Access denied/);
  await as(admin);
  await rows('update public.system_settings set public_balance_checker_enabled=true');
  await as('','anon');
  await assert.rejects(rows('select id from public.bazaar_customer_payment_receipts'),/permission denied/);
  const selection = (await value("select public.search_customer_balances('Consolidated payment fixture') as value")).matches[0].selection;
  const statement = () => value('select public.get_customer_balance($1) as value',[selection]);
  assert.equal((await statement()).balance,0);
  await as(admin);
  const reversal = await reverse(secondReceipt.id);
  assert.ok(reversal.reversed_at);
  assert.equal((await reverse(secondReceipt.id)).reversed_at,reversal.reversed_at);
  assert.deepEqual(await Promise.all([firstOrder,secondOrder,currentOrder].map(outstanding)),[0,50,100]);
  assert.equal(Number((await funds()).gcash)-Number(before[2].gcash),0);
  assert.equal(await value('select balance as value from public.bazaar_previous_receivables where id=$1',[historical]),'50.00');
  assert.deepEqual(await Promise.all([performance(oldEvent,oldProduct),performance(newEvent,newProduct)]),before.slice(3));
  await assert.rejects(apply({total:200,method:'GCash',reference:'consolidated ref1',plan:secondPlan}),/already been recorded/);
  await as('','anon');
  assert.equal((await statement()).balance,200);
  await as(staff);
  const attempt = {event:newEvent,total:100,plan:[allocation('order',currentOrder,newDate,100,100)]};
  const results = await Promise.allSettled([apply(attempt),apply(attempt)]);
  assert.equal(results.filter((result) => result.status==='fulfilled').length,1);
  assert.match(results.find((result) => result.status==='rejected').reason.message,/balances changed/);
  assert.equal(await outstanding(currentOrder),0);
  await as(admin);
  const lastReceipt = results.find((result) => result.status==='fulfilled').value;
  await rows("select public.record_bazaar_payment($1,$2,1,'Cash','Fixture refund',null,true)",[currentOrder,randomUUID()]);
  await assert.rejects(reverse(lastReceipt.id),/reassigned, refunded, or voided/);
  assert.equal(await outstanding(currentOrder),1);
  await db.exec('reset role');
  console.log('Passed: scoped and all-bazaar debt collection, FIFO, archived customers, linked receipts, safe reversal, GCash references, funds, profit, stock, public balances, and permissions.');
}
