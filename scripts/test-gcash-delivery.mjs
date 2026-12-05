import assert from 'node:assert/strict';
import { imageType, maxImageBytes, readImage } from '../supabase/functions/gcash-payments/images.mjs';
import { paymentMailer, renderPaymentEmail } from '../supabase/functions/gcash-mailer/worker.mjs';

const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XcqsAAAAASUVORK5CYII=','base64');
assert.deepEqual(imageType(image),{mime:'image/png',ext:'png'});
const request=(body,type='image/png') => new Request('http://local.test',{method:'POST',body,headers:{'Content-Type':type}});
assert.equal((await readImage(request(image))).bytes.length,image.length);
await assert.rejects(readImage(request(image,'image/jpeg')),/valid JPG/);
await assert.rejects(readImage(request(new Uint8Array(maxImageBytes+1))),/valid JPG/);
await assert.rejects(readImage(request('<svg xmlns="http://www.w3.org/2000/svg"></svg>')),/valid JPG/);
assert.equal(imageType(image.subarray(0,image.length-1)),null);

const job={ id:'d14e5679-d800-4d66-b12d-56dbdc37e8b2',claim:'claim-1',name:'<Customer & Co>',amount:125.5,outstanding:200,
  recipient:'notification@example.test',created_at:'2026-12-04T17:15:00Z',dates:['2026-11-29','2026-12-03'] };
const appUrl='https://app.example.test';
const mail=renderPaymentEmail(job,appUrl);
assert.equal(mail.to,job.recipient);
assert.equal(mail.subject,'New Payment Submission — PHP 125.50 | KKC Food Bazaar');
assert.match(mail.html,/&lt;Customer &amp; Co&gt;/);
assert.match(mail.html,/Suriin ang Bayad/);
assert.match(mail.text,/Dec 5, 2026, 1:15 AM \(Manila time\)/);
assert.match(mail.html,/payments\?tab=submissions&amp;submission=/);
assert.doesNotMatch(mail.html,/signed|\/storage\/|<img|status_key/);
const secret='test-fixture-only-'.repeat(3);
const history=[];
const messageIDs=[];
let queued=[job];
let fail=true;
const worker=paymentMailer({
  secret,appUrl,claim:async () => queued.shift(),finish:async (...entry) => history.push(entry),cleanup:async () => {},
  send:async (email) => { messageIDs.push(email.messageId); if(fail) throw Error('Simulated SMTP failure'); },
});
const run=(token) => worker(new Request('http://local.test',{method:'POST',headers:{Authorization:'Bearer '+token}}));
assert.equal((await run('bad secret')).status,401);
assert.deepEqual(history,[]);
assert.deepEqual(await (await run(secret)).json(),{processed:1,smtpAccepted:0});
assert.deepEqual(history,[[job.id,job.claim,false]]);
queued=[{...job,claim:'claim-2'}];
fail=false;
assert.deepEqual(await (await run(secret)).json(),{processed:1,smtpAccepted:1});
assert.deepEqual(history.at(-1),[job.id,'claim-2',true]);
assert.equal(messageIDs[0],messageIDs[1]);
assert.deepEqual(await (await run(secret)).json(),{processed:0,smtpAccepted:0});
console.log('Passed: file bounds and signature checks, escaped email, private review link, protected worker, simulated SMTP failure and retry with a stable message ID.');
