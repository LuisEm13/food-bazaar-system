import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { quotePricing, samePricing } from '../src/utils/bundlePricing.js';

const { chromium } = await import(process.env.KKC_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.KKC_PLAYWRIGHT_MODULE).href : 'playwright-core');
const app = process.env.KKC_TEST_APP || 'http://127.0.0.1:4187';
const browser = await chromium.launch({ executablePath:process.env.KKC_CHROMIUM,headless:true });
const stamp = '2026-12-03T06:00:00.000Z';
const event = { id:randomUUID(),event_date:'2026-12-03',status:'active',inventory_isolated:true,name:'Fixture bazaar',created_at:stamp };
const product = { id:'1',event_id:event.id,product_name:'Squid Ball',stock:2,price:20,is_active:true,created_at:stamp };
const customer = { id:randomUUID(),name:'Test buyer',created_at:stamp,archived:false };
const customers = [customer];
const sales = [];
let contributorShare = 30;
let outstanding = 350;
const peers = new Map();
const headers = { 'access-control-allow-origin':'*','access-control-allow-methods':'GET, POST, PATCH, OPTIONS','access-control-allow-headers':'*' };
const errors = [];

function broadcast(topic, event) {
  for (const { socket,topics } of peers.values()) {
    const join = topics.get(topic);
    if (join) socket.send(JSON.stringify([join,null,topic,'broadcast',{ type:'broadcast',event,payload:{} }]));
  }
}

async function session(role) {
  const id = randomUUID();
  const account = { id,role,active:true,approval_status:'approved',display_name:'Fixture ' + role,account_email:role + '@example.test' };
  const expiration = Math.floor(Date.now()/1000)+3600;
  const jwt = Buffer.from('{"alg":"HS256"}').toString('base64url') + '.'
    + Buffer.from(JSON.stringify({ sub:id,exp:expiration,role:'authenticated' })).toString('base64url') + '.dGVzdA';
  const user = { id,email:account.account_email,role:'authenticated',aud:'authenticated',app_metadata:{},user_metadata:{},email_confirmed_at:'2026-11-01T00:00:00Z' };
  const context = await browser.newContext({ viewport:{ width:1280,height:850 } });
  await context.addInitScript(() => localStorage.setItem('kkc-language','en'));
  const reads = {};
  const joins = [];
  await context.addInitScript((value) => localStorage.setItem('sb-bazaar-test-auth-token',JSON.stringify(value)),
    { access_token:jwt,refresh_token:'fixture',expires_at:expiration,user });
  await context.routeWebSocket((url) => url.hostname === 'bazaar-test.supabase.co' && url.pathname === '/realtime/v1/websocket', (socket) => {
    const topics = new Map();
    peers.set(id,{ socket,topics });
    socket.onMessage((message) => {
      const [join,ref,topic,event,payload] = JSON.parse(message);
      if (event === 'phx_join') {
        assert.equal(payload.config.private,true);
        assert.equal(payload.access_token,jwt);
        assert.ok(topic === 'realtime:kkc-bazaar' || (role === 'admin' && topic === 'realtime:kkc-bazaar-admin'));
        assert.ok(!topics.has(topic),'Duplicate channel joined on one socket');
        topics.set(topic,join ?? ref);
        joins.push(topic);
      } else if (event === 'phx_leave') topics.delete(topic);
      if (['phx_join','phx_leave','heartbeat'].includes(event)) {
        socket.send(JSON.stringify([join,ref,topic,'phx_reply',{ status:'ok',response:{} }]));
      }
    });
    socket.onClose(() => {
      if (peers.get(id)?.socket === socket) peers.delete(id);
    });
  });
  await context.route('https://bazaar-test.supabase.co/**',async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status:204,headers });
    const url = new URL(request.url());
    const key = url.pathname.split('/').at(-1);
    const respond = (json,status=200) => route.fulfill({ json,status,headers });
    reads[key] = (reads[key] ?? 0)+1;
    if (key === 'profiles') return respond(account);
    if (key === 'user') return respond(user);
    if (key === 'system_settings') return respond({ id:true,organization:'KKC Food Bazaar' });
    if (key === 'bazaar_events') return respond([event]);
    if (key === 'customers') {
      if (request.method() === 'PATCH') {
        assert.equal(role,'admin');
        Object.assign(customer,request.postDataJSON());
        broadcast('realtime:kkc-bazaar','customers');
        return respond(customer);
      }
      return respond(customers.filter((row) => url.searchParams.get('archived') !== 'eq.false' || !row.archived));
    }
    if (key === 'manage_bazaar_customers') {
      assert.equal(role,'admin');
      const { p_ids,p_action,p_archived } = request.postDataJSON();
      const targets = customers.filter(({id,archived}) => p_ids.includes(id) && archived === p_archived);
      assert.equal(targets.length,2);
      for (const target of targets) {
        target.archived = p_action === 'archive';
        broadcast('realtime:kkc-bazaar','customers');
      }
      return respond(targets.length);
    }
    if (key === 'products') return respond([product]);
    if (key === 'bazaar_product_costs') return respond([{id:product.id,cost_per_serving:12}]);
    if (key === 'bazaar_inventory_values') return respond([{id:product.id,stock_value:12*product.stock}]);
    if (key === 'receive_bazaar_purchase') {
      assert.equal(role,'admin');
      const { p_product,p_batch } = request.postDataJSON();
      assert.deepEqual([p_product,p_batch.event,p_batch.restock.type,p_batch.purchase_cost],[product.id,event.id,'pieces',12]);
      product.stock += p_batch.restock.quantity / 5;
      broadcast('realtime:kkc-bazaar','catalog');
      broadcast('realtime:kkc-bazaar-admin','inventory');
      return respond(product.id);
    }
    if (key === 'bazaar_financial_summary') {
      assert.equal(role,'admin');
      return respond({ sales:1000,profit:763,gross:800,unpaid:outstanding,orders:2,items:2,complete_cost:true });
    }
    if (key === 'bazaar_reimbursement_payables') {
      assert.equal(role,'admin');
      return respond([{id:'fixture-share',event_id:event.id,product_id:product.id,name:product.product_name,contributor:'Fixture contributor',
        product_name:product.product_name,share_percentage:50,original_advance:200,advanced:200,remaining:200,total_payable:200,
        reimbursed:0,record_date:'2026-12-03',status:'Unpaid'}]);
    }
    if (key === 'bazaar_product_share_summary') {
      assert.equal(role,'admin');
      return respond({rows:[{expense_id:'fixture-share',event_id:event.id,product_id:product.id,product_name:product.product_name,
        contributor:'Fixture contributor',percentage:50,contributor_share:contributorShare,retained_profit:contributorShare,
        distributable_profit:contributorShare*2,actual_sales:250,cogs:250-contributorShare*2,gross_profit:contributorShare*2}],
        product_gross:100,direct_costs_and_losses:0,
        contributor_shares:contributorShare,product_earnings:100,general_expenses:0,outstanding_advance:200,
        outstanding_share:0,outstanding_total:200});
    }
    if (key === 'adjust_bazaar_selling_price' || key === 'adjust_bazaar_product_pricing') {
      assert.equal(role,'admin');
      const args = request.postDataJSON();
      assert.equal(args.p_event,event.id);
      assert.equal(args.p_product,product.id);
      assert.equal(args.p_confirm_below_cost,Number(args.p_new_price)<12);
      product.adjusted_price = Number(args.p_new_price);
      if (args.p_new_bundles) product.adjusted_bundle_prices = args.p_new_bundles;
      broadcast('realtime:kkc-bazaar','catalog');
      return respond(null);
    }
    if (key === 'sales') {
      const selected = url.searchParams.get('id')?.slice(3);
      return respond(selected ? sales.find((sale) => sale.id === selected) : sales);
    }
    if (key === 'create_bazaar_order') {
      const args = request.postDataJSON();
      const { quantity, bundle_prices:offered = [], subtotal, unit_price } = args.p_items[0];
      const price = product.adjusted_price ?? product.price;
      const bundles = product.adjusted_bundle_prices ?? [];
      const quote = quotePricing(quantity,{ regular:price,bundles });
      if (!samePricing({regular:price,bundles},{regular:unit_price,bundles:offered}) || (bundles.length && quote.subtotal !== subtotal)) {
        return respond({ code:'BZ001',message:'A product price changed. Refresh and confirm the updated order total.' },400);
      }
      assert.ok(quantity <= product.stock);
      product.stock -= quantity;
      const sale = { id:randomUUID(),order_no:1,event_id:event.id,customer_name:args.p_customer_name,
        total:quote.subtotal,amount_paid:0,balance:quote.subtotal,status:'unpaid',created_at:stamp,
        sale_items:[{ id:randomUUID(),product_id:product.id,product_name:product.product_name,quantity,unit_price:price,subtotal:quote.subtotal,
          pricing_snapshot:quote.bundles.length ? quote : null }],
        payments:[] };
      sales.push(sale);
      broadcast('realtime:kkc-bazaar','catalog');
      broadcast('realtime:kkc-bazaar','customers');
      broadcast('realtime:kkc-bazaar','orders');
      broadcast('realtime:kkc-bazaar-admin','inventory');
      return respond(sale.id);
    }
    return respond([]);
  });
  const page = await context.newPage();
  page.on('pageerror',(error) => errors.push(error.message));
  return { id,page,context,reads,joins };
}

const status = (page,value) => page.getByRole('status',{ name:'Data connection: ' + value }).waitFor({ timeout:15000 });

try {
  const cashier = await session('admin');
  const viewer = await session('staff');
  await Promise.all([cashier.page,viewer.page].map((page) => page.goto(app+'/orders/new')));
  await Promise.all([cashier.page,viewer.page].map((page) => status(page,'Live')));
  await viewer.page.getByText('Serving · 2 available',{ exact:true }).waitFor();
  await viewer.page.getByRole('button',{ name:'Add Squid Ball',exact:true }).click();
  await viewer.page.getByRole('button',{ name:'Increase quantity for Squid Ball',exact:true }).click();
  await viewer.page.getByRole('combobox',{ name:'Customer name',exact:true }).fill('Second buyer');
  await cashier.page.getByRole('button',{ name:'Add Squid Ball',exact:true }).click();
  await cashier.page.getByRole('combobox',{ name:'Customer name',exact:true }).fill('First buyer');
  await cashier.page.getByRole('button',{ name:'Unpaid',exact:true }).click();

  const before = viewer.reads.products;
  await cashier.page.getByRole('button',{ name:'Complete order',exact:true }).click();
  await cashier.page.getByRole('dialog',{ name:/Order saved/ }).waitFor();
  await viewer.page.getByText('Serving · 1 available',{ exact:true }).waitFor();
  assert.equal(await viewer.page.getByRole('button',{ name:'Complete order',exact:true }).isDisabled(),true);
  assert.equal(await viewer.page.getByRole('combobox',{ name:'Customer name',exact:true }).inputValue(),'Second buyer');
  assert.equal(viewer.reads.products,before+1,'Changes in the same order should cause one menu reload');

  peers.get(viewer.id).socket.close({ code:1011,reason:'Fixture socket reset' });
  await status(viewer.page,'Reconnecting');
  await status(viewer.page,'Live');
  await viewer.context.setOffline(true);
  peers.get(viewer.id).socket.close({ code:1011,reason:'Fixture disconnect' });
  await status(viewer.page,'Offline');
  product.stock += 1;
  await viewer.context.setOffline(false);
  await status(viewer.page,'Live');
  await viewer.page.getByText('Serving · 2 available',{ exact:true }).waitFor();
  assert.equal(await viewer.page.getByRole('button',{ name:'Complete order',exact:true }).isEnabled(),true);

  const beforeNavigation = viewer.joins.length;
  await viewer.page.getByRole('link',{ name:'Transactions',exact:true }).click();
  const order = viewer.page.getByRole('row').filter({ hasText:'First buyer' });
  await order.waitFor();
  sales[0].customer_name = 'Edited buyer';
  broadcast('realtime:kkc-bazaar','orders');
  await viewer.page.getByRole('row').filter({ hasText:'Edited buyer' }).waitFor();
  sales.length = 0;
  broadcast('realtime:kkc-bazaar','orders');
  await viewer.page.getByText('No transactions found',{ exact:true }).waitFor();
  assert.equal(viewer.joins.length,beforeNavigation,'Route changes should keep the existing channel');

  await viewer.page.getByRole('link',{name:'New Order',exact:true}).first().click();
  assert.equal(await viewer.page.getByRole('combobox',{name:'Customer name',exact:true}).inputValue(),'Second buyer');
  await viewer.page.getByRole('button',{name:'Clear cart',exact:true}).click();
  await viewer.page.getByRole('button',{name:'Add Squid Ball'}).click();
  await viewer.page.getByRole('combobox',{name:'Customer name',exact:true}).fill('Price test buyer');
  await viewer.page.getByRole('button',{name:'Unpaid',exact:true}).click();
  await cashier.page.getByRole('button',{name:'Start another order',exact:true}).click();
  await cashier.page.getByRole('link',{name:'Products & Inventory',exact:true}).click();
  const inventoryAction = async (name) => {
    await cashier.page.getByRole('button',{name:'Actions for Squid Ball',exact:true}).click();
    await cashier.page.locator('.row-action-menu:popover-open').getByRole('button',{name,exact:true}).click();
  };
  await inventoryAction('Adjust Selling Price');
  const priceDialog = cashier.page.getByRole('dialog',{name:'Adjust Selling Price',exact:true});
  await priceDialog.getByLabel('New Selling Price').fill('10');
  await priceDialog.getByText('The new selling price is below the current cost.').waitFor();
  await priceDialog.getByRole('button',{name:'Update Price',exact:true}).click();
  assert.equal(product.adjusted_price,undefined);
  await priceDialog.getByRole('checkbox',{name:'Confirm below-cost price'}).check();
  await priceDialog.getByRole('button',{name:'Update Price',exact:true}).click();
  await priceDialog.waitFor({state:'hidden'});
  const confirmTotal = viewer.page.getByRole('button',{name:'Confirm updated total'});
  const completeOrder = viewer.page.getByRole('button',{name:'Complete order',exact:true});
  await confirmTotal.waitFor();
  assert.equal(await completeOrder.isDisabled(),true);
  await confirmTotal.click();

  // A second adjustment arrives at the server before the viewer receives a broadcast.
  product.adjusted_price = 8;
  await completeOrder.click();
  await confirmTotal.waitFor();
  assert.equal(sales.length,0);
  await confirmTotal.click();
  await completeOrder.click();
  await viewer.page.getByRole('dialog',{name:/Order saved/}).waitFor();
  assert.equal(sales[0].sale_items[0].unit_price,8);
  assert.equal(sales[0].balance,8);

  product.stock = 30;
  product.adjusted_price = 25;
  broadcast('realtime:kkc-bazaar','catalog');
  await viewer.page.getByRole('button',{name:'Start another order'}).click();
  await viewer.page.setViewportSize({width:390,height:844});
  await viewer.page.getByText('Serving · 30 available',{exact:true}).waitFor();
  const add = viewer.page.getByRole('button',{name:'Add Squid Ball',exact:true});
  await add.click(); await add.click(); await add.click();
  await viewer.page.getByRole('combobox',{name:'Customer name'}).fill('Bundle buyer');
  await viewer.page.getByRole('button',{name:'Unpaid',exact:true}).click();
  assert.equal(await viewer.page.locator('.cart-total strong').textContent(),'₱75.00');
  await inventoryAction('Adjust Selling Price');
  await priceDialog.getByRole('checkbox',{name:'Enable bundle pricing'}).check();
  await priceDialog.getByLabel('Quantity per bundle').fill('2');
  await priceDialog.getByLabel('Bundle price (₱)').fill('40');
  await priceDialog.getByText('Estimated with bundle pricing').waitFor();
  await priceDialog.getByRole('button',{name:'Update Price',exact:true}).click();
  await priceDialog.waitFor({state:'hidden'});
  await viewer.page.getByText('1 × bundle of 2 at ₱40.00',{exact:true}).waitFor();
  assert.equal(await viewer.page.locator('.cart-total strong').textContent(),'₱65.00');
  assert.equal(await completeOrder.isDisabled(),true);
  assert.equal(await viewer.page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth),true);
  await confirmTotal.click();
  await completeOrder.click();
  const receipt = viewer.page.getByRole('region',{name:'Order receipt'});
  await receipt.getByText('1 × bundle of 2 at ₱40.00',{exact:true}).waitFor();
  await receipt.getByText('Customer savings ₱10.00',{exact:true}).waitFor();
  assert.equal(sales.at(-1).balance,65);
  assert.equal(product.stock,27);
  product.adjusted_bundle_prices = [{quantity:2,price:35}];
  await viewer.page.goto(app+'/transactions');
  await viewer.page.getByRole('row').filter({hasText:'Bundle buyer'}).getByRole('button',{name:'View',exact:true}).click();
  await viewer.page.getByRole('dialog').getByText('1 × bundle of 2 at ₱40.00',{exact:true}).waitFor();

  product.serving_size = '2 pieces';
  await viewer.page.goto(app+'/orders/new');
  await status(viewer.page,'Live');
  await viewer.page.getByRole('button',{name:'Add Squid Ball',exact:true}).click();
  product.serving_size = '5 pieces';
  broadcast('realtime:kkc-bazaar','catalog');
  await viewer.page.getByText('New serving size: 5 pieces',{exact:true}).waitFor();
  assert.equal(await completeOrder.isDisabled(),true);
  await confirmTotal.click();
  assert.equal(await completeOrder.isEnabled(),true);

  const estimateCard = (label) => cashier.page.getByRole('region',{name:'Inventory estimates'}).getByRole('article')
    .filter({ has:cashier.page.getByText(label,{exact:true}) }).locator('strong');
  const regularEstimate = estimateCard('Estimated profit at regular prices');
  const bundleEstimate = estimateCard('Estimated profit with bundles');
  await regularEstimate.filter({hasText:'₱351.00'}).waitFor();
  await bundleEstimate.filter({hasText:'₱156.00'}).waitFor();
  assert.equal(await regularEstimate.getAttribute('class'),'stat-value-positive');
  product.stock = 26;
  product.adjusted_bundle_prices = [{quantity:2,price:10}];
  broadcast('realtime:kkc-bazaar','catalog');
  await regularEstimate.filter({hasText:'₱338.00'}).waitFor();
  await bundleEstimate.filter({hasText:'-₱182.00'}).waitFor();
  assert.equal(await bundleEstimate.getAttribute('class'),'stat-value-negative');
  const timeOrigin = await viewer.page.evaluate(() => performance.timeOrigin);
  await inventoryAction('Add stock');
  const restock = cashier.page.getByRole('dialog',{name:'Add stock',exact:true});
  await restock.getByLabel('Pieces to add',{exact:true}).fill('5');
  await restock.getByRole('checkbox',{name:'This is the actual cost I paid.'}).check();
  await restock.getByRole('button',{name:'Record stock',exact:true}).click();
  await viewer.page.getByText('5 pieces · 27 available',{exact:true}).waitFor();
  assert.equal(await viewer.page.evaluate(() => performance.timeOrigin),timeOrigin);
  await regularEstimate.filter({hasText:'₱351.00'}).waitFor();

  const customerInput = viewer.page.getByRole('combobox',{name:'Customer name',exact:true});
  const customerOption = viewer.page.getByRole('option',{name:'Test buyer',exact:true});
  await customerInput.fill('Test');
  await customerOption.waitFor();
  await cashier.page.getByRole('link',{name:'Customers',exact:true}).click();
  const customerActions = cashier.page.getByRole('button',{name:'Actions for Test buyer',exact:true});
  await customerActions.click();
  await cashier.page.getByRole('button',{name:'Archive',exact:true}).click();
  const beforeArchiveReads = [cashier.reads.customers,viewer.reads.customers];
  await cashier.page.getByRole('dialog',{name:'Archive customer?'}).getByRole('button',{name:'Archive',exact:true}).click();
  await cashier.page.getByRole('button',{name:'Active Customers (0)',exact:true}).waitFor();
  await customerOption.waitFor({state:'hidden'});
  assert.deepEqual([cashier.reads.customers,viewer.reads.customers],[beforeArchiveReads[0]+2,beforeArchiveReads[1]+1]);
  await cashier.page.getByRole('button',{name:'Archived (1)',exact:true}).click();
  await customerActions.click();
  await cashier.page.getByRole('button',{name:'Restore',exact:true}).click();
  await cashier.page.getByRole('dialog',{name:'Restore customer'}).getByRole('button',{name:'Restore',exact:true}).click();
  await cashier.page.getByRole('button',{name:'Archived (0)',exact:true}).waitFor();
  await customerInput.fill('Tes');
  await customerOption.waitFor();

  customers.push({id:randomUUID(),name:'Test second buyer',created_at:stamp,archived:false});
  broadcast('realtime:kkc-bazaar','customers');
  const otherOption = viewer.page.getByRole('option',{name:'Test second buyer',exact:true});
  await otherOption.waitFor();
  await cashier.page.getByRole('button',{name:'Active Customers (2)',exact:true}).click();
  const selectPage = cashier.page.getByRole('checkbox',{name:'Select all customers on this page',exact:true});
  await selectPage.check();
  const toolbar = cashier.page.locator('.customer-selection-toolbar');
  await toolbar.getByRole('button',{name:'Archive',exact:true}).click();
  const beforeBulkReads = [cashier.reads.customers,viewer.reads.customers];
  await cashier.page.getByRole('dialog',{name:'Archive 2 selected customers?',exact:true}).getByRole('button',{name:'Archive',exact:true}).click();
  await cashier.page.getByRole('button',{name:'Active Customers (0)',exact:true}).waitFor();
  await Promise.all([customerOption,otherOption].map((option) => option.waitFor({state:'hidden'})));
  assert.deepEqual([cashier.reads.customers,viewer.reads.customers],[beforeBulkReads[0]+1,beforeBulkReads[1]+1]);
  await cashier.page.getByRole('button',{name:'Archived (2)',exact:true}).click();
  await selectPage.check();
  await toolbar.getByRole('button',{name:'Restore',exact:true}).click();
  await cashier.page.getByRole('dialog',{name:'Restore 2 selected customers?',exact:true}).getByRole('button',{name:'Restore',exact:true}).click();
  await cashier.page.getByRole('button',{name:'Archived (0)',exact:true}).waitFor();
  await customerInput.fill('Test');
  await Promise.all([customerOption,otherOption].map((option) => option.waitFor()));

  const manager = await session('admin');
  await Promise.all([cashier.page,manager.page].map((page) => page.goto(app+'/')));
  await Promise.all([cashier.page,manager.page].map((page) => status(page,'Live')));
  const shareValue = (page,value) => page.locator('dd').filter({hasText:new RegExp('^₱'+value)}).first();
  await Promise.all([cashier.page,manager.page].map((page) => shareValue(page,'30\\.00$').waitFor()));
  const card = (page,label,value) => page.locator('.stat').filter({ has:page.getByText(label,{exact:true}) }).getByText(value,{exact:true});
  const adjusted = (page,value) => card(page,'Profit Less Outstanding Receivables',value);
  await adjusted(manager.page,'₱383.00').waitFor();
  const summaryReads = manager.reads.bazaar_product_share_summary;
  contributorShare = 50;
  broadcast('realtime:kkc-bazaar-admin','finance');
  await Promise.all([cashier.page,manager.page].map((page) => shareValue(page,'50\\.00$').waitFor()));
  assert.equal(manager.reads.bazaar_product_share_summary,summaryReads+1);
  await adjusted(manager.page,'₱363.00').waitFor();
  await cashier.page.goto(app+'/reports?tab=profit&event='+event.id);
  await status(cashier.page,'Live');
  await adjusted(cashier.page,'₱363.00').waitFor();
  const profitCard = cashier.page.locator('.stat').filter({ has:cashier.page.getByText('Profit Less Outstanding Receivables',{exact:true}) });
  await profitCard.getByLabel('About this metric').click();
  await profitCard.getByText(/Use Cash and GCash balances/).waitFor();
  const previousSummaryReads = manager.reads.bazaar_financial_summary;
  outstanding = 250;
  broadcast('realtime:kkc-bazaar','orders');
  await Promise.all([cashier.page,manager.page].map((page) => adjusted(page,'₱463.00').waitFor()));
  await card(manager.page,'Net profit','₱763.00').waitFor();
  assert.equal(manager.reads.bazaar_financial_summary,previousSummaryReads+1);
  await cashier.page.getByLabel('Bazaar date').selectOption('');
  await adjusted(cashier.page,'₱463.00').waitFor();
  event.status = 'completed';
  await cashier.page.goto(app+'/bazaars');
  await status(cashier.page,'Live');
  await cashier.page.getByRole('button',{name:'View Bazaar Details',exact:true}).click();
  await adjusted(cashier.page,'₱463.00').waitFor();
  outstanding = 0;
  broadcast('realtime:kkc-bazaar','orders');
  await adjusted(cashier.page,'₱713.00').waitFor();
  await card(cashier.page,'Outstanding Customer Balance','₱0.00').waitFor();
  event.status = 'active';
  await Promise.all([cashier.page,manager.page].map((page) => page.goto(app+'/finance?tab=reimbursements&event='+event.id)));
  await Promise.all([cashier.page,manager.page].map((page) => status(page,'Live')));
  const contribution = 'Total Contributor Profit Share';
  await Promise.all([cashier.page,manager.page].map((page) => card(page,contribution,'₱50.00').waitFor()));
  await manager.page.getByRole('button',{name:'Profit share breakdown',exact:true}).click();
  const expandedShare = manager.page.getByRole('region',{name:'Profit share breakdown',exact:true});
  await expandedShare.getByText('Contributor share · 50%',{exact:true}).waitFor();
  const shareReads = [cashier.reads.bazaar_product_share_summary,manager.reads.bazaar_product_share_summary];
  contributorShare = 60;
  broadcast('realtime:kkc-bazaar','orders');
  await Promise.all([cashier.page,manager.page].map((page) => card(page,contribution,'₱60.00').waitFor()));
  await expandedShare.getByText('₱120.00',{exact:true}).waitFor();
  await card(manager.page,'Outstanding Reimbursement Balance','₱200.00').waitFor();
  assert.deepEqual([cashier.reads.bazaar_product_share_summary,manager.reads.bazaar_product_share_summary],shareReads.map((count) => count+1));
  assert.equal(viewer.reads.bazaar_product_share_summary,undefined);
  assert.deepEqual(errors,[]);
  console.log('Passed: multi-session stock, individual and bulk customer archive and restore, private Realtime, offline recovery, stale cart, mobile receipts, and live profit-sharing breakdowns and receivables.');
} finally {
  await browser.close();
}
