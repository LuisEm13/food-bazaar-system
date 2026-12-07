import { createHash } from 'node:crypto';

const path = '/api/payment-status';
const prefix = '__Secure-kkc-payment-';
const maxKeys = 48;
const lifetime = 90 * 24 * 60 * 60;
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const empty = { rows:[] };
const cookieName = (key) => prefix + createHash('sha256').update(key).digest('hex').slice(0,16);
const cookie = (name,value,age) => `${name}=${value}; Path=${path}; Max-Age=${age}; Secure; HttpOnly; SameSite=Strict`;

function savedReceipts(header = '') {
  return header.split(';').flatMap((part) => {
    const [name,value] = part.trim().split('=');
    if (!name.startsWith(prefix) || !value) return [];
    const [time,key] = value.split('.');
    if (!/^\d{13}$/.test(time) || !uuid.test(key ?? '') || name !== cookieName(key)) return [];
    return [{name,time:Number(time),key}];
  }).sort((a,b) => b.time-a.time);
}

async function readBody(request) {
  let body = request.body;
  if (body === undefined) {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += Buffer.byteLength(chunk);
      if (size>2048) throw new Error('Invalid request');
      chunks.push(chunk);
    }
    body = Buffer.concat(chunks).toString('utf8');
  }
  return typeof body === 'string' ? JSON.parse(body) : body;
}

export function createPaymentStatusHandler(env,fetcher = fetch) {
  async function rpc(name,input) {
    const response = await fetcher(new URL('/rest/v1/rpc/'+name,env.VITE_SUPABASE_URL),{
      method:'POST', headers:{ apikey:env.VITE_SUPABASE_PUBLISHABLE_KEY,'Content-Type':'application/json' },
      body:JSON.stringify(input),cache:'no-store',signal:AbortSignal.timeout(7000),
    });
    return { status:response.status, data:await response.json() };
  }

  return async (request,response) => {
    function reply(status,body) {
      response.statusCode = status;
      response.end(JSON.stringify(body));
    }
    response.setHeader('Content-Type','application/json; charset=utf-8');
    response.setHeader('Cache-Control','private, no-store');
    response.setHeader('X-Content-Type-Options','nosniff');
    const {origin,host,'sec-fetch-site':site,'content-type':type} = request.headers;
    if (request.method !== 'POST') return reply(405,{error:'Use POST.'});
    if ((origin && origin !== 'https://'+host && origin !== 'http://'+host) || (site && site !== 'same-origin' && site !== 'none')) {
      return reply(403,{error:'Unauthorized.'});
    }
    if (!type?.startsWith('application/json')) return reply(400,{error:'Invalid payment status request.'});
    let input;
    try { input = await readBody(request); }
    catch { return reply(400,{error:'Invalid payment status request.'}); }
    const receipts = savedReceipts(request.headers.cookie);
    try {
      if (typeof input?.key === 'string' && uuid.test(input.key)) {
        const key = input.key.toLowerCase();
        const {status,data} = await rpc('gcash_payment_status',{p_key:key});
        if (data?.error) return reply(status>=400 ? status : 400,{error:data.error});
        if (status!==200 || !data?.created_at) return reply(404,{error:'The payment status link is invalid or expired.'});
        const age = Math.floor((Date.parse(data.created_at)+lifetime*1000-Date.now())/1000);
        if (!(age>0)) return reply(404,{error:'The payment status link is invalid or expired.'});
        const name = cookieName(key);
        const excess = receipts.filter((entry) => entry.name!==name).slice(maxKeys-1);
        response.setHeader('Set-Cookie',[
          cookie(name,`${Date.now()}.${key}`,Math.min(age,lifetime)),
          ...excess.map((entry) => cookie(entry.name,'',0)),
        ]);
        return reply(200,{saved:true});
      }
      if (typeof input?.selection !== 'string' || !uuid.test(input.selection)) {
        return reply(400,{error:'Invalid payment status request.'});
      }
      if (!receipts.length) return reply(200,empty);
      const {status,data} = await rpc('get_customer_payment_submissions',{
        p_selection:input.selection,p_keys:receipts.slice(0,maxKeys).map(({key}) => key),
      });
      if (status===200 && Array.isArray(data?.rows)) return reply(200,{rows:data.rows});
    } catch { /* Keep upstream response details private. */ }
    return reply(503,{error:'Payment status could not be loaded. Try refreshing your balance.'});
  };
}

export default createPaymentStatusHandler(process.env);
