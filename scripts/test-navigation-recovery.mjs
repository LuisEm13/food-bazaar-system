import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.KKC_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.KKC_PLAYWRIGHT_MODULE).href : 'playwright-core');
const app = process.env.KKC_TEST_APP || 'http://127.0.0.1:4196';
const baseline = process.env.KKC_NAVIGATION_BASELINE === 'true';
const width = Number(process.env.KKC_UI_WIDTH || 1280);
const browser = await chromium.launch({ executablePath:process.env.KKC_CHROMIUM, headless:true });
const context = await browser.newContext({ viewport:{width,height:850} });
await context.addInitScript(() => localStorage.setItem('kkc-language','en'));
const page = await context.newPage();
const userId = '10000000-0000-4000-8000-000000000004';
const expiresAt = Math.floor(Date.now()/1000) + 3600;
const user = {id:userId,email:'admin@example.test',role:'authenticated',aud:'authenticated',app_metadata:{},user_metadata:{},email_confirmed_at:'2026-11-01T00:00:00Z'};
const access = Buffer.from('{"alg":"HS256"}').toString('base64url')+'.'+Buffer.from(JSON.stringify({sub:userId,exp:expiresAt})).toString('base64url')+'.dGVzdA';
const nav = page.getByRole('navigation',{name:'Main navigation'});
const missingModule = /\/assets\/Transactions-[\w-]+\.js$/;
const balanceModule = /\/assets\/CustomerBalance-[\w-]+\.js$/;
const reportsModule = /\/assets\/Reports-[\w-]+\.js$/;
const fontsOrigin = 'https://fonts.googleapis.com/**';
const pageErrors = [];
const diagnostics = [];
let missingTransactions = true;
let missingBalance = false;
let salesMode = 'normal';
let documents = 0;

page.on('pageerror',(error) => pageErrors.push(error.message));
page.on('console',(message) => { if (message.text().startsWith('[KKC]')) diagnostics.push(message.text()); });
page.on('request',(request) => { if (request.resourceType() === 'document') documents += 1; });

await context.addInitScript((session) => localStorage.setItem('sb-bazaar-test-auth-token',JSON.stringify(session)),{
  user,access_token:access,refresh_token:'test-refresh',expires_at:expiresAt,token_type:'bearer',
});
await context.route('https://bazaar-test.supabase.co/**',async (route) => {
  const request = route.request();
  const headers = {'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'};
  if (request.method() === 'OPTIONS') return route.fulfill({status:204,headers});
  const resource = new URL(request.url()).pathname.split('/').at(-1);
  let data = [];
  if (resource === 'profiles') data = [{id:userId,display_name:'Fixture admin',role:'admin',active:true,approval_status:'approved'}];
  if (resource === 'system_settings') data = [{id:true,system_name:'KKC Food Bazaar'}];
  if (resource === 'bazaar_events') data = [{id:'10000000-0000-4000-8000-000000000001', name:'Fixture bazaar',event_date:'2026-12-13',status:'active',inventory_isolated:true}];
  if (resource === 'sales' && salesMode === 'malformed') data = [{id:'broken-fixture',sale_items:null}];
  if (resource === 'sales' && salesMode === 'unavailable') {
    return route.fulfill({status:400,headers,json:{message:'Fixture data request failed'}});
  }
  if (request.headers().accept?.includes('application/vnd.pgrst.object')) data = data[0] ?? null;
  return route.fulfill({status:200,headers,json:data});
});
await context.route(missingModule,(route) => missingTransactions ? route.fulfill({status:404,body:'Not found'}) : route.continue());
await context.route(balanceModule,(route) => missingBalance ? route.abort('connectionreset') : route.continue());
if (!baseline) await context.route(fontsOrigin,(route) => route.abort('connectionreset'));

const visible = (locator) => locator.waitFor({state:'visible',timeout:12000});
const heading = (name) => page.getByRole('heading',{name,exact:true});
async function go(name) {
  if (width <= 900) await page.getByRole('button',{name:'Open navigation'}).click();
  await nav.getByRole('link',{name,exact:true}).click();
}
async function verifyLayout() {
  await visible(page.getByRole('link',{name:'Account settings'}));
  if (width > 900) assert.equal(await nav.isVisible(),true);
}

try {
  const failedFonts = baseline ? null : page.waitForEvent('requestfailed', {
    predicate: (request) => new URL(request.url()).hostname === 'fonts.googleapis.com',
  });
  await page.goto(app+'/orders/new');
  await visible(heading('New Order'));
  await failedFonts;
  const missingResponse = page.waitForResponse((response) => missingModule.test(response.url()));
  await go('Transactions');
  assert.equal((await missingResponse).status(),404);

  if (baseline) {
    await page.waitForFunction(() => document.getElementById('root').childElementCount === 0);
    assert.equal(await nav.count(),0);
    assert.match(pageErrors.join('\n'),/dynamically imported module|module script/i);
    console.log('Baseline reproduced: Transactions chunk returned 404, dynamic import threw, and React emptied #root including the sidebar.');
  } else {
    await visible(heading('This page could not load'));
    await verifyLayout();
    assert.equal(documents,1,'a failed chunk must not automatically reload the document');
    await go('New Order');
    await visible(heading('New Order'));
    await go('Transactions');
    await visible(heading('This page could not load'));

    await page.getByRole('button',{name:'Reload page'}).click();
    await visible(heading('This page could not load'));
    await verifyLayout();
    assert.equal(documents,2,'a manual reload should perform one document request only');
    missingTransactions = false;
    await page.getByRole('button',{name:'Reload page'}).click();
    await visible(heading('Transactions'));
    await visible(page.getByPlaceholder('Customer or order number'));
    assert.equal(documents,3);

    await go('New Order');
    await visible(heading('New Order'));
    salesMode = 'malformed';
    await go('Transactions');
    await visible(heading('Something went wrong on this page'));
    await verifyLayout();
    salesMode = 'normal';
    await page.getByRole('button',{name:'Try again'}).click();
    await visible(page.getByPlaceholder('Customer or order number'));
    assert.equal(documents,3,'retrying a render should not reload the document');

    await go('Customers');
    await visible(heading('Customers'));
    salesMode = 'unavailable';
    await go('Transactions');
    await visible(page.getByText('Fixture data request failed'));
    await verifyLayout();
    salesMode = 'normal';
    await page.getByRole('button',{name:'Retry',exact:true}).click();
    await visible(page.getByPlaceholder('Customer or order number'));

    const report = Promise.withResolvers();
    await context.route(reportsModule,async (route) => { await report.promise; await route.continue(); });
    try {
      const reportRequested = page.waitForRequest((request) => reportsModule.test(request.url()));
      await go('Sales & Financial Reports');
      await reportRequested;
      await verifyLayout();
      await go('New Order');
      await visible(heading('New Order'));
    } finally {
      report.resolve();
    }
    for (let repeat = 0; repeat < 4; repeat += 1) {
      for (const name of ['Customers','Transactions','New Order']) {
        await go(name);
        await visible(heading(name));
      }
    }
    await page.locator('#app-sidebar nav').evaluate(async (menu) => {
      for (const path of ['/customers','/orders/new','/transactions','/customers','/orders/new','/transactions']) {
        menu.querySelector('a[href="' + path + '"]').click();
        await new Promise(requestAnimationFrame);
      }
    });
    await page.waitForURL(app+'/transactions');
    await visible(heading('Transactions'));
    await verifyLayout();
    assert.equal(documents,3);

    missingBalance = true;
    await page.goto(app+'/check-balance');
    await visible(heading('Hindi Mabuksan ang KKC Food Bazaar'));
    await page.locator('#startup-splash').waitFor({state:'detached'});
    missingBalance = false;
    await page.getByRole('button',{name:'I-reload ang Page'}).click();
    await page.getByRole('button',{name:'Pumasok',exact:true}).click();
    await visible(heading('Tingnan ang Iyong Utang'));
    assert.equal(documents,5);
    assert.ok(diagnostics.some((message) => message.includes('page load failed')));
    assert.ok(diagnostics.some((message) => message.includes('page render failed')));
    assert.deepEqual(pageErrors,[]);
    console.log(`Passed navigation recovery at ${width}px: stale and interrupted chunks, render and API errors, slow imports, repeated and rapid navigation, font outage, and manual recovery.`);
  }
} finally {
  await browser.close();
}
