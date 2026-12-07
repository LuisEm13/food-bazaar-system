import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { imageType } from '../supabase/functions/gcash-payments/images.mjs';
import { createPaymentStatusHandler } from '../api/payment-status.mjs';

const {chromium}=await import(process.env.KKC_PLAYWRIGHT_MODULE ? pathToFileURL(process.env.KKC_PLAYWRIGHT_MODULE).href : 'playwright-core');
const browser=await chromium.launch({executablePath:process.env.KKC_CHROMIUM,headless:true});
const app=process.env.KKC_TEST_APP || 'http://127.0.0.1:4180';
const width=Number(process.env.KKC_UI_WIDTH || 390);
const context=await browser.newContext({viewport:{width,height:850},isMobile:width<600,hasTouch:width<600,acceptDownloads:true});
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XcqsAAAAASUVORK5CYII=','base64');
const imageUrl='https://bazaar-test.supabase.co/protected-fixture.png';
const fixture={
  name:'GCash Fixture',selection:randomUUID(),token:randomUUID(),id:randomUUID(),status_key:randomUUID(),
  code:'abcdef123456abcdef123456',status:'pending',amount:65,created_at:new Date().toISOString(),
};
const profile={id:randomUUID(),email:'admin@example.test',account_email:'admin@example.test',display_name:'Fixture Admin',
  approval_status:'approved',role:'admin',active:true,aud:'authenticated',user_metadata:{},app_metadata:{},email_confirmed_at:fixture.created_at};
const stamp=Math.floor(Date.now()/1000)+3600;
const session={user:{...profile,role:'authenticated'},refresh_token:'fixture',expires_at:stamp,expires_in:3600,token_type:'bearer',access_token:
  Buffer.from('{"alg":"HS256"}').toString('base64url')+'.'+Buffer.from(JSON.stringify({sub:profile.id,exp:stamp})).toString('base64url')+'.dGVzdA'};
const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'};
const plan=[{id:randomUUID(),kind:'previous',date:'2026-11-29',balance:50,amount:50},{id:randomUUID(),kind:'order',date:'2026-12-05',balance:80,amount:15}];
const calls=[];
const errors=[];
let enabled=true, paid=false, admin=false, deleted=false, submitted=false, status='pending';
let settings={enabled:true,account_name:'Authorized Fixture',qr_path:'qr.png',instructions:'Use the official QR.',email_enabled:true,recipient:'fixture@example.test'};

await context.addInitScript(() => localStorage.setItem('kkc-language','en'));
const handler=createPaymentStatusHandler({VITE_SUPABASE_URL:'https://bazaar-test.supabase.co',VITE_SUPABASE_PUBLISHABLE_KEY:'test'},async (url,options) => {
  const input=JSON.parse(options.body);
  if (url.pathname.endsWith('/gcash_payment_status')) return Response.json(submitted && input.p_key===fixture.status_key ? {created_at:fixture.created_at,status} : null);
  const rows=submitted && input.p_selection===fixture.selection && input.p_keys.includes(fixture.status_key) ? [{
    method:'GCash',status,amount:fixture.amount,submitted_at:fixture.created_at,
    confirmed_at:status==='approved'?fixture.created_at:null,rejection_reason:status==='rejected'?'unreadable':null,
  }] : [];
  return Response.json({rows});
});
await context.route('**/api/payment-status',async (route) => {
  const req=route.request();
  const responseHeaders={};
  const response={setHeader:(name,value) => { responseHeaders[name]=Array.isArray(value)?value[0]:value; },end:(body) => { response.body=body; }};
  await handler({method:req.method(),headers:{...await req.allHeaders(),host:new URL(req.url()).host},body:req.postDataJSON()},response);
  await route.fulfill({status:response.statusCode,headers:responseHeaders,body:response.body});
});
await context.route('https://bazaar-test.supabase.co/**',async (route) => {
  const request=route.request();
  const path=new URL(request.url()).pathname;
  const endpoint=path.split('/').at(-1);
  const send=(json,status=200) => route.fulfill({json,status,headers});
  if (request.method()==='OPTIONS') return route.fulfill({status:204,headers});
  if (request.url()===imageUrl) return route.fulfill({contentType:'image/png',body:png,headers});
  if (endpoint==='gcash-payments') {
    const action=request.headers()['x-gcash-action'];
    calls.push({action,headers:request.headers()});
    if (action==='qr') return route.fulfill({contentType:'image/png',body:png,headers});
    if (action==='proof') { submitted=true; return send({id:fixture.id,status_key:fixture.status_key}); }
    if (!admin || request.headers().authorization!=='Bearer '+session.access_token) return send({error:'Unauthorized.'},403);
    if (action==='admin-upload-qr') return send({path:'replacement.png'});
    return send({url:imageUrl});
  }
  if (endpoint==='token') return send(session);
  if (endpoint==='user') return send(profile);
  if (endpoint==='profiles') return send(profile);
  if (endpoint==='system_settings') return send({id:true,system_name:'KKC Food Bazaar'});
  if (!path.includes('/rpc/')) return send([]);
  const input=request.postDataJSON();
  calls.push({action:endpoint,input});
  if (endpoint==='search_customer_balances') return send({matches:[{name:fixture.name,selection:fixture.selection}]});
  if (endpoint==='get_customer_balance') return send({name:fixture.name,total:130,paid:paid?130:0,balance:paid?0:130,status:paid?'paid':'unpaid',events:[],payments:[]});
  if (endpoint==='gcash_payment_enabled') return send(enabled);
  if (endpoint==='open_gcash_payment') {
    assert.deepEqual(input,{p_selection:fixture.selection});
    return send(enabled ? {token:fixture.token,outstanding:130,account_name:'Authorized Fixture',instructions:''}
      : {error:'Online GCash payments are unavailable.'});
  }
  if (endpoint==='get_gcash_payment_settings') return send(settings);
  if (endpoint==='save_gcash_payment_settings') {
    settings={...settings,...input.p_settings};
    return send(settings);
  }
  if (endpoint==='list_gcash_submissions') return send({pending:!deleted && status==='pending'?1:0,rows:deleted ? [] : [
    {id:fixture.id,name:fixture.name,amount:65,status,dates:['2026-11-29','2026-12-05'],created_at:fixture.created_at,outstanding:130},
  ]});
  if (endpoint==='get_gcash_submission') return send(deleted ? null : {...fixture,status,original_plan:plan,
    outstanding_at_submission:130,notification_status:'sent',plan:{outstanding:130,applied:65,allocations:plan}});
  if (endpoint==='review_gcash_payment') {
    status='approved';
    return send(null);
  }
  if (endpoint==='delete_gcash_submission') {
    assert.deepEqual(input,{p_id:fixture.id,p_expected_status:'approved'});
    deleted=true;
    return send(null);
  }
  return send([]);
});

try {
  const crossOrigin=await context.request.post(app+'/api/payment-status',{
    headers:{Origin:'https://untrusted.example'},data:{key:fixture.status_key},
  });
  assert.equal(crossOrigin.status(),403);
  const page=await context.newPage();
  await page.clock.install();
  page.on('pageerror',(error) => errors.push(error.message));
  await page.goto(app+'/check-balance');
  await page.getByRole('button',{name:'Pumasok'}).click();
  await page.getByLabel('Pangalan Mo').fill('GCash');
  await page.getByRole('button',{name:fixture.name,exact:true}).click();
  const pay=page.getByRole('button',{name:'Magbayad Dito',exact:true});
  await pay.waitFor();
  const history=page.getByRole('region',{name:'Status ng mga Isinumiteng Bayad'});
  assert.equal(await history.count(),0);
  await pay.click();
  let dialog=page.getByRole('dialog');
  await dialog.getByRole('img',{name:'Opisyal na GCash QR Code'}).waitFor();
  assert.equal(await dialog.locator('[name=code]').count(),0);
  assert.equal(await dialog.getByRole('checkbox').count(),0);
  assert.equal(await dialog.locator('[name=amount]').inputValue(),'130');
  await dialog.getByText('Mag-upload ng Screenshot',{exact:true}).waitFor();
  const download=page.waitForEvent('download');
  await dialog.getByRole('link',{name:'I-save ang QR Code'}).click();
  assert.equal((await download).suggestedFilename(),'KKC-GCash-QR.png');
  const proofs=await page.evaluate(() => {
    const canvas=document.createElement('canvas');
    canvas.width=10; canvas.height=10;
    canvas.getContext('2d').fillRect(0,0,10,10);
    return ['image/jpeg','image/png','image/webp'].map((type) => ({type,data:canvas.toDataURL(type).split(',')[1]}));
  });
  proofs.forEach(({type,data}) => assert.equal(imageType(Buffer.from(data,'base64')).mime,type));
  const file=dialog.locator('[type=file]');
  await file.setInputFiles({name:'invalid.svg',mimeType:'image/svg+xml',buffer:Buffer.from('<svg/>')});
  await dialog.getByRole('alert').getByText(/Pumili ng JPG/).waitFor();
  await file.setInputFiles({name:'too-large.png',mimeType:'image/png',buffer:Buffer.alloc(5*1024*1024+1)});
  await dialog.getByRole('alert').getByText(/hanggang 5 MB/).waitFor();
  await file.setInputFiles({name:'first.png',mimeType:'image/png',buffer:png});
  await dialog.getByRole('img',{name:'Preview ng Screenshot ng Bayad'}).waitFor();
  await dialog.getByRole('button',{name:'Alisin ang Screenshot',exact:true}).click();
  await dialog.getByRole('img',{name:'Preview ng Screenshot ng Bayad'}).waitFor({state:'hidden'});
  await file.setInputFiles({name:'replacement.webp',mimeType:'image/webp',buffer:Buffer.from(proofs[2].data,'base64')});
  await dialog.locator('[name=amount]').fill('65');
  await dialog.getByRole('button',{name:'Isumite ang Bayad'}).click();
  await page.getByText('Natanggap na namin ang patunay ng iyong bayad.',{exact:false}).waitFor();
  await dialog.waitFor({state:'hidden'});
  await history.getByText('Sinusuri pa ang Bayad',{exact:true}).waitFor();
  assert.equal(await page.getByLabel('Pangalan Mo').inputValue(),fixture.name);
  assert.equal(await page.locator('input[name=status]').count(),0);
  assert.equal(await history.getByText(fixture.id,{exact:true}).count(),0);
  assert.equal(await page.evaluate(() => document.cookie.includes('kkc-payment')),false);
  assert.equal((await context.cookies()).some((cookie) => cookie.httpOnly && cookie.secure && cookie.path==='/api/payment-status'),true);
  assert.deepEqual(await page.evaluate(async (selection) => {
    const response=await fetch('/api/payment-status',{method:'POST',credentials:'omit',headers:{'Content-Type':'application/json'},body:JSON.stringify({selection})});
    return response.json();
  },fixture.selection),{rows:[]});
  const upload=calls.find((call) => call.action==='proof');
  assert.equal(upload.headers['x-gcash-amount'],'65');
  assert.equal(upload.headers['x-gcash-token'],fixture.token);
  assert.equal(upload.headers.authorization,undefined);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth<=innerWidth),true);

  await page.goto(app+'/check-balance#payment_status='+fixture.status_key);
  await page.waitForURL(app+'/check-balance');
  await page.getByLabel('Pangalan Mo').fill('GCash');
  await page.getByRole('button',{name:fixture.name,exact:true}).click();
  await history.getByText('Sinusuri pa ang Bayad',{exact:true}).waitFor();
  await history.getByText('Sinusuri pa ang Bayad',{exact:true}).waitFor();
  status='rejected';
  await page.clock.fastForward(45000);
  await history.getByText('Hindi Nakumpirma ang Bayad',{exact:true}).waitFor();
  await history.getByText('Malabo o kulang ang screenshot ng bayad.',{exact:true}).waitFor();
  status='pending';
  await page.goto(app+'/check-balance#gcash_code='+fixture.code);
  await page.getByLabel('Pangalan Mo').fill('GCash');
  await page.getByRole('button',{name:fixture.name,exact:true}).click();
  enabled=false;
  await pay.click();
  await page.getByText('Hindi pa available ang online na bayad sa GCash.').waitFor();
  enabled=true;
  await dialog.getByRole('button',{name:'Subukan Ulit'}).click();
  await dialog.getByRole('img',{name:'Opisyal na GCash QR Code'}).waitFor();
  await page.keyboard.press('Escape');
  status='approved';
  paid=true;
  await page.getByRole('button',{name:'I-refresh ang Utang'}).click();
  await page.getByText('Wala ka nang natitirang utang.',{exact:false}).waitFor();
  assert.equal(await pay.count(),0);
  await history.getByText('Kumpirmado na ang Bayad',{exact:true}).waitFor();
  await history.getByText(/Petsa ng Pagkumpirma/).waitFor();

  status='pending';
  const review='/payments?tab=submissions&submission='+fixture.id;
  await page.goto(app+review);
  await page.waitForURL(app+'/login');
  assert.equal(calls.filter(({action}) => action==='get_gcash_submission').length,0);
  admin=true;
  await page.getByLabel('Email address').fill(profile.email);
  await page.locator('[name=password]').fill('fixture-password');
  await page.getByRole('button',{name:'Mag-login',exact:true}).click();
  try { await page.waitForURL(app+review,{timeout:10000}); }
  catch (error) { throw new Error('Admin sign-in returned '+page.url()+' · '+await page.locator('main').innerText(),{cause:error}); }
  dialog=page.getByRole('dialog',{name:'Payment Submission Details'});
  await dialog.getByText(fixture.name,{exact:true}).waitFor();
  assert.equal(calls.some(({action}) => action==='admin-proof'),false);
  await dialog.getByRole('button',{name:'View Screenshot',exact:true}).click();
  await dialog.getByRole('img',{name:'Payment screenshot',exact:true}).waitFor();
  await dialog.getByRole('button',{name:'Confirm Payment',exact:true}).click();
  const confirm=page.getByRole('dialog',{name:'Confirm Payment'});
  await confirm.getByRole('checkbox').check();
  await confirm.getByRole('button',{name:'Preview payment allocation'}).click();
  await confirm.getByText('Expected remaining balance',{exact:true}).waitFor();
  await confirm.getByRole('button',{name:'Confirm Payment',exact:true}).click();
  await dialog.getByText('Payment Confirmed',{exact:true}).waitFor();
  assert.deepEqual(calls.find(({action}) => action==='review_gcash_payment').input.p_expected,plan);
  await dialog.getByRole('button',{name:'Delete Submission',exact:true}).click();
  const deletion=page.getByRole('dialog',{name:'Delete Submission'});
  await deletion.getByText(/confirmed payment will remain credited/).waitFor();
  await deletion.getByRole('button',{name:'Cancel',exact:true}).click();
  assert.equal(deleted,false);
  await dialog.getByRole('button',{name:'Close dialog'}).click();
  await page.getByRole('button',{name:fixture.name,exact:true}).click();
  await page.getByRole('button',{name:'Delete Submission',exact:true}).click();
  await deletion.getByRole('button',{name:'Delete Submission',exact:true}).click();
  await page.getByText('No payment submissions found',{exact:true}).waitFor();
  assert.equal(deleted,true);
  await page.goto(app+'/settings');
  await page.getByRole('button',{name:'Payment Settings',exact:true}).click();
  await page.getByRole('button',{name:'Preview QR Code',exact:true}).click();
  await page.getByRole('img',{name:'Official GCash QR code'}).waitFor();
  await page.getByRole('button',{name:'Edit',exact:true}).click();
  const form=page.getByRole('dialog',{name:'Payment Settings'});
  await form.locator('[name=qr]').setInputFiles({name:'new.png',mimeType:'image/png',buffer:png});
  await form.getByLabel('Notification recipient').fill('new@example.test');
  await form.getByRole('button',{name:'Save',exact:true}).click();
  await form.waitFor({state:'hidden'});
  assert.deepEqual([settings.qr_path,settings.recipient],['replacement.png','new@example.test']);
  assert.deepEqual(errors,[]);
  console.log('Passed: public QR, screenshot validation, payment status, admin review, deletion with confirmation, and settings at width '+width+'.');
} finally {
  await browser.close();
}
