import { createClient } from 'npm:@supabase/supabase-js@2';
import { readImage } from './images.mjs';

const url = Deno.env.get('SUPABASE_URL')!;
const key = Deno.env.get('SUPABASE_ANON_KEY')!;
const service = createClient(url,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{ auth:{ persistSession:false,autoRefreshToken:false } });
const auth = { persistSession:false,autoRefreshToken:false };
const configuredApp = Deno.env.get('BAZAAR_APP_URL') || Deno.env.get('APP_URL') || '';
const allowedOrigin = configuredApp ? new URL(configuredApp).origin : '';
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const expectedErrors = [
  'The payment session expired. Open the payment form again.',
  'Too many requests. Please wait a minute and try again.',
  'Too many payment submissions. Check the status of your previous submissions.',
  'The payment amount exceeds the current outstanding balance.',
  'Enter a valid payment amount.',
  'This submission request was already used.',
  'Choose a valid JPG, PNG, or WebP image up to 5 MB.',
];

Deno.serve(async (request) => {
  const origin = request.headers.get('Origin');
  const headers = {
    'Access-Control-Allow-Origin':allowedOrigin,
    'Access-Control-Allow-Headers':'apikey, authorization, content-type, x-gcash-action, x-gcash-token, x-gcash-request, x-gcash-amount, x-gcash-submission',
    'Access-Control-Allow-Methods':'POST, OPTIONS',
    'Cache-Control':'private, no-store',
    'Vary':'Origin',
  };
  const reply = (body:unknown,status=200) => Response.json(body,{ status,headers });
  if (origin && origin!==allowedOrigin) return reply({ error:'Unauthorized.' },403);
  if (request.method==='OPTIONS') return new Response(null,{ status:204,headers });
  if (request.method!=='POST') return reply({ error:'Use POST.' },405);
  const action = request.headers.get('x-gcash-action');
  let stage = '';
  try {
    if (action==='proof' || action==='qr') {
      const token=request.headers.get('x-gcash-token') ?? '';
      if (!uuid.test(token)) return reply({error:expectedErrors[0]},401);
      const submission = request.headers.get('x-gcash-request') ?? '';
      const amount = request.headers.get('x-gcash-amount') ?? '';
      if (action==='proof' && (!uuid.test(submission) || !/^\d{1,14}(\.\d{1,2})?$/.test(amount))) return reply({error:expectedErrors[4]},400);
      const {data:path,error:gateError}=await service.rpc('gcash_upload_gate',{
        p_token:token,p_ip:request.headers.get('cf-connecting-ip'),p_upload:action==='proof',
      });
      if (gateError) throw gateError;
      if (action==='qr') {
        const {data,error}=await service.storage.from('payment-qr').download(path);
        if (error || !data) return reply({error:'Online GCash payments are unavailable.'},404);
        return new Response(data,{ headers:{...headers,'Content-Type':data.type,'X-Content-Type-Options':'nosniff'} });
      }
      const {bytes,mime,ext}=await readImage(request);
      stage=crypto.randomUUID()+'.'+ext;
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
      const {error:uploadError}=await service.storage.from('payment-proofs').upload(stage,bytes,{ contentType:mime,upsert:false,cacheControl:'0' });
      if (uploadError) throw uploadError;
      const {data,error}=await service.rpc('submit_gcash_proof',{p_token:token,p_request:submission,p_amount:amount,p_path:stage,p_hash:hash});
      // Unknown write results are cleaned up by the worker after checking committed submissions.
      if (error) {
        if (error.code==='P0001') await service.storage.from('payment-proofs').remove([stage]);
        throw error;
      }
      if (!data.used_upload) await service.storage.from('payment-proofs').remove([stage]);
      return reply({id:data.id,status_key:data.status_key});
    }
    if (!['admin-qr','admin-upload-qr','admin-proof'].includes(action ?? '')) return reply({ error:'Unsupported action.' },400);
    const authorization=request.headers.get('Authorization') ?? '';
    if (!authorization.startsWith('Bearer ')) return reply({ error:'Unauthorized.' },401);
    const caller=createClient(url,key,{auth,global:{headers:{Authorization:authorization}}});
    const {data:settings,error:roleError}=await caller.rpc('get_gcash_payment_settings');
    if (roleError) return reply({ error:'Administrator access is required.' },403);
    if (action==='admin-upload-qr') {
      const {bytes,mime,ext}=await readImage(request);
      const path=crypto.randomUUID()+'.'+ext;
      const {error}=await service.storage.from('payment-qr').upload(path,bytes,{contentType:mime,upsert:false,cacheControl:'0'});
      if (error) throw error;
      return reply({path});
    }
    let path=settings.qr_path;
    if (action==='admin-proof') {
      const id=request.headers.get('x-gcash-submission') ?? '';
      if (!uuid.test(id)) return reply({error:'Invalid submission.'},400);
      const {data,error}=await caller.rpc('get_gcash_submission',{p_id:id});
      if (error || !data) return reply({error:'The payment submission is unavailable.'},404);
      path=data.proof_path;
    }
    if (!path) return reply({error:'No image is configured.'},404);
    const {data,error}=await service.storage.from(action==='admin-proof'?'payment-proofs':'payment-qr').createSignedUrl(path,60);
    if (error) throw error;
    return reply({url:data.signedUrl});
  } catch (error) {
    const message=(error as {message?:string})?.message ?? '';
    if (expectedErrors.includes(message)) return reply({error:message},message.startsWith('Too many')?429:400);
    console.error('GCash operation failed',action);
    return reply({error:'The payment service is unavailable. Please try again.'},503);
  }
});
