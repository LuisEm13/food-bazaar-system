import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.KKC_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.KKC_PLAYWRIGHT_MODULE).href : 'playwright-core');
const app = process.env.KKC_TEST_APP || 'http://127.0.0.1:4194';
const width = Number(process.env.KKC_UI_WIDTH || 390);
const height = Number(process.env.KKC_UI_HEIGHT || 844);
const reducedMotion = process.env.KKC_REDUCED_MOTION === 'true';
const browser = await chromium.launch({ executablePath:process.env.KKC_CHROMIUM, headless:true });
const context = await browser.newContext({ viewport:{ width,height }, reducedMotion:reducedMotion ? 'reduce' : 'no-preference' });
await context.addInitScript(() => localStorage.setItem('kkc-language','en'));
const page = await context.newPage();
const splash = page.locator('#startup-splash');
const entryScript = /\/assets\/index-[\w-]+\.js$/;
const appStyles = /\/assets\/[\w-]+\.css$/;
const entryGate = Promise.withResolvers();
const styleGate = Promise.withResolvers();
const profileGate = Promise.withResolvers();
const orderPageGate = Promise.withResolvers();
const transactionsGate = Promise.withResolvers();
const orderPageScript = /\/assets\/NewOrder-[\w-]+\.js$/;
const transactionsScript = /\/assets\/Transactions-[\w-]+\.js$/;
const userId = '10000000-0000-4000-8000-000000000004';
let profileUnavailable = false;

async function visible(locator) {
  await locator.waitFor({state:'visible',timeout:10000});
}

async function verifySplash(tagalog = false) {
  await visible(splash.getByText('Powered by KKC',{exact:true}));
  await visible(splash.getByRole('status',{name:tagalog ? 'Naglo-load ang KKC Food Bazaar' : 'Loading KKC Food Bazaar'}));
  const logo = splash.getByRole('img',{name:'KKC Food Bazaar',exact:true});
  await page.waitForFunction(() => document.querySelector('.startup-logo')?.naturalWidth > 0);
  const box = await logo.boundingBox();
  assert.ok(Math.abs(box.x + box.width/2 - width/2) < 1, JSON.stringify(box));
  assert.ok(Math.abs(box.y + box.height/2 - height/2) < 1, JSON.stringify(box));
  assert.equal(await splash.evaluate((element) => getComputedStyle(element).backgroundColor),'rgb(253, 246, 228)');
  assert.equal(await page.locator('#root').evaluate((element) => element.inert),true);
}

async function verifyAppReady(heading) {
  await visible(page.getByRole('heading',{name:heading,exact:true}));
  await splash.waitFor({state:'detached',timeout:5000});
  assert.equal(await page.locator('#root').evaluate((element) => element.inert),false);
}

try {
  await page.route(entryScript,async (route) => { await entryGate.promise; await route.continue(); });
  await page.route(appStyles,async (route) => { await styleGate.promise; await route.continue(); });
  const stylesheetRequested = page.waitForRequest((request) => appStyles.test(request.url()));
  await page.goto(app+'/login',{waitUntil:'commit'});
  await verifySplash(true);
  if (process.env.KKC_SPLASH_SCREENSHOT) await page.screenshot({path:process.env.KKC_SPLASH_SCREENSHOT});
  assert.equal(await splash.getByRole('status').evaluate((element) => getComputedStyle(element,'::before').animationName),
    reducedMotion ? 'none' : 'startup-progress');
  assert.equal(await splash.evaluate((element) => getComputedStyle(element).transitionDuration),reducedMotion ? '0s' : '0.22s');
  assert.equal(await page.locator('#root').evaluate((element) => element.childElementCount),0);
  entryGate.resolve();
  await stylesheetRequested;
  await verifySplash(true);
  assert.equal(await page.locator('#root').evaluate((element) => element.childElementCount),0);
  styleGate.resolve();
  await verifyAppReady('Magandang araw!');

  // A module fetch failure must stop the loading animation and offer a working retry.
  await page.route(entryScript,(route) => route.abort(),{times:1});
  await page.reload({waitUntil:'commit'});
  const retry = splash.getByRole('button',{name:'I-reload ang Page'});
  await visible(retry);
  await splash.getByRole('status').waitFor({state:'hidden'});
  await retry.click();
  await verifyAppReady('Magandang araw!');

  // A silent startup hang also has an escape, without a minimum wait on successful startup.
  const hungPage = await context.newPage();
  await hungPage.clock.install();
  await hungPage.route(entryScript,() => {});
  await hungPage.goto(app+'/login',{waitUntil:'commit'});
  await visible(hungPage.locator('#startup-splash').getByRole('status'));
  await hungPage.clock.fastForward(20001);
  await visible(hungPage.getByRole('button',{name:'I-reload ang Page'}));
  await hungPage.close();

  const expiresAt = Math.floor(Date.now()/1000) + 3600;
  const user = {id:userId,email:'admin@example.test',role:'authenticated',aud:'authenticated',app_metadata:{},user_metadata:{},email_confirmed_at:'2026-11-01T00:00:00Z'};
  const access = Buffer.from('{"alg":"HS256"}').toString('base64url')+'.'+Buffer.from(JSON.stringify({sub:userId,exp:expiresAt})).toString('base64url')+'.dGVzdA';
  await page.addInitScript((session) => localStorage.setItem('sb-bazaar-test-auth-token',JSON.stringify(session)),{
    user,access_token:access,refresh_token:'test-refresh',expires_at:expiresAt,token_type:'bearer',
  });
  await context.route('https://bazaar-test.supabase.co/**',async (route) => {
    const request = route.request();
    const headers = {'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'};
    if (request.method() === 'OPTIONS') return route.fulfill({status:204,headers});
    const resource = new URL(request.url()).pathname.split('/').at(-1);
    if (resource === 'profiles') {
      await profileGate.promise;
      if (profileUnavailable) return route.fulfill({status:500,headers,json:{message:'Profile service unavailable'}});
      const profile = {id:userId,display_name:'Fixture admin',role:'admin',active:true,approval_status:'approved'};
      const json = request.headers().accept?.includes('application/vnd.pgrst.object') ? profile : [profile];
      return route.fulfill({status:200,headers,json});
    }
    const json = resource === 'system_settings' ? [{id:true,system_name:'KKC Food Bazaar'}] : [];
    return route.fulfill({status:200,headers,json});
  });

  const profileRequested = page.waitForRequest((request) => request.url().includes('/rest/v1/profiles'));
  await page.route(orderPageScript,async (route) => { await orderPageGate.promise; await route.continue(); });
  const orderPageRequested = page.waitForRequest((request) => orderPageScript.test(request.url()));
  await page.goto(app+'/orders/new',{waitUntil:'commit'});
  await profileRequested;
  await verifySplash();
  profileGate.resolve();
  await orderPageRequested;
  await verifySplash();
  orderPageGate.resolve();
  await verifyAppReady('New Order');

  await page.route(transactionsScript,async (route) => { await transactionsGate.promise; await route.continue(); });
  const transactionsRequested = page.waitForRequest((request) => transactionsScript.test(request.url()));
  if (width <= 900) await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('link',{name:'Transactions',exact:true}).click();
  await transactionsRequested;
  assert.equal(await splash.count(),0);
  transactionsGate.resolve();
  await verifyAppReady('Transactions');

  profileUnavailable = true;
  await page.goto(app+'/orders/new',{waitUntil:'commit'});
  await verifyAppReady('Account status unavailable');
  await visible(page.getByRole('button',{name:'Retry profile'}));
  console.log(`Passed startup splash at ${width}×${height}${reducedMotion ? ' with reduced motion' : ''}.`);
} finally {
  entryGate.resolve();
  styleGate.resolve();
  profileGate.resolve();
  orderPageGate.resolve();
  transactionsGate.resolve();
  await browser.close();
}
