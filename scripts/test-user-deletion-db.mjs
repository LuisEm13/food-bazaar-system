import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function testUserDeletion(db, admin) {
  const query = async (sql, args = []) => (await db.query(sql,args)).rows;
  const one = async (sql, args) => (await query(sql,args))[0];
  const asOwner = () => db.exec('reset role');
  async function caller(id) {
    await asOwner();
    await query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.method','POST',false)",[id ?? '']);
    await db.exec(id ? 'set role authenticated' : 'set role anon');
  }
  const newUser = async (email) => {
    const id = randomUUID();
    await query(`insert into auth.users(id,email,raw_user_meta_data)
      values($1,$2,'{"display_name":"Isolated deletion fixture"}')`,[id,email]);
    return id;
  };
  const authorize = async (id) => (await one('select public.authorize_bazaar_user_deletion($1) as result',[id])).result;
  const verify = async (id) => (await one('select public.verified_bazaar_user_deletion($1) as result',[id])).result;
  const hardDelete = (id) => query('delete from auth.users where id=$1 returning id',[id]);
  const profile = (id) => one('select * from public.profiles where id=$1',[id]);
  const allowlist = (email) => one('select * from public.bazaar_signup_emails where email=$1',[email]);
  const approve = (id) => query("select public.manage_registration('approve',$1)",[id]);
  const sessionFor = (id) => query('insert into auth.sessions(id,user_id) values($1,$2)',[randomUUID(),id]);

  await asOwner();
  const address = 'removable@example.test';
  await query('insert into public.bazaar_signup_emails(email,added_by) values($1,$2)',[address,admin]);
  const target = await newUser(address);
  assert.equal((await profile(target)).approval_status,'pending');
  assert.equal((await allowlist(address)).registered_user_id,target);
  await query('update auth.users set email_confirmed_at=now() where id=$1',[target]);
  assert.equal((await profile(target)).approval_status,'pending');
  await caller(admin);
  await approve(target);
  assert.equal((await profile(target)).role,'staff');
  await assert.rejects(authorize(admin),/your own account/);
  await assert.rejects(authorize(randomUUID()),/could not be found/);
  await asOwner();
  await sessionFor(target);
  await caller(target);
  await assert.rejects(authorize(admin),/Only a super administrator/);
  await assert.rejects(verify(target),/permission denied/);
  await caller(null);
  await assert.rejects(authorize(target),/permission denied/);
  await asOwner();
  await assert.rejects(hardDelete(target),/through User Management/);
  const object = randomUUID();
  await query("insert into storage.objects(id,owner_id,bucket_id,name) values($1,$2,'bazaar-receipts','fixture.png')",[object,target]);
  await caller(admin);
  await assert.rejects(authorize(target),/owns uploaded files/);
  await asOwner();
  await query('delete from storage.objects where id=$1',[object]);
  await caller(admin);
  assert.equal(await authorize(target),'authorized');
  await asOwner();
  // A downstream Auth error must roll back cleanup rather than hiding the account.
  await db.exec("create function public.test_abort_delete() returns trigger language plpgsql as $$ begin raise exception 'Simulated Auth failure'; end $$; create trigger fixture_abort_delete after delete on auth.users for each row execute function public.test_abort_delete();");
  await assert.rejects(hardDelete(target),/Simulated Auth failure/);
  assert.ok(await profile(target));
  assert.equal((await allowlist(address)).registered_user_id,target);
  assert.equal(await verify(target),null);
  await db.exec('drop trigger fixture_abort_delete on auth.users; drop function public.test_abort_delete();');
  await hardDelete(target);
  assert.deepEqual(await verify(target),{ id:target,deleted:true,profile_retained:false });
  assert.equal(await profile(target),undefined);
  assert.equal(await one('select id from auth.users where id=$1',[target]),undefined);
  assert.deepEqual(await query('select id from auth.sessions where user_id=$1',[target]),[]);
  assert.deepEqual([(await allowlist(address)).enabled,(await allowlist(address)).registered_user_id],[true,null]);
  await caller(admin);
  assert.equal(await authorize(target),'complete');
  await caller(target);
  assert.deepEqual(await query('select * from public.profiles'),[]);
  assert.deepEqual(await query('select id from public.sales'),[]);
  await asOwner();

  const registeredAgain = await newUser(address);
  assert.notEqual(registeredAgain,target);
  assert.deepEqual([(await profile(registeredAgain)).role,(await profile(registeredAgain)).approval_status],['staff','pending']);
  const revoked = 'revoked@example.test';
  const former = await newUser(revoked);
  await query('insert into public.bazaar_signup_emails(email,enabled,registered_user_id,added_by) values($1,false,$2,$3)',[revoked,former,admin]);
  const event = (await one("insert into public.bazaar_events(name,event_date,status,created_by) values('Deletion fixture','2020-03-01','completed',$1) returning id",[former])).id;
  const sale = (await one(`insert into public.sales(event_id,recorded_by,customer_name,request_id,total)
    values($1,$2,'Historical customer',$3,42) returning id,total`,[event,former,randomUUID()]));
  await query("update auth.users set deleted_at=now() where id=$1",[former]);
  await caller(admin);
  assert.equal(await authorize(former),'authorized','old soft-deleted accounts can be finished');
  await asOwner();
  await hardDelete(former);
  assert.deepEqual(await verify(former),{ id:former,deleted:true,profile_retained:true });
  const retained = await profile(former);
  assert.deepEqual([retained.auth_user_id,retained.display_name,retained.account_email,retained.active],[null,'Deleted user',null,false]);
  assert.deepEqual(await one('select id,total from public.sales where id=$1',[sale.id]),sale);
  assert.equal((await one('select created_by from public.bazaar_events where id=$1',[event])).created_by,former);
  assert.deepEqual([(await allowlist(revoked)).enabled,(await allowlist(revoked)).registered_user_id],[false,null]);
  await assert.rejects(newUser(revoked),/Registration is unavailable/);
  await caller(former);
  assert.deepEqual(await query('select * from public.profiles'),[]);
  await asOwner();
  const otherSuper = await newUser('deletion-super@example.test');
  await query("update public.profiles set role='admin',is_super_admin=true,active=true,approval_status='approved' where id=$1",[otherSuper]);
  await caller(admin);
  await assert.rejects(authorize(otherSuper),/protected from deletion/);
  await asOwner();
  await assert.rejects(hardDelete(admin),/protected from deletion/);
  console.log('Passed: user deletion transaction, session cascade, retry, legacy records, re-registration, protection, and retained history.');
}
