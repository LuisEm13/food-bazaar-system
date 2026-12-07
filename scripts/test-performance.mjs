import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const args = process.argv.slice(2);
const [baselineUrl, candidateUrl, baselineDir, candidateDir] = args;
if (args.length !== 4) throw new Error('Provide baseline URL, candidate URL, baseline build directory, and candidate build directory.');
const { chromium } = await import(process.env.KKC_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.KKC_PLAYWRIGHT_MODULE).href : 'playwright-core');
const browser = await chromium.launch({executablePath:process.env.KKC_CHROMIUM,headless:true});
const stamp = '2026-12-03T06:00:00Z';
const fixtureId = (n) => '10000000-0000-4000-8000-' + String(n).padStart(12,'0');
const id = fixtureId(501);
const events = Array.from({length:12},(_,index) => ({id:fixtureId(index+1),name:'Benchmark bazaar',
  event_date:`2026-11-${String(25-index).padStart(2,'0')}`,inventory_isolated:true,status:index===0?'active':'completed'}));
const products = events.flatMap(({id:event_id},index) => Array.from({length:15},(_,item) => ({
  id:String(index*15+item+1),event_id,product_name:`Benchmark item ${index+1}-${item+1}`,price:50,stock:20,
  is_active:true,low_stock_threshold:5,created_at:stamp,image_path:`benchmark-${index}-${item}.png`,
})));
const sales = events.flatMap(({id:event_id},index) => Array.from({length:20},(_,item) => ({
  id:fixtureId(700+index*20+item),event_id,order_no:700+index*20+item,created_at:stamp,total:50,amount_paid:0,balance:50,
  status:'unpaid',customer_name:'Benchmark customer',sale_items:[{product_id:String(index*15+1),product_name:'Benchmark item',quantity:1,subtotal:50}],
})));
const summary = { sales:1000,unpaid:1000,orders:20,unpaid_orders:20,items:20,purchases:0,collected:0,gross:400,profit:400 };
const resources = { products, sales, bazaar_events:events,
  profiles:[{id,role:'admin',active:true,approval_status:'approved',display_name:'Benchmark administrator'}],
  system_settings:[{id:true,system_name:'KKC Food Bazaar'}], customers:[{id:fixtureId(600),name:'Benchmark customer',archived:false}],
};
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XcqsAAAAASUVORK5CYII=','base64');
const headers = {'access-control-allow-origin':'*','access-control-allow-methods':'GET,POST,OPTIONS','access-control-allow-headers':'*'};
const median = (values) => [...values].sort((a,b) => a-b)[Math.floor(values.length/2)];

async function measure(url, signedIn) {
  const context = await browser.newContext({viewport:{width:390,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true});
  let requests = 0;
  let apiRequests = 0;
  let apiBytes = 0;
  let salesRows = 0;
  let productRows = 0;
  const requestTimes = [];
  try {
    const expiresAt = Math.floor(Date.now()/1000)+3600;
    const encoded = Buffer.from(JSON.stringify({sub:id,exp:expiresAt})).toString('base64url');
    const user = {id,role:'authenticated',aud:'authenticated',app_metadata:{},user_metadata:{},email_confirmed_at:'2026-11-01T00:00:00Z'};
    await context.addInitScript(({signedIn,user,encoded,expiresAt}) => {
      localStorage.setItem('kkc-language','en');
      if (signedIn) localStorage.setItem('sb-bazaar-test-auth-token',JSON.stringify({
        access_token:`eyJhbGciOiJIUzI1NiJ9.${encoded}.fixture`,refresh_token:'fixture',expires_at:expiresAt,user,
      }));
    },{signedIn,user,encoded,expiresAt});
    await context.route(/https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) => route.abort());
    await context.routeWebSocket(/bazaar-test\.supabase\.co/, (socket) => socket.close());
    await context.route('https://bazaar-test.supabase.co/**',async (route) => {
      const request = route.request();
      if (request.method()==='OPTIONS') return route.fulfill({status:204,headers});
      const started = performance.now();
      const destination = new URL(request.url());
      const name = destination.pathname.split('/').at(-1);
      if (destination.pathname.startsWith('/storage/v1/object/sign/') && request.method()==='GET') {
        return route.fulfill({status:200,headers,contentType:'image/png',body:pixel});
      }
      apiRequests++;
      let data;
      if (destination.pathname.startsWith('/storage/v1/object/sign/')) {
        data = {signedURL:destination.pathname.replace('/storage/v1','')+'?token=fixture'};
      } else if (name==='bazaar_financial_summary') data = summary;
      else if (name==='bazaar_product_share_summary') data = {rows:[]};
      else {
        const event = destination.searchParams.get('event_id')?.split('.').at(-1);
        const rows = (resources[name] ?? []).filter((row) => !event || row.event_id===event);
        if (name==='sales') salesRows += rows.length;
        if (name==='products') productRows += rows.length;
        data = request.headers().accept?.includes('application/vnd.pgrst.object') ? rows[0] ?? null : rows;
      }
      const body = JSON.stringify(data);
      apiBytes += Buffer.byteLength(body);
      await new Promise((resolve) => setTimeout(resolve,45));
      await route.fulfill({status:200,headers,contentType:'application/json',body});
      requestTimes.push(performance.now()-started);
    });
    const page = await context.newPage();
    page.on('request', () => requests++);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:45,downloadThroughput:1250000,uploadThroughput:625000});
    const start = performance.now();
    await page.goto(url+(signedIn?'/':'/login'),{waitUntil:'commit'});
    const ready = signedIn ? page.getByText('Total Sales',{exact:true}) : page.getByRole('button',{name:/^(Sign in|Mag-login)$/});
    await ready.waitFor();
    const initialMs = performance.now()-start;
    await page.locator('#startup-splash').waitFor({state:'detached'});
    if (signedIn) await page.getByRole('heading',{name:'Recent activity',exact:true}).waitFor();
    await page.waitForLoadState('networkidle');
    const initialCounts = {requests,apiRequests,apiBytes,salesRows,productRows};
    const resourcesLoaded = await page.evaluate(() => performance.getEntriesByType('resource').map((entry) => ({
      path:new URL(entry.name).pathname, bytes:entry.encodedBodySize,
    })));
    await cdp.send('HeapProfiler.collectGarbage');
    const heap = (await cdp.send('Runtime.getHeapUsage')).usedSize;
    let navigation;
    if (signedIn) {
      requests=0; apiRequests=0; apiBytes=0; productRows=0;
      const next = performance.now();
      await page.evaluate(() => [...document.querySelectorAll('a')].find((link) => link.pathname==='/orders/new').click());
      await page.getByRole('button',{name:'Add Benchmark item 1-1',exact:true}).waitFor();
      navigation = {ms:performance.now()-next};
      await page.waitForLoadState('networkidle');
      Object.assign(navigation,{requests,apiRequests,apiBytes,productRows});
    }
    return {initialMs,...initialCounts,heap,navigation,requestMedianMs:requestTimes.length?median(requestTimes):null,
      chartRequests:resourcesLoaded.filter(({path}) => /\/Charts-/.test(path)).length,
      imageBytes:resourcesLoaded.filter(({path}) => /\.(?:png|webp|jpg)$/.test(path)).reduce((size,image) => size+image.bytes,0)};
  } finally { await context.close(); }
}

async function buildSizes(dir) {
  const files = await readdir(join(dir,'assets'));
  const entries = await Promise.all(files.map(async (name) => {
    const bytes = await readFile(join(dir,'assets',name));
    return {name,bytes:bytes.length,gzip:gzipSync(bytes).length};
  }));
  const js = entries.filter(({name}) => name.endsWith('.js')).sort((a,b) => b.bytes-a.bytes);
  return {jsFiles:js.length,jsBytes:js.reduce((sum,file) => sum+file.bytes,0),jsGzip:js.reduce((sum,file) => sum+file.gzip,0),
    biggest:js.slice(0,4),css:entries.find(({name}) => name.endsWith('.css'))};
}

try {
  const results = {before:{login:[],dashboard:[]},after:{login:[],dashboard:[]}};
  for (let iteration=0; iteration<3; iteration++) {
    for (const [key,url] of [['before',baselineUrl],['after',candidateUrl]]) {
      results[key].login.push(await measure(url,false));
      results[key].dashboard.push(await measure(url,true));
    }
  }
  assert.ok(results.after.dashboard.every(({salesRows,productRows,navigation}) => salesRows===20 && productRows===15 && navigation.productRows===15));
  results.before.build = await buildSizes(baselineDir);
  results.after.build = await buildSizes(candidateDir);
  console.log(JSON.stringify(results,null,2));
} finally { await browser.close(); }
