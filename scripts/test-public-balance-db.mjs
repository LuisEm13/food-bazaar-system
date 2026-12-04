import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function testPublicCustomerBalances(db, admin) {
  const query = async (sql, values = []) => (await db.query(sql,values)).rows;
  const first = async (...args) => (await query(...args))[0];
  const search = async (name) => (await first('select public.search_customer_balances($1) as data',[name])).data;
  const balance = async (selection) => (await first('select public.get_customer_balance($1) as data',[selection])).data;
  const testNetwork = (ip) => query("select set_config('request.headers',$1,false)",[JSON.stringify({ 'cf-connecting-ip':ip })]);
  const toggle = (enabled) => query('update public.system_settings set public_balance_checker_enabled=$1 where id returning id',[enabled]);
  const claims = (id) => query("select set_config('request.jwt.claim.sub',$1,false)",[id]);

  assert.deepEqual(await toggle(true), [], 'staff must not enable public access');
  await db.exec('reset role');
  const old = randomUUID();
  const recent = randomUUID();
  await query(`insert into public.bazaar_events(id,name,event_date,status)
    values ($1,'Historical fixture','2020-01-01','upcoming'),($2,'Newer fixture','2020-02-01','completed')`,[old,recent]);
  const createCustomer = async (name, archived, date) => (await first(`insert into public.customers(name,contact,notes,archived,created_at)
    values ($1,'private phone','private customer note',$2,$3) returning id`,[name,archived,date])).id;
  const archived = (await first("select id from public.customers where name='Casey Fixture'")).id;
  const duplicate = (await first("select id from public.customers where name='casey fixture'")).id;
  await assert.rejects(createCustomer('  CASEY\u00a0 Fixture  ',false,'2020-03-01'),{ code:'BZ002' });
  await query("update public.customers set name='Casey Fixture' where id=$1",[archived]);
  await createCustomer('Dana Casey Fixture',false,'2020-02-01');
  await createCustomer('Empty Fixture',false,'2020-02-01');
  const unpaidCustomer = await createCustomer('Unpaid Fixture',false,'2020-02-01');
  await assert.rejects(query("update public.customers set name=' casey  fixture ' where id=$1",[unpaidCustomer]),{ code:'BZ002' });
  const renamed = await createCustomer('Name before edit',false,'2020-02-01');
  await query("update public.customers set name='Name after edit' where id=$1",[renamed]);
  await createCustomer('Name before edit',false,'2020-02-01');
  await query("insert into public.customers(name) select 'Search Limit Fixture '||g from generate_series(1,11) as g");
  const products = await query(`insert into public.products(product_name,price,stock,event_id)
    values ('Historical fries',50,0,$1),('Historical drink',50,0,$1) returning id::text`,[old]);
  const addOrder = async (customer,event,total,voided = false) => (await first(`insert into public.sales
    (customer_id,event_id,customer_name,recorded_by,request_id,total,created_at,notes,voided_at)
    select id,$2,name,$3,$4,$5,'2020-02-01','private order note',case when $6 then now() end
    from public.customers where id=$1 returning id`,[customer,event,admin,randomUUID(),total,voided])).id;
  const partial = await addOrder(archived,old,100);
  const unpaid = await addOrder(archived,recent,30);
  const paid = await addOrder(duplicate,recent,45);
  await addOrder(unpaidCustomer,old,25);
  await addOrder(archived,recent,999,true);
  await query(`insert into public.sale_items(sale_id,product_id,product_name,quantity,unit_price,unit_cost)
    values ($1,$2,'Historical fries',1,50,10),($1,$3,'Historical drink',1,50,11)`,[partial,...products.map(({ id }) => id)]);
  await query("update public.bazaar_events set status='completed' where id=$1",[old]);

  await claims(admin);
  await db.exec('set role authenticated');
  const pay = (id,amount,method = 'Cash',refund = false,request = randomUUID()) => query(
    "select public.record_bazaar_payment($1,$2,$3,$4,'private reference',null,$5)",[id,request,amount,method,refund]);
  const firstPayment = randomUUID();
  await pay(partial,40,'Cash',false,firstPayment);
  await pay(partial,40,'Cash',false,firstPayment);
  await pay(partial,15,'GCash');
  await pay(partial,5,'Cash',true);
  await pay(paid,45);
  await db.exec('reset role');

  await claims('');
  await db.exec('set role anon');
  assert.match((await search('cas')).error,/unavailable/);
  await assert.rejects(toggle(true),/permission denied/);
  for (const table of ['customers','sales','sale_items','payments','system_settings','capital_contributions','expenses',
    'bazaar_private.balance_selections','bazaar_private.balance_request_windows']) {
    await assert.rejects(query('select * from ' + (table.includes('.') ? table : 'public.' + table)),/permission denied/);
  }
  await assert.rejects(query("update public.sales set notes='unauthorized'"),/permission denied/);
  await assert.rejects(query("delete from public.payments"),/permission denied/);
  await assert.rejects(query("select public.record_bazaar_payment($1,$2,1,'Cash','',null)",[partial,randomUUID()]),/permission denied|Access denied/);
  await db.exec('reset role');

  await claims(admin);
  await db.exec('set role authenticated');
  assert.equal((await toggle(true)).length,1);
  await db.exec('reset role');
  await claims('');
  await db.exec('set role anon');
  assert.match((await search('   ')).error,/Enter a name/);
  assert.deepEqual((await search('C')).matches.filter(({ name }) => /^casey fixture$/i.test(name)).map(({ name_number }) => name_number),[1,2]);
  assert.deepEqual((await search('asey')).matches,[]);
  assert.deepEqual((await search('Casy')).matches,[]);
  assert.deepEqual((await search('No Match Fixture')).matches,[]);
  assert.deepEqual((await search('%%%')).matches,[]);
  assert.equal((await search('Search Limit Fixture')).matches.length,10);
  assert.match((await balance(archived)).error,/expired or is unavailable/);
  const { matches } = await search(' CaSeY fIx ');
  assert.deepEqual(matches.map(({ name_number }) => name_number),[1,2]);
  assert.deepEqual(Object.keys(matches[0]).sort(),['name','name_number','selection']);
  assert.notEqual(matches[0].selection,matches[1].selection);
  const statement = await balance(matches[0].selection);
  assert.deepEqual([statement.total,statement.paid,statement.balance,statement.status],[130,50,80,'partial']);
  assert.deepEqual(statement.events.map((event) => [event.event_date,event.status,event.balance]),[
    ['2020-02-01','unpaid',30],
    ['2020-01-01','partial',50],
  ]);
  const items = statement.events[1].items.toSorted((a,b) => a.product_name.localeCompare(b.product_name));
  assert.deepEqual(items,['Historical drink','Historical fries'].map((product_name) => ({
    product_name,quantity:1,unit_price:50,subtotal:50,
  })));
  assert.deepEqual(statement.payments.map(({ amount }) => amount).sort((a,b) => a-b),[-5,15,40]);
  assert.ok(statement.payments.every((payment) => payment.event_date === '2020-01-01'));
  assert.deepEqual(Object.keys(statement.payments[0]).sort(),['amount','event_date','method','paid_at']);
  assert.doesNotMatch(JSON.stringify(statement),/private|cost|recorded_by|customer_id|order_no/);
  const fullyPaid = await balance(matches[1].selection);
  assert.deepEqual([fullyPaid.total,fullyPaid.paid,fullyPaid.balance,fullyPaid.status],[45,45,0,'paid']);
  const emptyResult = await balance((await search('empty fix')).matches[0].selection);
  assert.deepEqual(emptyResult,{ name:'Empty Fixture',total:0,paid:0,balance:0,status:'paid',events:[],previous_balances:[],payments:[] });
  const unpaidResult = await balance((await search('unpaid fix')).matches[0].selection);
  assert.deepEqual([unpaidResult.total,unpaidResult.paid,unpaidResult.balance,unpaidResult.status],[25,0,25,'unpaid']);

  await db.exec('reset role');
  await claims(admin);
  await db.exec('set role authenticated');
  await pay(unpaid,30);
  await pay(partial,50);
  await db.exec('reset role');
  await claims('');
  await db.exec('set role anon');
  const refreshed = await balance(matches[0].selection);
  assert.equal(refreshed.status,'paid');
  assert.equal(refreshed.balance,0);
  await testNetwork('192.0.2.20');
  for (let index = 0; index < 12; index++) assert.equal((await balance(matches[0].selection)).status,'paid');
  assert.match((await balance(matches[0].selection)).error,/Too many requests/);
  await testNetwork('192.0.2.21');
  for (let index = 0; index < 30; index++) assert.deepEqual((await search('No Match Fixture')).matches,[]);
  assert.match((await search('No Match Fixture')).error,/Too many requests/);

  await db.exec('reset role');
  await query("update bazaar_private.balance_selections set expires_at=now()-interval '1 minute' where token=$1",[matches[0].selection]);
  await db.exec('set role anon');
  assert.match((await balance(matches[0].selection)).error,/expired/);
  await db.exec('reset role');
  await claims(admin);
  await db.exec('set role authenticated');
  await toggle(false);
  await db.exec('reset role');
  await claims('');
  await db.exec('set role anon');
  assert.match((await balance(matches[1].selection)).error,/unavailable/);
  console.log('Passed: public balance permissions, duplicate names, payment allocation and refunds, completed events, archived customers, refresh, expiry, and rate limits.');
}
