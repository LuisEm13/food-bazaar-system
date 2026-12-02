import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

const { chromium } = await import(process.env.KKC_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.KKC_PLAYWRIGHT_MODULE).href : 'playwright-core');
const app = process.env.KKC_TEST_APP || 'http://127.0.0.1:4180';
const browser = await chromium.launch({ executablePath:process.env.KKC_CHROMIUM, headless:true });
const width = Number(process.env.KKC_UI_WIDTH || 1280);
const context = await browser.newContext({ viewport:{ width,height:900 }, isMobile:width < 600, hasTouch:width < 600 });
const stamp = '2022-11-03T00:00:00Z';
const profile = { id:randomUUID(),display_name:'Fixture Admin',account_email:'admin@example.test',
  email_confirmed_at:stamp,active:true,approval_status:'approved',role:'admin' };
const session = {
  user:{ ...profile,email:profile.account_email,aud:'authenticated',user_metadata:{},app_metadata:{} },
  access_token:Buffer.from('{"alg":"HS256"}').toString('base64url') + '.'
    + Buffer.from(JSON.stringify({ sub:profile.id,exp:Math.floor(Date.now()/1000)+3600 })).toString('base64url') + '.dGVzdA',
  refresh_token:'fixture',expires_at:Math.floor(Date.now()/1000)+3600,
};
const customer = { id:randomUUID(), name:'Alex Fixture', archived:false, created_at:stamp };
const event = { id:randomUUID(), name:'Bazaar · Nov 1, 2022', event_date:'2022-11-01', status:'completed', created_at:stamp };
const previous = { id:randomUUID(), customer_id:customer.id, bazaar_date:'2022-10-01', created_at:stamp,
  opening_balance:50,collected:0,balance:50,status:'unpaid' };
const balances = [previous];
const collections = [];
const calls = [];
const errors = [];
await context.addInitScript((fixture) => localStorage.setItem('sb-bazaar-test-auth-token',JSON.stringify(fixture)),session);
const page = await context.newPage();
page.on('pageerror',(error) => errors.push(error.message));
const headers = { 'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET, POST, OPTIONS' };
const report = { sales:0,collected:0,unpaid:0,expenses:0,profit:0,complete_cost:true };
await context.route('https://bazaar-test.supabase.co/**',async (route) => {
  const request = route.request();
  if (request.method() === 'OPTIONS') return route.fulfill({ status:204,headers });
  const key = new URL(request.url()).pathname.split('/').at(-1);
  const respond = (json) => route.fulfill({ json,headers });
  if (key === 'profiles') return respond(profile);
  if (key === 'user') return respond(session.user);
  if (key === 'system_settings') return respond({ id:true,system_name:'KKC Food Bazaar' });
  if (key === 'customers') return respond([customer]);
  if (key === 'bazaar_events') return respond([event]);
  if (key === 'bazaar_previous_receivables') return respond(balances);
  if (key === 'bazaar_previous_collections') return respond(collections);
  if (key === 'bazaar_financial_summary') return respond(report);
  if (key === 'bazaar_available_funds') return respond({ cash:0,gcash:70,available:70,movements:{ 'historical collections':{ cash:0,gcash:70,total:70 } } });
  if (key === 'save_previous_bazaar_balance') {
    const data = request.postDataJSON();
    calls.push({ key,data });
    balances.push({ id:data.p_id,customer_id:data.p_customer,event_id:data.p_event,bazaar_date:data.p_date,
      original_amount:Number(data.p_original),previously_paid:Number(data.p_previously_paid),opening_balance:data.p_opening,
      notes:data.p_notes,purchased_items:data.p_items,collected:0,balance:data.p_opening,status:'partial',created_at:stamp });
    return respond(data.p_id);
  }
  if (key === 'record_previous_bazaar_payment') {
    const data = request.postDataJSON();
    calls.push({ key,data });
    for (const entry of data.p_expected) {
      const balance = balances.find(({ id }) => id === entry.id);
      balance.balance -= entry.amount;
      balance.collected += entry.amount;
      balance.status = balance.balance ? 'partial' : 'paid';
      collections.push({ ...entry, id:randomUUID(), balance_id:entry.id, customer_id:balance.customer_id,
        event_id:balance.event_id, bazaar_date:balance.bazaar_date, method:data.p_method, paid_at:stamp });
    }
    return respond(data.p_request);
  }
  return respond([]);
});

try {
  await page.goto(app + '/payments');
  await page.getByRole('button',{ name:'Add Previous Balance' }).click();
  const add = page.getByRole('dialog',{ name:'Add Previous Balance' });
  await add.getByRole('combobox',{ name:'Customer name' }).fill('Al');
  await add.getByRole('option',{ name:'Alex Fixture' }).click();
  await add.getByLabel('Completed bazaar').selectOption(event.id);
  await add.getByLabel('Amount details').selectOption('detailed');
  await add.getByLabel('Original amount (PHP)').fill('100');
  await add.getByLabel('Previously paid (PHP)').fill('20');
  await add.getByText('₱80.00',{ exact:true }).waitFor();
  await add.getByLabel('Private notes (optional)').fill('Private archived note');
  await add.getByRole('button',{ name:'Save Previous Balance' }).click();
  await add.waitFor({ state:'hidden' });
  const created = calls[0].data;
  assert.deepEqual([created.p_customer,created.p_event,created.p_date,created.p_opening],[customer.id,event.id,event.event_date,80]);
  await page.getByRole('cell',{ name:'₱80.00',exact:true }).first().waitFor();
  await page.getByLabel('Balance source').selectOption('imported');
  assert.equal(await page.getByText('Recorded Bazaar Orders',{ exact:true }).count(),0);
  await page.getByRole('row').filter({ hasText:'Nov 1, 2022' }).getByRole('button',{ name:'Record Payment' }).click();
  const pay = page.getByRole('dialog',{ name:'Record Previous Balance Payment' });
  await pay.getByLabel('Apply payment to').selectOption('oldest');
  await pay.getByLabel('Amount (PHP)').fill('70');
  await pay.getByLabel('Payment method').selectOption('GCash');
  await pay.getByRole('cell',{ name:'₱50.00',exact:true }).waitFor();
  await pay.getByRole('cell',{ name:'₱20.00',exact:true }).waitFor();
  await pay.getByRole('button',{ name:'Confirm Payment' }).click();
  await pay.waitFor({ state:'hidden' });
  assert.equal(calls[1].data.p_method,'GCash');
  assert.deepEqual(calls[1].data.p_expected,[{ id:previous.id,amount:50 },{ id:created.p_id,amount:20 }]);
  await page.getByRole('row').filter({ hasText:'Nov 1, 2022' }).getByRole('button',{ name:'View Payment History' }).click();
  const history = page.getByRole('dialog',{ name:'Previous Balance Payment History' });
  await history.getByRole('cell',{ name:'GCash',exact:true }).waitFor();
  await history.getByText('Private archived note',{ exact:true }).waitFor();
  await page.goto(app + '/customers');
  await page.getByRole('row').filter({ hasText:customer.name }).getByRole('button',{ name:'View',exact:true }).click();
  const details = page.getByRole('dialog',{ name:customer.name });
  await details.getByText('Previous bazaar outstanding',{ exact:true }).waitFor();
  await details.getByRole('cell',{ name:'₱60.00',exact:true }).waitFor();
  await page.goto(app + '/bazaars');
  await page.getByRole('heading',{ name:'Imported Previous Balances' }).waitFor();
  await page.getByRole('heading',{ name:'Nov 1, 2022',exact:true }).waitFor();
  await page.goto(app + '/reports?tab=payments');
  await page.getByRole('cell',{ name:'Historical balance collection',exact:true }).first().waitFor();
  await page.getByRole('button',{ name:'Cash Flow Report',exact:true }).click();
  await page.getByRole('cell',{ name:'Historical balance collections',exact:true }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  assert.deepEqual(errors,[]);
  console.log('Passed: private balance entry, filters, allocation preview, payment history, Customers, Bazaar History, and reports at width ' + width + '.');
} finally {
  await browser.close();
}
