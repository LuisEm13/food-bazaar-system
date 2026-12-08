import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function testPreviousBazaarBalances(db, admin, staff) {
  const query = async (sql, values = []) => (await db.query(sql,values)).rows;
  const one = async (...args) => (await query(...args))[0];
  const run = async (sql, values = []) => (await one(sql,values)).value;
  async function caller(user, role = 'authenticated') {
    await db.exec('reset role');
    await query("select set_config('request.jwt.claim.sub',$1,false)",[user]);
    await db.exec('set role ' + role);
  }
  const save = ({
    id = randomUUID(), customer = null, name = null, event = null, date = '2020-10-02', original = null,
    paid = 0, remaining = 75, notes = '', items = '', reason = null,
  } = {}) => run('select public.save_previous_bazaar_balance($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) as value',
    [id,customer,name,event,date,original,paid,remaining,notes,items,reason]);
  const settle = ({
    request = randomUUID(), id, amount, method = 'Cash', date = null, oldest = false, plan = [{ id,amount }],
  }) => run("select public.record_previous_bazaar_payment($1,$2,$3,$4,'Private transfer ref',$5,$6,$7) as value",
    [request,id,amount,method,date,oldest,JSON.stringify(plan)]);
  const voidBalance = (id,reason) => query('select public.void_previous_bazaar_balance($1,$2)',[id,reason]);
  const read = (id) => one('select * from public.bazaar_previous_receivables where id=$1',[id]);
  const funds = (date = null) => run('select public.bazaar_available_funds(null,$1) as value',[date]);
  const operating = () => run('select public.bazaar_financial_summary() as value');
  const integrity = () => one('select (select count(*) from public.bazaar_events) as events, ' +
    '(select count(*) from public.inventory_movements) as movements, (select sum(stock) from public.products) as stock, ' +
    '(select sum(amount) from public.expenses) as expenses, (select sum(total) from public.sales) as sales, ' +
    '(select count(*) from public.payments) as payments, (select sum(net_profit) from public.previous_bazaar_summaries) as previous_profit');

  await db.exec('reset role');
  await query('update auth.users set email_confirmed_at=now() where id=$1',[staff]);
  await query("update public.bazaar_events set status='completed',closed_at=now() where status='active'");
  const completed = await run("insert into public.bazaar_events(name,event_date,status) values ('Receivable fixture','2020-10-01','completed') returning id as value");
  const customer = await run("insert into public.customers(name) values ('Previous receivable fixture') returning id as value");
  await query("insert into public.sales(event_id,customer_id,customer_name,recorded_by,request_id,total,created_at) values($1,$2,'Previous receivable fixture',$3,$4,25,'2020-09-30T15:00:00+08')",[completed,customer,admin,randomUUID()]);
  const baseline = await integrity();
  const cutoff = await run('select effective_date::text as value from public.bazaar_opening_funds where event_id is null');
  const after = await run('select (effective_date+1)::text as value from public.bazaar_opening_funds where event_id is null');
  await caller(admin);
  assert.equal(await run("select count(*)::int as value from public.bazaar_events where status='active'"),0);
  const starting = await funds();
  const initialOperating = await operating();
  await assert.rejects(save({ customer,event:completed,date:'2020-10-01',remaining:25 }),/already has an unpaid order/);
  await assert.rejects(save({ customer,date:'2020-09-30',remaining:25 }),/already has an unpaid order/);
  const detailed = { id:randomUUID(), customer, date:'2020-09-01', original:220, paid:20, remaining:200,
    notes:'Private admin note',items:'Pancit tray' };
  assert.equal(await save(detailed),detailed.id);
  assert.equal(await save(detailed),detailed.id);
  await assert.rejects(save({ ...detailed,id:randomUUID() }),/already exists/);
  await assert.rejects(save({ customer,date:detailed.date,remaining:201 }),/already exists/);
  const later = await save({ customer,date:'2020-10-02' });
  const linked = await save({ name:'New previous balance customer',event:completed,date:'2020-10-01',remaining:50 });
  assert.deepEqual([(await read(linked)).event_id,(await read(linked)).original_amount],[completed,null]);
  assert.equal(await run("select count(*)::int as value from public.customers where name='New previous balance customer'"),1);
  const importedOnlyCustomer = await run("select id as value from public.customers where name='New previous balance customer'");
  await assert.rejects(query('select public.delete_bazaar_customer($1)',[importedOnlyCustomer]),/has linked records/);
  assert.deepEqual(await funds(),starting);
  assert.deepEqual(await operating(),initialOperating);
  assert.deepEqual(await integrity(),baseline);

  await caller(staff);
  assert.equal(Number((await read(detailed.id)).balance),200);
  await assert.rejects(save({ customer }),/Access denied/);
  await assert.rejects(settle({ id:detailed.id,amount:5 }),/Access denied/);
  await assert.rejects(voidBalance(later,'Unauthorized'),/Access denied/);
  await assert.rejects(query('update public.previous_bazaar_balances set opening_balance=1'),/permission denied/);
  await db.exec('reset role');
  await query("update public.profiles set active=false,approval_status='pending' where id=$1",[staff]);
  await caller(staff);
  assert.deepEqual(await query('select * from public.bazaar_previous_receivables'),[]);
  assert.deepEqual(await query('select * from public.bazaar_previous_collections'),[]);
  await assert.rejects(settle({ id:detailed.id,amount:1 }),/Access denied/);
  await caller('', 'anon');
  await assert.rejects(query('select * from public.bazaar_previous_receivables'),/permission denied/);
  await assert.rejects(query('select * from public.previous_bazaar_receipts'),/permission denied/);

  await caller(admin);
  await settle({ id:detailed.id,amount:40,date:cutoff + 'T23:59:59.999+08:00' });
  assert.equal((await funds()).cash,starting.cash);
  assert.equal(Number((await read(detailed.id)).balance),160);
  assert.equal((await read(detailed.id)).status,'partial');
  const firstCash = { request:randomUUID(), id:detailed.id, amount:60,date:after + 'T00:00:00+08:00' };
  await settle(firstCash);
  await settle(firstCash);
  await assert.rejects(settle({ ...firstCash,amount:61,plan:[{ id:detailed.id,amount:61 }] }),/already used/);
  await assert.rejects(settle({ id:detailed.id,amount:101 }),/exceeds the outstanding/);
  await assert.rejects(settle({ id:later,amount:120,oldest:true,plan:[{ id:detailed.id,amount:90 },{ id:later,amount:30 }] }),/balances changed/);
  const gcash = { request:randomUUID(), id:later, amount:120,method:'GCash',oldest:true,
    plan:[{ id:detailed.id,amount:100 },{ id:later,amount:20 }] };
  await settle(gcash);
  await settle(gcash);
  assert.equal(Number((await read(detailed.id)).balance),0);
  assert.equal((await read(detailed.id)).status,'paid');
  assert.equal(Number((await read(later)).balance),55);
  assert.equal(await run('select count(*)::int as value from public.previous_bazaar_receipts where collection_event_id is not null'),0);
  assert.deepEqual((await funds()).movements['historical collections'],{ cash:60,gcash:120,total:180 });
  assert.ok(!(await funds(cutoff)).movements['historical collections']);
  assert.deepEqual((await funds(after)).movements['historical collections'],{ cash:60,gcash:0,total:60 });
  assert.equal((await funds()).cash,starting.cash+60);
  assert.equal((await funds()).gcash,starting.gcash+120);
  assert.deepEqual(await operating(),initialOperating);
  assert.deepEqual(await integrity(),baseline);
  await assert.rejects(voidBalance(detailed.id,'Contains payment'),/recorded payments/);
  await assert.rejects(save({ id:later,customer,remaining:19,reason:'Below actual payments' }),/less than collections/);
  await assert.rejects(save({ ...detailed,date:'2020-09-02',reason:'Wrong date' }),/cannot be changed after a payment/);
  await save({ id:later,customer,remaining:80,reason:'Opening balance corrected' });
  assert.equal(Number((await read(later)).balance),60);
  await voidBalance(linked,'Mistyped customer');
  assert.equal((await read(linked)).status,'voided');
  assert.equal(await run("select count(*)::int as value from public.audit_logs where (table_name='previous_bazaar_balances' and record_id in ($1,$2)) or (table_name='previous_bazaar_receipts' and record_id=$3)",[later,linked,gcash.request]),5);

  await query('update public.system_settings set public_balance_checker_enabled=true');
  await caller('', 'anon');
  await query("select set_config('request.headers',$1,false)",[JSON.stringify({ 'cf-connecting-ip':'192.0.2.41' })]);
  const selection = async (name) => (await run('select public.search_customer_balances($1) as value',[name])).matches[0].selection;
  const statement = (token) => run('select public.get_customer_balance($1) as value',[token]);
  const result = await statement(await selection('Previous receivable fixture'));
  assert.deepEqual([result.total,result.paid,result.balance,result.status],[25,0,85,'partial']);
  assert.deepEqual(result.previous_balances.map((row) => [row.event_date,row.original_amount,row.previously_paid,row.collected,row.balance,row.status]),[
    ['2020-10-02',null,0,20,60,'partial'],['2020-09-01',220,20,200,0,'paid'],
  ]);
  assert.equal(result.previous_balances[1].items,'Pancit tray');
  assert.equal(result.payments.filter((row) => row.historical).length,4);
  assert.doesNotMatch(JSON.stringify(result),/private|customer_id|recorded_by|receipt_id/i);
  assert.deepEqual((await statement(await selection('New previous balance customer'))).previous_balances,[]);

  await caller(admin);
  const snapshot = await run("insert into public.previous_bazaar_summaries(name,event_date,recording_method,reported_profit) values('Named historical summary',(now() at time zone 'Asia/Manila')::date,'profit_only',90) returning id as value");
  const another = await run("insert into public.previous_bazaar_summaries(name,event_date,recording_method,reported_profit) values('Other summary',(now() at time zone 'Asia/Manila')::date,'profit_only',40) returning id as value");
  const originalDate = await run('select event_date::text as value from public.previous_bazaar_summaries where id=$1',[snapshot]);
  const saveFromHistory = (id, source, reason = null) => run("select public.save_previous_history_balance($1,$2,null,$3,null,0,20,'','',$4) as value",[id,customer,source,reason]);
  await assert.rejects(saveFromHistory(randomUUID(),null),/Choose a record/);
  await assert.rejects(saveFromHistory(randomUUID(),completed),/Choose an available record/);
  const imported = randomUUID();
  assert.equal(await saveFromHistory(imported,snapshot),imported);
  assert.equal(await saveFromHistory(imported,snapshot),imported);
  assert.deepEqual(await one('select previous_bazaar_id,previous_bazaar_name,bazaar_date::text,event_id from public.bazaar_previous_receivables where id=$1',[imported]),
    { previous_bazaar_id:snapshot,previous_bazaar_name:'Named historical summary',bazaar_date:originalDate,event_id:null });
  await assert.rejects(saveFromHistory(randomUUID(),another),/already exists/);
  await query("update public.previous_bazaar_summaries set name='Corrected title',event_date=event_date-1 where id=$1",[snapshot]);
  await saveFromHistory(imported,snapshot,'Corrected balance details');
  assert.equal((await read(imported)).previous_bazaar_name,'Named historical summary');
  await settle({ id:imported,amount:10 });
  await assert.rejects(saveFromHistory(imported,another,'Change previous bazaar'),/cannot be changed after a payment/);
  await query('select public.delete_previous_bazaar($1)',[snapshot]);
  await saveFromHistory(imported,null,'Keep historical source after deletion');
  assert.deepEqual(await one('select previous_bazaar_id,previous_bazaar_name,bazaar_date::text,balance::int from public.bazaar_previous_receivables where id=$1',[imported]),
    { previous_bazaar_id:null,previous_bazaar_name:'Named historical summary',bazaar_date:originalDate,balance:10 });
  await saveFromHistory(later,null,'Keep date on a legacy balance');
  assert.equal((await read(later)).previous_bazaar_id,null);
  await db.exec('reset role');
  console.log('Passed: previous balance imports, Previous Bazaar selection and retained dates, duplicate guards, RLS, audit trail, allocation, funds cutoff, and public statements.');
}
