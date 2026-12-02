import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registrationMailer, renderRegistrationEmail } from '../supabase/functions/registration-mailer/worker.mjs';

const config = { appUrl:'https://example.test/food-bazaar-system', adminEmail:'owner@example.test' };
const secret = 'test-secret-with-at-least-thirty-two-characters';
const request = (method='POST',token=secret) => new Request('https://edge.example.test/registration-mailer',{
  method, headers:{ Authorization:'Bearer ' + token },
});
const jobs = ['request','approved','rejected'].map((kind,index) => ({
  id:String(index),claim_id:'lease-'+index,kind,
  name:'Applicant <Example>',email:'applicant@example.test',created_at:'2026-12-01T04:15:00Z',reason:'<Private note>',
}));
const claims = [];
const sent = [];
const finished = [];
const handler = registrationMailer({
  secret,config,
  verify:async () => true,
  verifyConnection:async () => true,
  deliveryConfigured:true,
  claim:async (adminEmail,hash) => {
    claims.push({ adminEmail,hash });
    return jobs.shift();
  },
  finish:async (...args) => finished.push(args),
  send:async (message) => {
    sent.push(message);
    if (message.subject.includes('Registration Update')) throw new Error('Simulated SMTP refusal');
  },
});

assert.equal((await handler(request('GET'))).status,405);
assert.equal((await handler(request('POST','bad-secret'))).status,401);
const preflight = await handler(new Request(request(),{ headers:{ Authorization:'Bearer ' + secret,'x-registration-worker':'verify-smtp' } }));
assert.equal(preflight.status,200);
assert.equal((await preflight.json()).smtpReady,true);
const connection = await handler(new Request(request(),{ headers:{ Authorization:'Bearer ' + secret,'x-registration-worker':'verify-connection' } }));
assert.deepEqual(await connection.json(),{ smtpReachable:true });
const unconfigured = registrationMailer({ secret,config,deliveryConfigured:false });
assert.equal((await unconfigured(request())).status,503);
const deliveries = [];
const deliveryCheck = registrationMailer({ secret,config,deliveryConfigured:true,
  send:async (message) => deliveries.push(message.to) });
const deliveryRequest = await deliveryCheck(new Request(request(),{ headers:{
  Authorization:'Bearer ' + secret,'x-registration-worker':'test-delivery',
} }));
assert.deepEqual(await deliveryRequest.json(),{ smtpAccepted:true });
assert.deepEqual(deliveries,[config.adminEmail]);
assert.equal(claims.length,0);
const response = await handler(request());
assert.equal(response.status,200);
assert.deepEqual(await response.json(),{ processed:3 });
assert.deepEqual(finished,[['0','lease-0',true],['1','lease-1',true],['2','lease-2',false]]);
assert.equal(sent[0].to,config.adminEmail);
assert.match(sent[0].subject,/^New Account Approval Request/);
assert.match(sent[0].html,/Approve Account/);
assert.match(sent[0].html,/Reject Request/);
assert.match(sent[0].html,/Applicant &lt;Example&gt;/);
assert.doesNotMatch(sent[0].html,/Applicant <Example>/);
const links = sent[0].text.match(/https:\/\/[^\s]+/g).map((url) => new URL(url));
assert.equal(links.length,2);
assert.ok(links.every((link) => link.pathname==='/food-bazaar-system/account-approval' && !link.search));
const actions = links.map((link) => new URLSearchParams(link.hash.slice(1)));
assert.deepEqual(actions.map((action) => action.get('action')),['approve','reject']);
const token = actions[0].get('token');
assert.match(token,/^[a-f0-9]{64}$/);
assert.equal(actions[1].get('token'),token);
assert.equal(claims[0].hash,createHash('sha256').update(token).digest('hex'));
assert.notEqual(claims[0].hash,token);
assert.ok(claims.every((claim) => claim.adminEmail===config.adminEmail));
assert.equal(sent[1].to,'applicant@example.test');
assert.match(sent[1].text,/https:\/\/example\.test\/food-bazaar-system\/login/);
assert.match(sent[2].html,/&lt;Private note&gt;/);
assert.doesNotMatch(sent[2].html,/<Private note>/);
const root = renderRegistrationEmail({
  kind:'approved',name:'Test',email:'test@example.test',created_at:'2026-12-01T04:15:00Z',
},{ ...config,appUrl:'https://example.test' });
assert.match(root.text,/https:\/\/example\.test\/login/);
console.log('Passed: worker authentication, rendered mail links, HTML escaping, hash-only claims, notifications, and SMTP failure handling.');
