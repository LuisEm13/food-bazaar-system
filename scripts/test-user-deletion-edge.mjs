import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { deleteAccount } from '../supabase/functions/manage-bazaar-users/delete-account.mjs';

const id = randomUUID();
const actorId = randomUUID();
const calls = [];
const reply = (body,status=200) => ({ body,status });
async function attempt({ authorization='authorized', denied, authError, verified, verificationError, target=id } = {}) {
  calls.length = 0;
  return deleteAccount({
    id:target,actorId,reply,
    caller:{ rpc:async (...args) => { calls.push(args); return { data:authorization,error:denied }; } },
    service:{
      auth:{ admin:{ deleteUser:async (...args) => { calls.push(args); return { error:authError }; } } },
      rpc:async (...args) => { calls.push(args); return { data:verified,error:verificationError }; },
    },
  });
}

assert.equal((await attempt({ target:actorId })).status,403);
assert.equal(calls.length,0);
assert.equal((await attempt({ denied:{ code:'42501',message:'Protected account' } })).status,403);
assert.equal(calls.length,1);
assert.equal((await attempt({ denied:{ code:'PT409',message:'Transfer files' } })).body.error,'Transfer files');
const result = { id,deleted:true,profile_retained:false };
assert.deepEqual(await attempt({ verified:result }),{ body:result,status:200 });
assert.deepEqual(calls,[['authorize_bazaar_user_deletion',{ p_id:id }],[id,false],['verified_bazaar_user_deletion',{ p_id:id }]]);
assert.equal((await attempt({ verified:{ id } })).status,503);
assert.equal((await attempt({ authError:{ code:'unexpected_failure',status:500 } })).status,409);
assert.equal((await attempt({ authError:{ code:'user_not_found',status:404 },verified:result })).status,200);
assert.deepEqual(await attempt({ authorization:'complete',verified:result }),{ body:result,status:200 });
assert.equal(calls.length,2);
assert.equal((await attempt({ authorization:'complete',verificationError:{ code:'offline' } })).status,503);
console.log('Passed: Edge Function hard-delete arguments, permission errors, verified receipts, and idempotent retry.');
