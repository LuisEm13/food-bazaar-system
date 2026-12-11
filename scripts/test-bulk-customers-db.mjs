import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function testBulkCustomers(db,admin,staff,orderCustomer) {
  const rows = async (sql,params=[]) => (await db.query(sql,params)).rows;
  const value = async (...args) => (await rows(...args))[0]?.value;
  const manage = (ids,action,archived=false) => value('select public.manage_bazaar_customers($1,$2,$3) as value',[ids,action,archived]);
  const add = (name) => value('insert into public.customers(name) values($1) returning id as value',[name]);
  const setUser = async (user,role='authenticated') => {
    await db.exec('reset role');
    await rows("select set_config('request.jwt.claim.sub',$1,false)",[user]);
    await db.exec('set role '+role);
  };

  await setUser(admin);
  const unused = await add('Bulk first eligible fixture');
  const unusedTwo = await add('Bulk second eligible fixture');
  const historical = await add('Bulk imported debt fixture');
  const proof = await add('Bulk GCash protected fixture');
  const changed = await add('Bulk changed history fixture');
  const historicalId = randomUUID();
  const unsettled = await rows('select id,balance from public.sales where customer_id=$1 order by id',[orderCustomer]);
  assert.ok(unsettled.length > 0);
  await rows("select public.save_previous_bazaar_balance($1,$2,null,null,'2020-02-01',null,0,50,'','',null)",[historicalId,historical]);
  await db.exec('reset role');
  await rows(`insert into bazaar_private.payment_submissions(customer_id,idempotency_key,amount,outstanding_at_submission,original_plan,eligible_balances,proof_path,proof_hash)
    values($1,$2,50,50,'[]','[]','bulk-proof-fixture',repeat('a',64))`,[proof,randomUUID()]);
  await setUser(admin);

  const candidates = [unused,orderCustomer,historical,proof];
  assert.deepEqual(Object.fromEntries((await manage(candidates,'preview_remove')).map((row) => [row.id,row.protected])),
    {[unused]:false,[orderCustomer]:true,[historical]:true,[proof]:true});
  await assert.rejects(manage(candidates,'remove'),(error) => error.code === 'BZ003');
  assert.equal(await value('select count(*)::int as value from public.customers where id=any($1)',[candidates]),4);
  await assert.rejects(manage([unused,unused],'archive'),/Select valid customers/);
  await assert.rejects(manage([unused,randomUUID()],'archive'),/customer list changed/);
  assert.equal(await value('select archived as value from public.customers where id=$1',[unused]),false);

  assert.equal(await manage([orderCustomer,historical],'archive'),2);
  assert.equal(await value('select count(*)::int as value from public.customers where not archived and id=any($1)',[[orderCustomer,historical]]),0);
  assert.deepEqual(await rows('select id,balance from public.sales where customer_id=$1 order by id',[orderCustomer]),unsettled);
  assert.equal(Number(await value('select balance as value from public.bazaar_previous_receivables where id=$1',[historicalId])),50);
  assert.ok((await manage([orderCustomer,historical],'preview_remove',true)).every((item) => item.protected));
  await assert.rejects(manage([orderCustomer],'preview_remove'),/customer list changed/);
  await assert.rejects(manage([orderCustomer],'restore'),/Select valid customers/);
  assert.equal(await manage([orderCustomer,historical],'restore',true),2);
  assert.equal(await value('select count(*)::int as value from public.customers where not archived and id=any($1)',[[orderCustomer,historical]]),2);

  assert.ok((await manage([unused,changed],'preview_remove')).every((item) => !item.protected));
  await rows("select public.save_previous_bazaar_balance($1,$2,null,null,'2020-02-01',null,0,25,'','',null)",[randomUUID(),changed]);
  await assert.rejects(manage([unused,changed],'remove'),(error) => error.code === 'BZ003');
  assert.equal(await value('select count(*)::int as value from public.customers where id=any($1)',[[unused,changed]]),2);
  assert.equal(await manage([unused,unusedTwo],'remove'),2);
  assert.equal(await value('select count(*)::int as value from public.customers where id=any($1)',[[unused,unusedTwo]]),0);
  await assert.rejects(manage([unused,unusedTwo],'remove'),/customer list changed/);

  await setUser(staff);
  for (const action of ['archive','preview_remove','remove']) await assert.rejects(manage([historical],action),/Access denied/);
  await assert.rejects(manage([historical],'restore',true),/Access denied/);
  await setUser(staff,'anon');
  await assert.rejects(manage([historical],'preview_remove'),/permission denied/);
  await db.exec('reset role');
  assert.equal(await value("select count(*)::int as value from public.audit_logs where table_name='customers' and action='DELETE' and record_id=any($1)",[[unused,unusedTwo]]),2);
  assert.ok(await value("select exists (select 1 from realtime.messages where event='customers' and private) as value"));
  console.log('Passed: bulk customer archive, restore, review, atomic removal, concurrent-record recheck, financial history, audit, Realtime, and authorization.');
}
