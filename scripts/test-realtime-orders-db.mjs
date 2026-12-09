import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { testDbBootstrap } from './test-db-bootstrap.mjs';

const packagePath = process.env.KKC_PG_MODULE;
const { Client } = (await import(packagePath ? pathToFileURL(packagePath).href : 'pg')).default;
// This test expects a disposable, empty local PostgreSQL instance.
const port = Number(process.env.KKC_TEST_PG_PORT);
assert.ok(port > 1024 && port < 65536,'Set KKC_TEST_PG_PORT for a disposable local cluster.');
const options = { host:'127.0.0.1',port,user:'postgres',database:'postgres' };
const [owner,first,second] = Array.from({ length:3 },() => new Client(options));
const admin = randomUUID();
const staff = randomUUID();
const pending = randomUUID();
const event = randomUUID();
const migrations = new URL('../database/migrations/',import.meta.url);

async function as(client, id, role = 'authenticated') {
  await client.query('reset role');
  await client.query("select set_config('request.jwt.claim.sub',$1,false)",[id]);
  await client.query('set role ' + role);
}

try {
  await Promise.all([owner,first,second].map((client) => client.connect()));
  await owner.query(testDbBootstrap);
  await owner.query("insert into auth.users(id,email,email_confirmed_at,confirmation_sent_at) values($1,'admin@example.test',now(),now())",[admin]);
  const files = (await readdir(migrations)).filter((file) => file.endsWith('.sql')).sort();
  files.splice(files.indexOf('20261130_bazaar_system.sql'),1);
  for (const file of ['20261130_bazaar_system.sql',...files]) await owner.query(await readFile(new URL(file,migrations),'utf8'));
  await owner.query("insert into auth.users(id,email,email_confirmed_at) values($1,'staff@example.test',now()),($2,'pending@example.test',now())",[staff,pending]);
  await owner.query("update public.profiles set active=true,approval_status='approved' where id=$1",[staff]);
  await owner.query("insert into public.bazaar_events(id,name,event_date,status,inventory_isolated) values($1,'Realtime test bazaar','2026-12-03','upcoming',true)",[event]);
  await as(first,admin);
  const { id } = (await first.query('select public.save_bazaar_catalog_product($1,null,$2,$3) as id',[
    JSON.stringify({ product_name:'Squid Ball',price:10,event_id:event,configuration:{bundle_prices:[{quantity:2,price:16}]} }),
    randomUUID(),
    JSON.stringify({ event,packs:1,units_per_pack:2,units_per_serving:1,purchase_cost:8,unit:'pieces',method:'Cash',selling_price:10 }),
  ])).rows[0];
  await first.query("select public.transition_bazaar($1,'active')",[event]);
  await as(second,admin);
  const budgetEvent = randomUUID();
  await Promise.all([first,second].map((client) => client.query(
    "select public.create_date_bazaar($1,'2027-02-20','[]')",[budgetEvent],
  )));
  assert.deepEqual((await owner.query("select amount::int from public.bazaar_budget_entries where event_id=$1 and kind='starting'",[budgetEvent])).rows,[{ amount:1600 }]);
  await as(second,staff);
  await owner.query('truncate realtime.messages');
  const order = (client,request) => client.query(
    "select public.create_bazaar_order($1,$2,$3,null,null,null,'','Cash',0,0,null) as id",
    [request,JSON.stringify([{ id,quantity:2,unit_price:10,bundle_prices:[{quantity:2,price:16}],subtotal:16 }]),event],
  );

  const winner = randomUUID();
  await first.query('begin');
  const sale = (await order(first,winner)).rows[0].id;
  const losingOrder = order(second,randomUUID()).then(
    () => assert.fail('Two orders purchased the last unit'),
    (error) => assert.match(error.message,/Insufficient stock/),
  );
  const backend = (await owner.query('select pg_backend_pid() as pid')).rows[0].pid;
  const deadline = Date.now()+5000;
  let blocked = false;
  while (!blocked && Date.now() < deadline) {
    blocked = (await owner.query(
      "select exists(select 1 from pg_stat_activity where pid<>$1 and wait_event_type='Lock' and query like '%select public.create_bazaar_order%') as blocked",
      [backend],
    )).rows[0].blocked;
    if (!blocked) await delay(25);
  }
  assert.ok(blocked,'Second order should be waiting on the first transaction');
  assert.equal((await owner.query('select count(*)::int as total from realtime.messages')).rows[0].total,0);
  await first.query('commit');
  await losingOrder;
  assert.equal((await order(first,winner)).rows[0].id,sale);
  assert.deepEqual((await owner.query('select stock from public.products where id::text=$1',[id])).rows,[{ stock:0 }]);
  assert.deepEqual((await owner.query('select quantity,subtotal,allocated_cost from public.sale_items where sale_id=$1',[sale])).rows,
    [{quantity:2,subtotal:'16.00',allocated_cost:'8.00'}]);
  const signals = () => owner.query("select event from realtime.messages where private and payload='{}'::jsonb order by event");
  assert.deepEqual((await signals()).rows.map(({ event }) => event),['catalog','inventory','orders']);

  await first.query("select public.edit_bazaar_order($1,null,'Updated test note')",[sale]);
  await first.query("select public.void_bazaar_order($1,'Test stock restoration')",[sale]);
  assert.equal((await owner.query('select stock from public.products where id::text=$1',[id])).rows[0].stock,2);
  assert.deepEqual((await signals()).rows.map(({ event }) => event),['catalog','catalog','inventory','inventory','orders','orders','orders']);

  const visible = async (client,topic) => {
    await client.query("select set_config('realtime.topic',$1,false)",[topic]);
    return (await client.query('select count(*)::int as count from realtime.messages')).rows[0].count;
  };
  assert.ok(await visible(first,'kkc-bazaar-admin'));
  assert.ok(await visible(second,'kkc-bazaar'));
  assert.equal(await visible(second,'kkc-bazaar-admin'),0);
  const addCustomer = (client,name) => client.query('insert into public.customers(name) values($1) returning id',[name]);
  await first.query('begin');
  const concurrentCustomer = (await addCustomer(first,'Concurrent Customer')).rows[0].id;
  const duplicate = assert.rejects(addCustomer(second,'  concurrent  CUSTOMER  '),{ code:'BZ002' });
  await first.query('commit');
  await duplicate;
  assert.equal((await owner.query("select count(*)::int as count from public.customers where lower(name)='concurrent customer'")).rows[0].count,1);
  await assert.rejects(second.query('update public.customers set archived=true where id=$1',[concurrentCustomer]),{code:'42501'});
  await assert.rejects(second.query('select public.delete_bazaar_customer($1)',[concurrentCustomer]),/Access denied/);
  await first.query('update public.customers set archived=true where id=$1',[concurrentCustomer]);
  assert.equal((await second.query('select id from public.customers where id=$1 and archived',[concurrentCustomer])).rowCount,1);
  assert.equal((await second.query('update public.customers set archived=false where id=$1',[concurrentCustomer])).rowCount,0);
  await first.query('update public.customers set archived=false where id=$1',[concurrentCustomer]);
  await as(second,pending);
  assert.equal(await visible(second,'kkc-bazaar'),0);
  await as(second,'','anon');
  assert.equal(await visible(second,'kkc-bazaar'),0);
  await owner.query('truncate realtime.messages');
  await first.query('begin');
  await first.query('select public.delete_test_bazaar($1)',[event]);
  await first.query('commit');
  assert.ok((await signals()).rows.some(({ event }) => event === 'catalog'));
  assert.ok((await signals()).rows.some(({ event }) => event === 'events'));
  await as(second,admin);
  const paymentCustomer=(await owner.query("insert into public.customers(name) values ('GCash concurrency fixture') returning id")).rows[0].id;
  const unpaid=(await owner.query(`insert into public.sales(customer_id,customer_name,event_id,recorded_by,request_id,total)
    values($1,'GCash concurrency fixture',$2,$3,$4,70) returning id`,[paymentCustomer,budgetEvent,admin,randomUUID()])).rows[0].id;
  const proof=(await owner.query(`insert into bazaar_private.payment_submissions(customer_id,idempotency_key,amount,outstanding_at_submission,original_plan,eligible_balances,proof_path,proof_hash)
    select $1,$2,70,70,plan->'allocations',plan->'eligible','concurrency-fixture.png',repeat('b',64)
    from (select bazaar_private.gcash_plan($1,70,null) plan) fixture returning id`,[paymentCustomer,randomUUID()])).rows[0].id;
  await owner.query('insert into bazaar_private.payment_notifications(submission_id) values($1)',[proof]);
  const received=(await owner.query('select clock_timestamp()::text as received')).rows[0].received;
  const allocation=(await first.query("select public.get_gcash_submission($1,70,$2)->'plan'->'allocations' as plan",[proof,received])).rows[0].plan;
  const confirm=(client) => client.query("select public.review_gcash_payment($1,'approve',true,70,$2,'Concurrency test ref',null,$3)",[proof,received,JSON.stringify(allocation)]);
  await Promise.all([confirm(first),confirm(second)]);
  assert.deepEqual((await owner.query('select count(*)::int as count, sum(amount)::int as amount from public.payments where sale_id=$1',[unpaid])).rows,[{count:1,amount:70}]);
  assert.equal((await owner.query('select balance::int as balance from public.sales where id=$1',[unpaid])).rows[0].balance,0);
  const consolidatedSale = (await owner.query(`insert into public.sales(customer_id,customer_name,event_id,recorded_by,request_id,total)
    values($1,'GCash concurrency fixture',$2,$3,$4,100) returning id`,[paymentCustomer,budgetEvent,admin,randomUUID()])).rows[0].id;
  const debtPlan = JSON.stringify([{kind:'order',id:consolidatedSale,date:'2027-02-20',balance:100,amount:100}]);
  const record = (client,request) => client.query("select public.record_customer_debt_payment($1,$2,$3,100,'Cash',null,null,$4) as receipt",
    [request,paymentCustomer,budgetEvent,debtPlan]);
  await first.query('begin');
  const request = randomUUID();
  await record(first,request);
  const loser = assert.rejects(record(second,randomUUID()),/balances changed/);
  const paymentDeadline = Date.now()+5000;
  let paymentBlocked = false;
  while (!paymentBlocked && Date.now() < paymentDeadline) {
    paymentBlocked = (await owner.query("select exists(select 1 from pg_stat_activity where pid<>$1 and wait_event_type='Lock' and query like '%select public.record_customer_debt_payment%') as blocked",[backend])).rows[0].blocked;
    if (!paymentBlocked) await delay(25);
  }
  assert.ok(paymentBlocked,'Second debt payment should wait for the shared ledger');
  await first.query('commit');
  await loser;
  assert.equal((await record(first,request)).rows[0].receipt.id,request);
  assert.deepEqual((await owner.query('select count(*)::int as count,sum(amount)::int as amount from public.payments where sale_id=$1',
    [consolidatedSale])).rows,[{count:1,amount:100}]);
  console.log('Passed: concurrent PostgreSQL sessions, orders and GCash approval, consolidated debt payment posted once, retries, stock restoration, customer uniqueness, and Realtime authorization.');
} finally {
  await Promise.allSettled([first,second,owner].map((client) => client.end()));
}
