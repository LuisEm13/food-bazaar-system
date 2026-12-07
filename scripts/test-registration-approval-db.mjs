import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

export async function testRegistrationApproval(db, admin) {
  const query = async (sql,params=[]) => (await db.query(sql,params)).rows;
  const one = async (...args) => (await query(...args))[0];
  const adminEmail = 'admin@example.test';
  const digest = (token) => createHash('sha256').update(token).digest('hex');
  const newToken = () => randomBytes(32).toString('hex');
  const profile = (id) => one('select * from public.profiles where id=$1',[id]);
  const decide = (action, id=null, token=null, reason=null, role=null) => query(
    'select public.manage_registration($1,$2,$3,$4,$5)',[action,id,token,reason,role]);
  const review = async (token) => (await one('select public.review_registration_token($1) as data',[token])).data;
  const claim = async (token, email=adminEmail) => (await one(
    'select public.claim_registration_email($1,$2) as data',[email,digest(token)])).data;
  const finish = (job, sent) => query('select public.finish_registration_email($1,$2,$3)',[job.id,job.claim_id,sent]);
  const mail = (id, kind) => one('select * from bazaar_private.registration_mail where profile_id=$1 and kind=$2',[id,kind]);
  const create = async (email,name) => {
    const id = randomUUID();
    await query("insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,jsonb_build_object('display_name',$3::text))",[id,email,name]);
    return id;
  };
  const memberRecords = () => query('select id from public.customers limit 1');
  const reset = () => db.exec('reset role');
  async function caller(id, session=null) {
    await reset();
    await query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",[id ?? '',JSON.stringify({ session_id:session })]);
    await db.exec(id ? 'set role authenticated' : 'set role anon');
  }
  async function worker() {
    await reset();
    await db.exec('set role service_role');
  }
  async function authSession(id) {
    const sid = randomUUID();
    await query('insert into auth.sessions(id,user_id) values($1,$2)',[sid,id]);
    return sid;
  }

  await reset();
  const existing = await profile(admin);
  assert.deepEqual([existing.role,existing.active,existing.approval_status,existing.is_super_admin],['admin',true,'approved',true]);
  const applicant = await create('applicant@example.test','New applicant');
  assert.deepEqual([(await profile(applicant)).approval_status,(await profile(applicant)).active],['pending',false]);
  assert.equal((await mail(applicant,'request')).state,'queued');
  await assert.rejects(query("insert into public.profiles(id,auth_user_id,display_name,username) values($1,$1,'Duplicate','duplicate')",[applicant]),/duplicate key/);
  await query('update auth.users set confirmation_sent_at=now(),email_confirmed_at=now() where id=$1',[applicant]);
  const initialSession = await authSession(applicant);
  await caller(applicant,initialSession);
  assert.deepEqual(await memberRecords(),[]);
  for (const table of ['sales','payments','bazaar_events','system_settings','audit_logs']) {
    assert.deepEqual(await query('select * from public.'+table+' limit 1'),[],table);
  }
  assert.deepEqual(await query('select id from public.products limit 1'),[]);
  await assert.rejects(query("insert into public.customers(name) values ('Unauthorized')"),/row-level security/);
  await assert.rejects(query('select public.bazaar_recorders()'),/Access denied/);
  assert.deepEqual((await query('select id from public.profiles')).map(({ id }) => id),[applicant]);
  await assert.rejects(decide('approve',applicant),/Only a super administrator/);
  await assert.rejects(claim(newToken()),/permission denied/);
  await caller(null);
  await assert.rejects(review(newToken()),/permission denied/);

  const mailed = newToken();
  await worker();
  assert.equal(await claim(mailed,'wrong-recipient@example.test'),null);
  const approval = await claim(mailed);
  assert.deepEqual([approval.kind,approval.email],['request','applicant@example.test']);
  await finish(approval,true);
  await reset();
  const stored = await one("select encode(token_hash,'hex') as hash,recipient_id from bazaar_private.registration_tokens where profile_id=$1",[applicant]);
  assert.equal(stored.hash,digest(mailed));
  assert.notEqual(stored.hash,mailed);
  assert.equal(stored.recipient_id,admin);
  await caller(admin);
  assert.ok((await one('select public.pending_registration_count() as count')).count >= 1);
  assert.equal((await review(mailed)).name,'New applicant');
  assert.equal((await review(mailed)).email,'applicant@example.test');
  assert.equal((await profile(applicant)).approval_status,'pending','preview must not change account state');
  await query("select set_config('request.method','GET',false)");
  await assert.rejects(decide('approve',null,mailed),/Use POST/);
  await query("select set_config('request.method','POST',false)");
  await decide('approve',null,mailed);
  await assert.rejects(decide('approve',null,mailed),/expired, already used/);
  await assert.rejects(review(mailed),/expired, already used/);
  const approved = await profile(applicant);
  assert.deepEqual([approved.approval_status,approved.role,approved.active,approved.approved_by],['approved','staff',true,admin]);
  assert.ok(approved.approved_at);

  await caller(applicant,initialSession);
  assert.equal((await memberRecords()).length,1,'existing verified session gains staff access on approval');
  const staffSession = initialSession;
  assert.deepEqual(await query('select id from public.expenses limit 1'),[]);
  await assert.rejects(decide('role',applicant,null,null,'super_admin'),/Only a super administrator/);
  await assert.rejects(query("select public.set_user_access($1,'admin',true)",[applicant]),/permission denied/);

  await worker();
  const decisionMessage = await claim(newToken());
  assert.deepEqual([decisionMessage.kind,decisionMessage.email],['approved','applicant@example.test']);
  await finish(decisionMessage,true);
  await caller(admin);
  await decide('suspend',applicant);
  assert.equal((await profile(applicant)).approval_status,'suspended');
  await caller(applicant,staffSession);
  assert.deepEqual(await memberRecords(),[]);
  await reset();
  assert.equal(await one('select id from auth.sessions where id=$1',[staffSession]),undefined);
  const suspendedSession = await authSession(applicant);
  await caller(admin);
  await decide('reactivate',applicant);
  await caller(applicant,suspendedSession);
  assert.deepEqual(await memberRecords(),[]);
  await reset();
  const freshSession = await authSession(applicant);
  await caller(applicant,freshSession);
  assert.equal((await memberRecords()).length,1);

  await caller(admin);
  await decide('role',applicant,null,null,'admin');
  await assert.rejects(decide('suspend',admin),/last active super administrator/);
  await assert.rejects(decide('role',admin,null,null,'admin'),/last active super administrator/);
  await caller(applicant,freshSession);
  assert.deepEqual((await query('select id from public.profiles')).map(({ id }) => id),[applicant]);
  await assert.rejects(decide('suspend',admin),/Only a super administrator/);
  await reset();
  await assert.rejects(query('update auth.users set deleted_at=now() where id=$1',[admin]),/Super administrator accounts are protected/);

  const rejected = await create('rejected@example.test','Another applicant');
  const rejectedSession = await authSession(rejected);
  const original = newToken();
  await worker();
  const failed = await claim(original);
  await finish(failed,false);
  await reset();
  assert.equal((await profile(rejected)).approval_status,'pending');
  assert.equal((await mail(rejected,'request')).state,'queued');
  await caller(admin);
  await assert.rejects(decide('resend',rejected),/Please wait/);
  await reset();
  await query("update bazaar_private.registration_mail set requested_at=now()-interval '2 minutes',attempted_at=now()-interval '2 minutes' where profile_id=$1",[rejected]);
  await caller(admin);
  await decide('resend',rejected);
  await assert.rejects(review(original),/expired, already used/);

  const expired = newToken();
  await worker();
  await finish(await claim(expired),true);
  await reset();
  await query("update bazaar_private.registration_tokens set expires_at=now()-interval '1 minute' where profile_id=$1",[rejected]);
  await query("update bazaar_private.registration_mail set requested_at=now()-interval '2 minutes',attempted_at=now()-interval '2 minutes' where profile_id=$1",[rejected]);
  await caller(admin);
  await assert.rejects(review(expired),/expired, already used/);
  await decide('resend',rejected);
  const finalToken = newToken();
  await worker();
  await finish(await claim(finalToken),true);
  await reset();
  await query("update auth.users set email='changed@example.test' where id=$1",[rejected]);
  await caller(admin);
  await assert.rejects(review(finalToken),/expired, already used/);
  await reset();
  await query("update auth.users set email='rejected@example.test' where id=$1",[rejected]);
  await query("update bazaar_private.registration_mail set requested_at=now()-interval '2 minutes',attempted_at=now()-interval '2 minutes' where profile_id=$1",[rejected]);
  await caller(admin);
  await assert.rejects(review(finalToken),/expired, already used/);
  await decide('resend',rejected);
  const replacement = newToken();
  await worker();
  await finish(await claim(replacement),true);
  await caller(admin);
  await decide('role',applicant,null,null,'super_admin');
  await caller(applicant,freshSession);
  await assert.rejects(review(replacement),/unavailable to your account/);
  await caller(admin);
  await decide('reject',null,replacement,'Please contact us.');
  await reset();
  assert.equal(await one('select id from auth.sessions where id=$1',[rejectedSession]),undefined);
  await caller(admin);
  assert.equal((await profile(rejected)).rejected_by,admin);
  assert.equal((await profile(rejected)).rejection_reason,'Please contact us.');
  const audits = await query("select actor_id,after_values->>'approval_status' as status from public.audit_logs where table_name='profiles' and record_id=$1",[rejected]);
  assert.ok(audits.some((record) => record.actor_id===admin && record.status==='rejected'));

  await reset();
  await query('update auth.users set recovery_sent_at=now(),email_confirmed_at=now() where id=$1',[rejected]);
  await caller(rejected,await authSessionWithRoleReset(rejected));
  assert.equal((await profile(rejected)).approval_status,'rejected');
  assert.deepEqual(await memberRecords(),[]);
  await worker();
  const rejection = await claim(newToken());
  assert.deepEqual([rejection.kind,rejection.email,rejection.reason],['rejected','rejected@example.test','Please contact us.']);
  await finish(rejection,true);
  await reset();
  console.log('Passed: registration queue, verification and recovery gates, email decisions, expiration and replay, resend and delivery failure, roles, session revocation, and existing admin access.');

  async function authSessionWithRoleReset(id) {
    await reset();
    return authSession(id);
  }
}
