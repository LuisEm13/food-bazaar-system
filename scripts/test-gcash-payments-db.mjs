import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function testGcashPayments(db,admin,staff) {
  const query=async (sql,args=[]) => (await db.query(sql,args)).rows;
  const value=async (...args) => (await query(...args))[0].value;
  async function logIn(subject,role='authenticated') {
    await db.exec('reset role');
    await query("select set_config('request.jwt.claim.sub',$1,false)",[subject]);
    await db.exec('set role '+role);
  }
  const path='fixture-qr.png';
  const event=randomUUID();
  const customer=randomUUID();
  const other=randomUUID();
  const previous=randomUUID();
  const request=randomUUID();
  let order;
  let otherOrder;
  const receiptTime=() => value('select clock_timestamp()::text as value');
  const budget=() => value('select public.bazaar_event_budget($1) as value',[event]);
  const status=(key) => value('select public.gcash_payment_status($1) as value',[key]);
  const detail=(id,amount,date) => value('select public.get_gcash_submission($1,$2,$3) as value',[id,amount ?? null,date ?? null]);
  const portal=(selection) => value('select public.open_gcash_payment($1) as value',[selection]);
  const legacyPortal=(selection,code) => value('select public.open_gcash_payment($1,$2) as value',[selection,code]);
  const config=(settings) => value('select public.save_gcash_payment_settings($1) as value',[JSON.stringify(settings)]);
  const submit=(token,id,amount,image,hash) => value('select public.submit_gcash_proof($1,$2,$3,$4,$5) as value',[token,id,amount,image,hash]);
  const approve=(id,amount,stamp,plan,ref,verified=true,decision='approve',note=null) => query(
    'select public.review_gcash_payment($1,$2,$3,$4,$5,$6,$7,$8)',[id,decision,verified,amount,stamp,ref,note,JSON.stringify(plan)]);

  await query("insert into storage.objects(bucket_id,name) values ('payment-qr',$1),('payment-proofs','fixture-proof.png'),('payment-proofs','fixture-proof-retry.png'),('payment-proofs','fixture-other.jpg')",[path]);
  await db.exec('grant select,insert on storage.objects to anon,authenticated');
  await query("insert into storage.objects(bucket_id,name,created_at) values ('payment-proofs','orphan.webp',now()-interval '2 days')");
  await query("insert into public.customers(id,name) values($1,'GCash Customer Fixture'),($2,'Other GCash Fixture')",[customer,other]);
  await logIn(admin);
  const active=(await query("select id from public.bazaar_events where status='active'"))[0];
  if (active) await query("select public.complete_date_bazaar($1,'{}')",[active.id]);
  await query("select public.create_date_bazaar($1,'2020-04-04','[]')",[event]);
  const product=await value('select public.save_bazaar_catalog_product($1,null,$2,$3) as value',[
    JSON.stringify({product_name:'GCash Stock Fixture',event_id:event,price:50}),randomUUID(),
    JSON.stringify({event,unit:'pieces',packs:1,units_per_pack:4,units_per_serving:1,purchase_cost:20,selling_price:50,method:'Cash'}),
  ]);
  await query("select public.transition_bazaar($1,'active')",[event]);
  const makeOrder=(id) => value("select public.create_bazaar_order($1,$2,$3,$4,null,null,'','Cash',0,0,'') as value",
    [randomUUID(),JSON.stringify([{id:product,quantity:1,unit_price:50}]),event,id]);
  order=await makeOrder(customer);
  otherOrder=await makeOrder(other);
  await query('select public.complete_date_bazaar($1,$2)',[event,JSON.stringify({[product]:{action:'keep',expected:2}})]);
  assert.equal((await query("select id from public.bazaar_events where status='active'")).length,0);
  await query("select public.save_previous_bazaar_balance($1,$2,null,null,'2020-04-01',null,0,100,'','',null)",[previous,customer]);
  await query("update public.system_settings set public_balance_checker_enabled=true");
  const otherCode=await value('select public.issue_gcash_payment_code($1) as value',[other]);
  await assert.rejects(config({qr_path:'missing.png',account_name:'Fixture',enabled:true}),/Upload the official GCash QR/);
  const settings={qr_path:path,account_name:'Authorized Fixture',enabled:true,email_enabled:true,instructions:'Fixture directions'};
  await config(settings);
  const baseline=await budget();

  await logIn(staff);
  await assert.rejects(config(settings),/Access denied/);
  await assert.rejects(detail(randomUUID()),/Access denied/);
  assert.deepEqual(await query("select name from storage.objects where bucket_id='payment-proofs'"),[]);
  await assert.rejects(query("insert into storage.objects(bucket_id,name) values ('payment-proofs','unauthorized.png')"),/row-level security/);
  await logIn('','anon');
  await assert.rejects(config(settings),/permission denied/);
  await assert.rejects(submit(randomUUID(),request,120,'fixture-proof.png','a'.repeat(64)),/permission denied/);
  assert.equal(await status(randomUUID()),null);
  const mySelection=(await value("select public.search_customer_balances('GCash Customer Fixture') as value")).matches[0].selection;
  const otherSelection=(await value("select public.search_customer_balances('Other GCash Fixture') as value")).matches[0].selection;
  assert.match((await portal(customer)).error,/invalid or expired/);
  assert.match((await legacyPortal(mySelection,otherCode)).error,/invalid or expired/);
  const mine=await portal(mySelection);
  assert.equal(mine.outstanding,150);
  assert.equal(mine.account_name,settings.account_name);
  assert.ok(!('recipient' in mine) && !('id' in mine));
  assert.equal((await portal(mySelection)).token,mine.token);
  const theirs=await legacyPortal(otherSelection,otherCode);
  const expired=await portal(otherSelection);
  await db.exec('reset role');
  await query("update bazaar_private.balance_selections set expires_at=now()-interval '1 minute' where token=$1",[otherSelection]);
  await query("update bazaar_private.payment_upload_tokens set expires_at=now()-interval '1 minute' where token=$1",[expired.token]);
  await logIn('','anon');
  assert.match((await portal(otherSelection)).error,/invalid or expired/);

  await logIn('','service_role');
  await assert.rejects(value('select public.gcash_upload_gate($1,$2,true) as value',[randomUUID(),'fixture']),/session expired/);
  await assert.rejects(value('select public.gcash_upload_gate($1,$2,true) as value',[expired.token,'fixture']),/session expired/);
  for (let i=0;i<4;i++) assert.equal(await value('select public.gcash_upload_gate($1,$2,true) as value',[mine.token,'fixture']),path);
  await assert.rejects(value('select public.gcash_upload_gate($1,$2,true) as value',[mine.token,'fixture']),/Too many requests/);
  await assert.rejects(submit(mine.token,randomUUID(),151,'fixture-proof.png','a'.repeat(64)),/exceeds/);
  await assert.rejects(submit(mine.token,randomUUID(),120,'missing.png','a'.repeat(64)),/screenshot/);
  const sent=await submit(mine.token,request,120,'fixture-proof.png','a'.repeat(64));
  const retry=await submit(mine.token,request,120,'fixture-proof-retry.png','a'.repeat(64));
  assert.deepEqual([retry.id,retry.status_key,retry.used_upload],[sent.id,sent.status_key,false]);
  await assert.rejects(submit(mine.token,randomUUID(),120,'fixture-proof-retry.png','a'.repeat(64)),/request was already used/);
  const rejected=await submit(theirs.token,randomUUID(),25,'fixture-other.jpg','a'.repeat(64));
  assert.equal(await value('select public.claim_gcash_notification() as value'),null);
  assert.deepEqual(await value('select public.orphaned_gcash_proofs() as value'),['orphan.webp']);

  await logIn(admin);
  assert.deepEqual(await budget(),baseline);
  assert.equal((await detail(sent.id)).notification_status,'failed');
  assert.equal((await detail(rejected.id)).duplicate_proof,true);
  assert.equal(await value('select public.count_pending_gcash_payments() as value'),2);
  const list=await value("select public.list_gcash_submissions('pending','GCash Customer','2020-04-01',null,null,0) as value");
  assert.deepEqual(list.rows.map((row) => [row.id,row.outstanding]),[[sent.id,150]]);
  await config({...settings,recipient:'test@example.test'});
  await query('select public.retry_gcash_notification($1)',[sent.id]);
  await logIn('','service_role');
  const firstEmail=await value('select public.claim_gcash_notification() as value');
  assert.equal(firstEmail.id,sent.id);
  assert.deepEqual(firstEmail.dates,['2020-04-01','2020-04-04']);
  assert.equal(await value('select public.claim_gcash_notification() as value'),null);
  await query('select public.finish_gcash_notification($1,$2,false)',[sent.id,firstEmail.claim]);
  await db.exec('reset role');
  await query("update bazaar_private.payment_notifications set next_attempt=clock_timestamp(),attempts=3 where submission_id=$1",[sent.id]);
  await logIn('','service_role');
  const retryEmail=await value('select public.claim_gcash_notification() as value');
  await query('select public.finish_gcash_notification($1,$2,true)',[sent.id,retryEmail.claim]);
  assert.equal(await value('select public.claim_gcash_notification() as value'),null);

  await logIn(admin);
  const stamp=await receiptTime();
  const plan=(await detail(sent.id,120,stamp)).plan.allocations;
  assert.deepEqual(plan.map(({kind,amount}) => [kind,amount]),[['previous',100],['order',20]]);
  await approve(rejected.id,null,null,null,null,false,'reject','Screenshot did not match GCash history');
  assert.deepEqual(await budget(),baseline);
  await assert.rejects(approve(sent.id,120,stamp,plan,'ref-101',false),/Verify/);
  await assert.rejects(approve(sent.id,120,stamp,[],'ref-101'),/balances changed/);
  await approve(sent.id,200,stamp,null,'ref-101',true,'reconcile','Excess to review');
  assert.equal((await detail(sent.id)).status,'pending');
  assert.equal((await detail(sent.id)).verified_amount,200);
  await assert.rejects(approve(sent.id,120,stamp,plan,'ref-101'),/reason for the change/);
  await approve(sent.id,120,stamp,plan,'ref-101',true,'approve','Excess payment returned before approval');
  await approve(sent.id,120,stamp,plan,'ref-101',true,'approve','Excess payment returned before approval');
  const latest=await budget();
  assert.deepEqual([latest.starting,latest.spent,latest.remaining],[baseline.starting,baseline.spent,baseline.remaining]);
  assert.equal(latest.collected,20);
  assert.equal(latest.finance_at_completion.profit,baseline.finance_at_completion.profit);
  assert.equal((await detail(sent.id)).notification_status,'sent');
  assert.equal(await value('select balance as value from public.sales where id=$1',[order]),'30.00');
  assert.equal((await query('select amount from public.bazaar_previous_collections where balance_id=$1',[previous])).length,1);
  await assert.rejects(value("select public.record_bazaar_payment($1,$2,10,'GCash','REF 101',null) as value",[otherOrder,randomUUID()]),/already been recorded/);
  await assert.rejects(approve(sent.id,119,stamp,plan,'ref-101'),/already been reviewed/);
  await logIn('','service_role');
  const changed=await submit(theirs.token,randomUUID(),25,'fixture-proof-retry.png','b'.repeat(64));
  await logIn(admin);
  await query("select public.record_bazaar_payment($1,$2,10,'Cash','',null)",[otherOrder,randomUUID()]);
  const changedStamp=await receiptTime();
  const changedPlan=(await detail(changed.id,25,changedStamp)).plan.allocations;
  await assert.rejects(approve(changed.id,25,changedStamp,changedPlan,'ref-102'),/paid or changed after submission/);
  assert.equal((await detail(changed.id)).status,'pending');
  assert.equal((await query('select id from public.payments where sale_id=$1',[otherOrder])).length,1);
  await logIn('','anon');
  assert.equal((await status(sent.status_key)).status,'approved');
  assert.match((await status(rejected.status_key)).reason,/did not match/);
  assert.equal(await status(sent.id),null);
  await assert.rejects(detail(sent.id),/permission denied/);
  await db.exec('reset role');
  assert.deepEqual(await query("select id,public from storage.buckets where id in ('payment-proofs','payment-qr') order by id"),[
    {id:'payment-proofs',public:false},{id:'payment-qr',public:false},
  ]);
  console.log('Passed: direct GCash payment with scoped sessions, legacy links, private proof access, expiry, safe retries, deduplication, and accurate funds allocation.');
}
