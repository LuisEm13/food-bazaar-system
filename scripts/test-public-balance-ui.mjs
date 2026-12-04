import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.KKC_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.KKC_PLAYWRIGHT_MODULE).href : 'playwright-core');
const app = process.env.KKC_TEST_APP || 'http://127.0.0.1:4180';
const browser = await chromium.launch({ executablePath:process.env.KKC_CHROMIUM, headless:true });
const width = Number(process.env.KKC_UI_WIDTH || 390);
const context = await browser.newContext({ viewport:{ width,height:850 }, isMobile:width < 600, hasTouch:width < 600 });
await context.addInitScript(() => localStorage.setItem('kkc-language','en'));
const page = await context.newPage();
const calls = [];
const errors = [];
const publicHeaders = { 'access-control-allow-origin':'*', 'access-control-allow-headers':'apikey, content-type' };
const first = { name:'Alex Fixture',selection:'fixture-1',name_number:1 };
const second = { name:'Alex Fixture',selection:'fixture-2',name_number:2 };
const paidEvent = { event_date:'2025-11-12',total:50,paid:50,balance:0,status:'paid',
  items:[{ product_name:'Pancit',quantity:1,unit_price:50,subtotal:50 }] };
const unpaidEvent = { event_date:'2025-10-08',total:100,paid:0,balance:100,status:'unpaid',
  items:[{ product_name:'Fries',quantity:2,unit_price:50,subtotal:100 }] };
const payments = [{ paid_at:'2025-11-12T13:00:00+08:00',event_date:paidEvent.event_date,amount:50,method:'GCash' }];
const previous = { event_date:'2025-09-08',original_amount:60,opening_balance:40,previously_paid:20,collected:10,balance:30,status:'partial',items:'Pancit tray' };
const previousPayment = { paid_at:'2025-12-12T13:00:00+08:00',event_date:previous.event_date,amount:10,method:'Cash',historical:true };
let refreshed = false;
page.on('pageerror',(error) => errors.push(error.message));
await context.route('https://bazaar-test.supabase.co/**',async (route) => {
  const request = route.request();
  if (request.method() === 'OPTIONS') {
    return route.fulfill({ status:204,headers:{ ...publicHeaders,'access-control-allow-methods':'POST' } });
  }
  const endpoint = new URL(request.url()).pathname.split('/').at(-1);
  const body = request.postDataJSON();
  calls.push({ endpoint,body,method:request.method(),authorization:request.headers().authorization });
  if (endpoint === 'search_customer_balances') {
    return route.fulfill({ headers:publicHeaders,json:{ matches:['a','alex'].includes(body.p_name.toLowerCase()) ? [first,second] : [] } });
  }
  if (endpoint === 'get_customer_balance') {
    const paid = body.p_selection === second.selection;
    if (paid) return route.fulfill({ headers:publicHeaders,json:{ name:second.name,total:50,paid:50,balance:0,status:'paid',events:[paidEvent],payments } });
    if (refreshed) return route.fulfill({ headers:publicHeaders,json:{ name:first.name,total:150,paid:150,balance:0,status:'paid',
      events:[paidEvent,{ ...unpaidEvent,paid:100,balance:0,status:'paid' }],
      previous_balances:[{ ...previous,collected:40,balance:0,status:'paid' }],payments:[...payments,previousPayment] } });
    return route.fulfill({ headers:publicHeaders,json:{ name:first.name,total:150,paid:50,balance:130,status:'partial',
      events:[paidEvent,unpaidEvent],previous_balances:[previous],payments:[...payments,previousPayment] } });
  }
  return route.fulfill({ status:403,headers:publicHeaders,json:{ error:'Protected' } });
});

try {
  await page.goto(app + '/login');
  await page.getByText('Para sa mga Customer',{ exact:true }).waitFor();
  await page.getByRole('link',{ name:'Tingnan ang Utang Ko' }).click();
  assert.equal(new URL(page.url()).pathname,'/check-balance');
  const name = page.getByLabel('Pangalan Mo');
  const enter = page.getByRole('button',{ name:'Pumasok',exact:true });
  await page.getByRole('heading',{ name:'Maligayang pagdating sa KKC Food Bazaar',exact:true }).waitFor();
  assert.equal(await page.getByRole('link',{ name:'Bumalik sa Login',exact:true }).count(),0);
  assert.equal(await name.count(),0);
  assert.equal(calls.length,0);
  await enter.focus();
  await page.keyboard.press('Enter');
  const checkerTitle = page.getByRole('heading',{ name:'Tingnan ang Iyong Utang' });
  await checkerTitle.waitFor();
  assert.equal(await checkerTitle.evaluate((heading) => document.activeElement === heading),true);
  await name.fill('a');
  await page.getByRole('status').filter({ hasText:'Hinahanap ang customer' }).waitFor();
  const suggestions = page.getByRole('list',{ name:'Mga Nahanap na Customer' });
  await suggestions.getByRole('button',{ name:'Alex Fixture Record 1' }).click();
  assert.deepEqual(calls[0]?.body,{ p_name:'a' });
  const summary = page.getByRole('region',{ name:'Alex Fixture' });
  await summary.getByText('May Kulang na Bayad').waitFor();
  await summary.getByText('₱130.00',{ exact:true }).waitFor();
  const previousHistory = page.getByRole('region',{ name:'Mga Utang sa Dating Bazaar' });
  await previousHistory.getByText('Pancit tray',{ exact:true }).waitFor();
  await previousHistory.getByText('₱60.00',{ exact:true }).waitFor();
  await previousHistory.getByText('₱30.00',{ exact:true }).waitFor();
  await page.getByRole('cell',{ name:/dating utang/ }).waitFor();
  await page.getByRole('cell',{ name:'GCash' }).waitFor();
  await page.getByLabel('I-filter ang mga Bazaar').selectOption('outstanding');
  const purchaseHistory = page.getByRole('region',{ name:'Talaan ng mga Binili' });
  await purchaseHistory.getByText('Hindi pa Bayad',{ exact:true }).waitFor();
  await purchaseHistory.getByRole('cell',{ name:'Fries' }).waitFor();
  assert.equal(await purchaseHistory.getByRole('cell',{ name:'Pancit' }).count(),0);
  await purchaseHistory.locator('summary').click();
  await purchaseHistory.getByRole('cell',{ name:'Fries' }).waitFor({ state:'hidden' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
  refreshed = true;
  await page.getByRole('button',{ name:'I-refresh ang Utang' }).click();
  await page.getByText('Wala ka nang natitirang utang.',{ exact:false }).waitFor();
  await page.getByRole('button',{ name:'Maghanap ng Ibang Pangalan' }).click();
  await name.fill('Alex');
  await suggestions.getByRole('button',{ name:'Alex Fixture Record 2' }).click();
  await summary.getByText('₱50.00',{ exact:true }).first().waitFor();
  await page.getByRole('button',{ name:'I-clear ang Search' }).click();
  await name.fill('missing');
  await page.getByText('Walang nakitang customer. Tingnan ang spelling at subukan ulit.').waitFor();
  await page.getByRole('link',{ name:'Bumalik sa Login' }).click();
  await page.getByRole('heading',{ name:'Magandang araw!' }).waitFor();
  await page.goto(app + '/check-balance');
  await enter.click();
  await checkerTitle.waitFor();
  await page.goto(app + '/reports');
  await page.getByRole('heading',{ name:'Magandang araw!' }).waitFor();
  assert.ok(calls.every((call) => ['search_customer_balances','get_customer_balance'].includes(call.endpoint)
    && call.method === 'POST' && !call.authorization));
  assert.deepEqual(calls.filter((call) => call.endpoint === 'get_customer_balance').map((call) => call.body.p_selection),
    [first.selection,first.selection,second.selection]);
  assert.deepEqual(errors,[]);
  console.log('Passed: public link, debounced search, duplicate selection, totals, history filter, refresh, empty results, protected reports, and layout at width ' + width + '.');
} finally {
  await browser.close();
}
