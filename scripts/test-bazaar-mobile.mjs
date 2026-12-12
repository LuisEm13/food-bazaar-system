import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.KKC_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.KKC_PLAYWRIGHT_MODULE).href : 'playwright-core');
const app = process.env.KKC_TEST_APP || 'http://127.0.0.1:4180';
const browser = await chromium.launch({ executablePath:process.env.KKC_CHROMIUM, headless:true });
const width = Number(process.env.KKC_UI_WIDTH || 390);
const height = Number(process.env.KKC_UI_HEIGHT || 844);
const touch = process.env.KKC_UI_TOUCH === 'true' || width < 600;
const keyboardTest = process.env.KKC_KEYBOARD_TEST;
const languageTest = process.env.KKC_LANGUAGE_TEST === 'true';
const draftTest = process.env.KKC_DRAFT_TEST;
const context = await browser.newContext({ viewport:{ width,height }, isMobile:touch, hasTouch:touch, deviceScaleFactor:1 });
if (!languageTest) await context.addInitScript(() => localStorage.setItem('kkc-language','en'));
if (keyboardTest === 'layout') {
  await context.addInitScript(() => Object.defineProperty(window,'visualViewport',{value:undefined}));
}
const page = await context.newPage();
const active = '10000000-0000-4000-8000-000000000001';
const upcoming = '10000000-0000-4000-8000-000000000002';
const complete = '10000000-0000-4000-8000-000000000003';
const userId = '10000000-0000-4000-8000-000000000004';
const expiresAt = Math.floor(Date.now()/1000)+3600;
const fakeUser = { id:userId,email:'admin@example.test',role:'authenticated',aud:'authenticated',app_metadata:{},user_metadata:{},created_at:'2026-11-01T00:00:00Z',email_confirmed_at:'2026-11-01T00:00:00Z' };
const access = Buffer.from('{"alg":"HS256"}').toString('base64url')+'.'+Buffer.from(JSON.stringify({ sub:userId, exp:expiresAt })).toString('base64url')+'.dGVzdA';
const errors = [];
const calls = [];
let pricingMigrationPending = false;
let sharingMigrationPending = false;
let showReimbursementLoss = false;
let rejectDraftSave = false;
const draftRequests = [];
const dateRow = (id,date,status) => ({ id,event_date:date,status,name:'Fixture bazaar',inventory_isolated:true });
const events = [dateRow(upcoming,'2026-12-13','upcoming'),dateRow(active,'2026-12-06','active'),dateRow(complete,'2026-11-29','completed')];
const product = (id,event_id,product_name,stock = 0) => ({ id,event_id,product_name,price:30,stock,description:'',is_active:true,low_stock_threshold:5,configuration:{} });
const products = [
  { ...product('1',active,'French Fries',12), template_id:'template', category_id:'packs', serving_size:'5 pieces', image_path:'fries.png' },
  product('2',upcoming,'Upcoming Hotdog',5),product('3',complete,'Archived Cup',7),product('4',active,'Pending product'),
];
const categories = [
  {id:'drinks',name:'Drinks'},{id:'packs',name:'Packed snacks'},{id:'dessert',name:'Dessert'},{id:'tusok',name:'Tusok-Tusok'},
].map((item) => ({...item,kind:'product',active:true}));
const templates = [{ id:'template',product_name:'Default Hotdog',price:25,is_default:true,archived:false,category_id:'packs',configuration:{ unit:'pieces',units_per_pack:50,units_per_serving:6,bundle_prices:[{quantity:2,price:40}] } }];
const summary = { sales:0,unpaid:0,orders:0,items:0,purchases:0,collected:0,complete_cost:true,cost:0,operating:0,expenses:0,profit:0,gross:0 };
const extraBudgets = [];
const shareFixture = (event_id,expense_id,product_id,product_name,finalized_at = null) => ({
  event_id,expense_id,product_id,product_name,finalized_at,contributor:'Member A',percentage:50,original_advance:200,
  actual_sales:400,cogs:200,gross_profit:200,distributable_profit:200,contributor_share:100,retained_profit:100,
  total_payable:finalized_at ? 300 : 200,reimbursed:0,remaining:finalized_at ? 300 : 200,
});
const shareDraft = shareFixture(active,'fixture-active-advance','1','French Fries');
const shareFinal = {...shareFixture(complete,'fixture-review-advance','3','Archived Cup','2026-11-29T10:00:00Z'),
  percentage:40,actual_sales:450,cogs:150,gross_profit:300,distributable_profit:250,retained_profit:150};
const branding = { logo_path:'logo.png',banner_path:'banner.png',menu_path:'menu.png' };
const previousBazaar = { id:'previous-summary',name:'Imported test bazaar',event_date:'2026-11-29',net_profit:4000,reported_profit:4000,recording_method:'profit_only',profit_deposits:[] };
const financeEntry = { event_id:active,record_date:'2026-11-30',created_at:'2026-11-30T02:00:00Z',method:'Cash' };
const orderProducts = ['Squid Ball','Penoy','Kwek-kwek','Kikiam'];
const resources = {
  profiles:[{ id:userId,display_name:'Test admin',role:'admin',active:true,approval_status:'approved' }],
  bazaar_events:events, products, categories, bazaar_product_templates:templates, previous_bazaar_summaries:[previousBazaar],
  system_settings:[{ id:true,system_name:'KKC Food Bazaar',organization:'KKC Food Bazaar',default_threshold:5,...branding }],
  capital_contributions:[{ ...financeEntry,id:'fixture-capital',contributor:'Capital fixture',kind:'initial',amount:500 }],
  expenses:[
    { ...financeEntry,id:'fixture-expense',name:'Expense fixture',accounting_type:'operating',amount:150 },
    { ...financeEntry,event_id:upcoming,id:'upcoming-operating',name:'Upcoming operating expense',accounting_type:'operating',amount:302 },
    { ...financeEntry,event_id:upcoming,id:'upcoming-stock',name:'Upcoming stock purchase',accounting_type:'stock_purchase',amount:665 },
  ],
  customers:[{ id:'fixture-customer',name:'Order fixture',created_at:financeEntry.created_at }],
  bazaar_reimbursement_payables:[shareDraft,shareFinal].map((share) => ({
    ...share,id:share.expense_id,name:share.product_name,advanced:200,advance_remaining:200,record_date:'2026-11-29',
    recorded_at:financeEntry.created_at,share_percentage:share.percentage,profit_share:share.finalized_at ? 100 : 0,
    profit_share_remaining:share.finalized_at ? 100 : 0,status:'Unpaid',
  })),
  bazaar_reimbursement_payments:[],
  inventory_movements:[], inventory_purchase_batches:[],
  sales:[{ id:'fixture-sale',order_no:6,customer_id:'fixture-customer',customer_name:'Order fixture',event_id:active,created_at:financeEntry.created_at,
    total:80,amount_paid:0,balance:80,status:'unpaid',
    sale_items:orderProducts.map((product_name,index) => ({ id:'line-'+index,product_id:String(index+1),product_name,quantity:1 })) }],
};
if (languageTest) resources.profiles[0].is_super_admin = true;
if (keyboardTest) {
  resources.customers.push(...Array.from({length:7}, (_, index) => ({
    id:`keyboard-customer-${index}`,name:`Order fixture ${index}`,created_at:financeEntry.created_at,
  })));
}

page.on('pageerror',(error) => errors.push(error.message));
await context.route('https://bazaar-test.supabase.co/**',async (route) => {
  const request = route.request();
  const path = new URL(request.url()).pathname;
  if (draftTest && request.method() !== 'OPTIONS') draftRequests.push(path);
  const headers = {
    'access-control-allow-origin':'*',
    'access-control-allow-methods':'GET,POST,PATCH,OPTIONS',
    'access-control-allow-headers':'*',
  };
  if (request.method() === 'OPTIONS') return route.fulfill({ status:204,headers });
  if (pricingMigrationPending && path === '/rest/v1/products' && new URL(request.url()).searchParams.get('select')?.includes('adjusted_price')) {
    return route.fulfill({status:400,headers,json:{code:'42703',message:'column products.adjusted_price does not exist'}});
  }
  let body = [];
  if (path === '/auth/v1/token') {
    body = { access_token:access,refresh_token:'test-refresh',expires_in:3600,token_type:'bearer',user:fakeUser };
  } else if (path === '/auth/v1/logout') {
    calls.push({action:'sign_out'});
    return route.fulfill({status:204,headers});
  } else if (/^\/storage\/v1\/object\/sign\/bazaar-(branding|product-images)\//.test(path)) {
    if (request.method() === 'GET') {
      return route.fulfill({ status:200,headers,contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XcqsAAAAASUVORK5CYII=','base64') });
    }
    if (path.endsWith('/menu.png')) return route.fulfill({ status:404,headers,json:{ message:'Preview unavailable' } });
    body = { signedURL:path.replace('/storage/v1','') + '?token=fixture' };
  } else if (path.startsWith('/rest/v1/rpc/')) {
    const action = path.split('/').at(-1);
    const input = request.postDataJSON();
    calls.push({action,input});
    if (rejectDraftSave && action === 'save_bazaar_produced_product') {
      return route.fulfill({status:400,headers,json:{code:'P0001',message:'Fixture write rejected'}});
    }
    if (draftTest && action === 'bazaar_customer_directory') {
      body = {rows:resources.customers.map((customer) => ({ ...customer, archived:false, count:0,total:0,paid:0,balance:0 }))};
    } else if (action === 'create_date_bazaar') {
      events.unshift(dateRow(input.p_id,input.p_date,'upcoming'));
      products.push(...input.p_products.map(({product_name,...values},index) => ({
        ...product('created-' + index,input.p_id,product_name),...values,
      })));
      body = input.p_id;
    } else if (action === 'bazaar_reusable_lineup') {
      body = ['Previous Fries','Kikiam','Squid Ball'].map((product_name,index) => ({
        id:'copied-'+index,product_name,price:28,configuration:{ unit:'pieces',units_per_pack:50,units_per_serving:6 },
      }));
    } else if (action === 'bazaar_financial_summary') {
      body = input.p_event === upcoming ? { ...summary, operating:302, expenses:967, purchases:665, profit:-302 } : summary;
    } else if (action === 'bazaar_event_budget') {
      const allocations = extraBudgets.filter((entry) => entry.event === input.p_event);
      const additional = allocations.reduce((total,entry) => total + entry.amount,0);
      const spent = input.p_event === active ? 967 : input.p_event === complete ? 1690 : 0;
      body = { fixed:true,starting:1600,additional,spent,remaining:1600+additional-spent,
        product_costs:500,collected:input.p_event === active ? 300 : 0,allocations };
    } else if (action === 'allocate_bazaar_budget') {
      extraBudgets.push({ id:input.p_id,event:input.p_event,amount:Number(input.p_amount),method:input.p_method,reason:input.p_reason,date:'2026-11-30' });
      body = null;
    } else if (action === 'bazaar_available_funds') {
      const cash = 120 + (previousBazaar.profit_deposits.find((item) => item.payment_method === 'Cash')?.amount ?? 0);
      const gcash = 30 + (previousBazaar.profit_deposits.find((item) => item.payment_method === 'GCash')?.amount ?? 0);
      body = { cash,gcash,available:cash+gcash,starting_cash:0,starting_gcash:0,movements:{},outstanding_reimbursements:0 };
    } else if (action === 'deposit_previous_bazaar_profit') {
      previousBazaar.profit_deposits = [['Cash',input.p_cash],['GCash',input.p_gcash]].map(([payment_method,amount]) => ({payment_method,amount:Number(amount),movement_date:'2026-11-30'}));
      body = null;
    } else if (action === 'bazaar_inventory_values') {
      body = products.map((item) => ({ id:item.id, stock_value:item.stock * 15 }));
    } else if (action === 'delete_bazaar_product') {
      const index = products.findIndex((item) => item.id === input.p_product);
      if (products[index]?.stock) return route.fulfill({status:400,headers,json:{code:'P0001',
        message:'This product has stock or linked records. Deactivate it to hide it from ordering.'}});
      if (index >= 0) products.splice(index,1);
      body = null;
    } else if (action === 'save_bazaar_product_with_purchase_funding') {
      const batch = resources.inventory_purchase_batches.find((item) => item.id === input.p_funding.batch);
      assert.ok(batch?.expense);
      const {source,contributor,notes} = input.p_funding;
      Object.assign(batch.expense,{funding_source:source,advance_contributor:contributor,advance_notes:notes});
      const item = products.find((product) => product.id === input.p_product);
      Object.assign(item,input.p_values);
      body = item.id;
    } else if (action === 'receive_bazaar_purchase' && input.p_batch.restock) {
      const item = products.find((product) => product.id === input.p_product && product.event_id === input.p_batch.event);
      assert.ok(item);
      const { quantity,type,pieces_per_pack,pieces_per_serving } = input.p_batch.restock;
      const size = pieces_per_serving ?? 1;
      const next = item.stock * size + (item.loose_pieces ?? 0) + quantity * (type === 'pack' ? pieces_per_pack : 1);
      item.stock = Math.floor(next / size);
      item.loose_pieces = next % size;
      body = item.id;
    } else if (action === 'save_bazaar_produced_product' && input.p_values.category_id === 'tusok') {
      const id = input.p_product ?? 'tusok-ingredient-product';
      const ingredients = input.p_ingredients.map(({name,cost}) => ({name,cost:Number(cost)}));
      products.push({...product(id,input.p_event,input.p_values.product_name,input.p_quantity),category_id:'tusok',
        price:Number(input.p_values.price),serving_size:'1 serving',
        configuration:{unit:'servings',ingredients:ingredients.map(({name,cost}) => ({name,reference_cost:cost}))}});
      resources.inventory_movements.push({id:'tusok-movement',event_id:input.p_event,product_id:id});
      resources.inventory_purchase_batches.push({id:input.p_id,movement_id:'tusok-movement',unit:'servings',ingredients,
        packs:1,units_per_pack:input.p_quantity,units_per_serving:1,servings:input.p_quantity,
        purchase_cost:ingredients.reduce((total,item) => total+item.cost,0),production_cost:Number(input.p_additional_cost)});
      body = id;
    } else if (action === 'bazaar_product_share_summary') {
      if (sharingMigrationPending) return route.fulfill({status:404,headers,json:{code:'PGRST202',message:'Function missing from the schema cache'}});
      const share = [shareDraft,shareFinal].find((item) => item.event_id === input.p_event);
      body = share ? { rows:[share],product_gross:200,direct_costs_and_losses:0,contributor_shares:100,product_earnings:200,
        general_expenses:20,outstanding_advance:200,outstanding_share:share.finalized_at ? 100 : 0,outstanding_total:share.remaining } : { rows:[] };
    } else if (['record_bazaar_contributor_payment','record_bazaar_funded_reimbursement'].includes(action)) {
      const amount = Number(input.p_amount);
      const payable = resources.bazaar_reimbursement_payables.find(({id}) => id === input.p_expense);
      const shareAmount = input.p_allocation === 'share' ? amount : 0;
      if (payable?.finalized_at) {
        payable.reimbursed += amount;
        payable.remaining -= amount;
        payable.profit_share_remaining -= shareAmount;
        payable.status = 'Partially Paid';
      }
      resources.bazaar_reimbursement_payments.push({ id:input.p_id,expense_id:input.p_expense,amount,profit_share_amount:shareAmount,
        method:input.p_method,payment_date:input.p_date,recorded_by:userId,funding_source:input.p_source || 'general' });
      body = null;
    } else if (action === 'bazaar_product_performance') {
      if (pricingMigrationPending) return route.fulfill({status:404,headers,json:{code:'PGRST202',message:'Function missing from the schema cache'}});
      assert.equal(input.p_event,complete);
      body = { rows:[{ id:'3',product_name:'Archived Cup',prepared:10,units_sold:3,remaining:7,remaining_value:70,
        purchase_cost:100,sales_revenue:70,cogs:30,gross_profit:40,margin:57.14,profit_after_direct:40,
        waste_units:0,donated_units:0,deducted_units:0,carried_in_value:0,carried_out_value:0,direct_expenses:0,purchase_corrections:0 },
      ...(showReimbursementLoss ? [{id:'loss-fixture-product',product_name:'Loss fixture',sales_revenue:30,cogs:40,gross_profit:-10,profit_after_direct:-20}] : [])],
        incomplete_orders:0,shared_inventory:false };
    } else if (action === 'complete_date_bazaar') {
      body = null;
    } else if (action === 'delete_test_bazaar') {
      const index = events.findIndex((event) => event.id === input.p_event);
      if (index !== -1) events.splice(index,1);
      body = null;
    } else if (action === 'delete_previous_bazaar') {
      const previous = resources.previous_bazaar_summaries;
      const index = previous.findIndex((record) => record.id === input.p_previous);
      if (index !== -1) {
        previous[index].profit_deposits = [];
        previous.splice(index,1);
      }
      body = null;
    } else if (action === 'search_customer_balances') {
      body = { matches:resources.customers.map(({id,name}) => ({selection:id,name})) };
    }
  } else {
    body = resources[path.split('/').at(-1)] ?? [];
    const params = new URL(request.url()).searchParams;
    for (const column of ['event_id','collection_event_id']) {
      const value = params.get(column);
      if (value?.startsWith('eq.')) body = body.filter((row) => row[column] === value.slice(3));
      if (value === 'is.null') body = body.filter((row) => row[column] == null);
    }
    if (path === '/rest/v1/previous_bazaar_summaries' && request.method() === 'POST') {
      const input = request.postDataJSON();
      calls.push({action:'save_previous_bazaar',input});
      const existing = resources.previous_bazaar_summaries.find((record) => record.id === input.id);
      const record = Object.assign(existing ?? {profit_deposits:[]},input,{net_profit:Number(input.reported_profit)});
      if (!existing) resources.previous_bazaar_summaries.push(record);
      body = [record];
    }
    if (path === '/rest/v1/bazaar_product_templates' && request.method() === 'POST') {
      calls.push({action:'save_template',input:request.postDataJSON()});
      body = [{ id:'new-template', ...request.postDataJSON() }];
    }
    if (path === '/rest/v1/system_settings' && request.method() === 'PATCH') {
      const [column] = Object.keys(request.postDataJSON());
      const expected = new URL(request.url()).searchParams.get(column);
      if (expected === `eq.${body[0][column]}`) {
        Object.assign(body[0],request.postDataJSON());
        calls.push({action:'remove_branding',column});
        body = [{ id:true }];
      } else body = [];
    }
    if (request.headers().accept?.includes('application/vnd.pgrst.object')) body = body[0] ?? null;
  }
  return route.fulfill({ status:200,headers,json:body });
});

async function visible(locator) {
  await locator.waitFor({state:'visible',timeout:10000});
}

async function testDraftRecovery() {
  const started = performance.now();
  await page.goto(app+'/products?event='+active);
  await visible(page.getByText('French Fries',{exact:true}));
  const entryMs = Math.round(performance.now()-started);
  await page.getByRole('button',{name:'Add product',exact:true}).click();
  const draft = page.getByRole('dialog');
  await draft.locator('[name="product_name"]').fill('Draft Graham Bar');
  await draft.locator('[name="category"]').selectOption('dessert');
  await draft.locator('[name="ingredient_name"]').first().fill('Cream');
  await draft.locator('[name="ingredient_cost"]').first().fill('120');
  await draft.getByRole('button',{name:'Add Ingredient',exact:true}).click();
  await draft.locator('[name="ingredient_name"]').nth(1).fill('Graham');
  await draft.locator('[name="ingredient_cost"]').nth(1).fill('30');
  await draft.locator('[name="production_quantity"]').fill('12');
  await draft.locator('[name="price"]').fill('35');
  await page.evaluate(() => { window.fixtureDraftForm = document.querySelector('dialog form'); });
  const other = await context.newPage();
  await other.bringToFront();
  if (process.env.KKC_DRAFT_IDLE_MS) await other.waitForTimeout(Number(process.env.KKC_DRAFT_IDLE_MS));
  await page.bringToFront();
  const beforeRefresh = draftRequests.length;
  const reread = page.waitForResponse((response) => response.url().includes('/rest/v1/bazaar_events'));
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await reread;
  await page.waitForTimeout(500);
  const mounted = await page.evaluate(() => window.fixtureDraftForm === document.querySelector('dialog form'));
  const resets = await draft.count() === 0 || await draft.locator('[name="product_name"]').inputValue() !== 'Draft Graham Bar' ? 1 : 0;
  console.log(JSON.stringify({phase:draftTest,entryMs,reconnectRequests:draftRequests.length-beforeRefresh,formRemounts:mounted ? 0 : 1,resets}));
  await other.close();
  const nav = page.locator('#app-sidebar');
  async function roundTrip() {
    const navigationStarted = performance.now();
    await nav.getByRole('link',{name:'Dashboard',exact:true}).click();
    await page.waitForURL(app+'/');
    await nav.getByRole('link',{name:'Products & Inventory',exact:true}).click();
    await visible(page.getByText('French Fries',{exact:true}));
    console.log(JSON.stringify({phase:draftTest,routeRoundTripMs:Math.round(performance.now()-navigationStarted)}));
  }
  if (draftTest === 'baseline') {
    if (await draft.count()) await draft.getByRole('button',{name:'Cancel',exact:true}).click();
    await roundTrip();
    return;
  }
  assert.ok(mounted);
  assert.equal(resets,0);
  assert.equal(await draft.locator('[name="ingredient_name"]').nth(1).inputValue(),'Graham');
  await page.evaluate(async () => {
    const { supabase } = await import('/src/lib/supabase.js');
    const { error } = await supabase.auth.refreshSession();
    if (error) throw error;
  });
  assert.ok(await page.evaluate(() => window.fixtureDraftForm === document.querySelector('dialog form')));
  await context.setOffline(true);
  await context.setOffline(false);
  assert.equal(await draft.locator('[name="price"]').inputValue(),'35');
  rejectDraftSave = true;
  await draft.getByRole('button',{name:'Save',exact:true}).click();
  await visible(draft.getByText('Fixture write rejected',{exact:true}));
  assert.equal(await draft.locator('[name="price"]').inputValue(),'35');
  rejectDraftSave = false;
  await draft.getByRole('button',{name:'Cancel',exact:true}).click();
  await draft.getByRole('button',{name:'Keep Draft',exact:true}).click();
  await roundTrip();
  await page.getByRole('button',{name:'Add product',exact:true}).click();
  await visible(draft.getByText('Your unsaved draft has been restored.',{exact:true}));
  assert.equal(await draft.locator('[name="ingredient_cost"]').nth(1).inputValue(),'30');
  assert.equal(await draft.locator('[name="price"]').inputValue(),'35');
  assert.equal(await draft.locator('[name="production_quantity"]').inputValue(),'12');
  await draft.getByRole('button',{name:'Cancel',exact:true}).click();
  await draft.getByRole('button',{name:'Keep Draft',exact:true}).click();
  const bazaar = page.locator('.card-toolbar select').first();
  await bazaar.selectOption(upcoming);
  await page.getByRole('button',{name:'Add product',exact:true}).click();
  assert.equal(await draft.locator('[name="product_name"]').inputValue(),'');
  await draft.locator('[name="product_name"]').fill('Draft for later bazaar');
  await draft.getByRole('button',{name:'Cancel',exact:true}).click();
  await draft.getByRole('button',{name:'Keep Draft',exact:true}).click();
  await bazaar.selectOption(active);
  await page.reload();
  await page.getByRole('button',{name:'Add product',exact:true}).click();
  await visible(draft.getByText('Your unsaved draft has been restored.',{exact:true}));
  assert.equal(await draft.locator('[name="product_name"]').inputValue(),'Draft Graham Bar');
  assert.equal(await draft.locator('[name="ingredient_cost"]').first().inputValue(),'');
  await draft.getByRole('button',{name:'Discard Draft',exact:true}).click();
  await page.getByRole('button',{name:'Add product',exact:true}).click();
  assert.equal(await draft.locator('[name="product_name"]').inputValue(),'');
  await draft.locator('[name="product_name"]').fill('Saved draft product');
  await draft.locator('[name="category"]').selectOption('dessert');
  await draft.locator('[name="ingredient_name"]').first().fill('Cream');
  await draft.locator('[name="ingredient_cost"]').first().fill('100');
  await draft.locator('[name="production_quantity"]').fill('12');
  await draft.locator('[name="price"]').fill('35');
  await draft.getByRole('button',{name:'Save',exact:true}).click();
  await draft.waitFor({state:'hidden'});
  await page.getByRole('button',{name:'Add product',exact:true}).click();
  assert.equal(await draft.locator('[name="product_name"]').inputValue(),'');
  await draft.getByRole('button',{name:'Cancel',exact:true}).click();

  await nav.getByRole('link',{name:'New Order',exact:true}).click();
  await page.getByRole('button',{name:'Add French Fries',exact:true}).click();
  await page.getByRole('combobox',{name:'Customer name',exact:true}).fill('Draft order customer');
  await page.locator('[name="notes"]').fill('Draft order note');
  await nav.getByRole('link',{name:'Dashboard',exact:true}).click();
  await nav.getByRole('link',{name:'New Order',exact:true}).click();
  await visible(page.locator('.cart-lines').getByText('French Fries',{exact:true}));
  assert.equal(await page.getByRole('combobox',{name:'Customer name',exact:true}).inputValue(),'Draft order customer');
  assert.equal(await page.locator('[name="notes"]').inputValue(),'Draft order note');
  await page.getByRole('button',{name:'Discard Draft',exact:true}).click();
  assert.equal(await page.locator('.cart-lines li').count(),0);

  const beforeDirectory = draftRequests.length;
  await nav.getByRole('link',{name:'Customers',exact:true}).click();
  await visible(page.getByRole('heading',{name:'Customers',exact:true}));
  await visible(page.getByText('Order fixture',{exact:true}).first());
  assert.ok(draftRequests.slice(beforeDirectory).includes('/rest/v1/rpc/bazaar_customer_directory'));
  assert.ok(!draftRequests.slice(beforeDirectory).includes('/rest/v1/sale_items'));
  assert.ok(!draftRequests.slice(beforeDirectory).includes('/rest/v1/sales'));
  const scopedHistory = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname === '/rest/v1/sales' && url.searchParams.has('customer_id');
  });
  await page.getByRole('button',{name:'Actions for Order fixture',exact:true}).click();
  await page.locator('.row-action-menu:popover-open').getByRole('button',{name:'View',exact:true}).click();
  await scopedHistory;
  await visible(draft.getByRole('heading',{name:'Order history',exact:true}));
  await draft.getByRole('button',{name:'Close dialog',exact:true}).click();
  await page.evaluate(async () => {
    const { supabase } = await import('/src/lib/supabase.js');
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
  });
  await page.waitForURL('**/login');
  assert.equal(await page.evaluate(() => Object.keys(sessionStorage).some((key) => key.startsWith('kkc-draft:v1:'))),false);
}

async function cancelDialog(dialog) {
  await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
  const discard = dialog.getByRole('button',{name:'Discard Draft',exact:true});
  if (await discard.count()) await discard.click();
}

async function openProductActions(row) {
  await row.getByRole('button',{name:/^Actions for /}).click();
  return page.locator('.row-action-menu:popover-open');
}

async function productAction(row, name) {
  await (await openProductActions(row)).getByRole('button',{name,exact:true}).click();
}
async function noPageOverflow() {
  const size = await page.evaluate(() => ({ viewport:window.innerWidth, document:document.documentElement.scrollWidth }));
  assert.ok(size.document <= size.viewport + 1, JSON.stringify(size));
}

async function checkProductLines(container = page) {
  const lines = container.getByRole('row').filter({ hasText:'Order fixture' }).locator('.order-product-line');
  await visible(lines.first());
  assert.deepEqual((await lines.allTextContents()).map((text) => text.trim()),
    ['Squid Ball ×1,','Penoy ×1,','Kwek-kwek ×1,','Kikiam ×1']);
  const styles = await lines.evaluateAll((products) => products.map((line) => {
    const style = getComputedStyle(line);
    return [style.display,style.whiteSpace,line.offsetTop];
  }));
  assert.ok(styles.every(([display,whiteSpace],index) => display === 'block' && whiteSpace === 'nowrap'
    && (index === 0 || styles[index-1][2] < styles[index][2])));
}
async function assertCompactControl(control) {
  const bounds = await control.evaluate((input) => {
    const box = input.getBoundingClientRect();
    const label = input.parentElement.getBoundingClientRect();
    return { width:box.width,height:box.height,centerOffset:Math.abs(box.top + box.height/2 - label.top - label.height/2) };
  });
  assert.ok(bounds.width <= 20 && bounds.height <= 20 && bounds.centerOffset < 1, JSON.stringify(bounds));
}

async function testKeyboard() {
  const shortenedHeight = Math.round(height * 0.5);
  const offset = keyboardTest === 'layout' ? 0 : 25;
  const visibleBottom = offset + shortenedHeight;
  const root = page.locator('html');

  async function viewport(open) {
    if (keyboardTest === 'layout') {
      await page.setViewportSize({width,height:open ? shortenedHeight : height});
    } else {
      // Simulate a keyboard that resizes and pans only the visual viewport.
      await page.evaluate(({open,shortenedHeight,offset}) => {
        const visual = window.visualViewport;
        if (open) {
          Object.defineProperties(visual,{
            height:{ configurable:true,value:shortenedHeight }, offsetTop:{ configurable:true,value:offset },
          });
        } else {
          delete visual.height;
          delete visual.offsetTop;
        }
        visual.dispatchEvent(new Event('resize'));
      },{open,shortenedHeight,offset});
    }
    if (touch && open) await page.locator('html[data-keyboard-open]').waitFor();
    else await page.locator('html[data-keyboard-open]').waitFor({state:'detached'});
  }

  async function aboveKeyboard(locator, top = offset) {
    await visible(locator);
    const element = await locator.elementHandle();
    try {
      await page.waitForFunction(({element,top,visibleBottom}) => {
        const rect = element.getBoundingClientRect();
        return rect.top >= top - 1 && rect.bottom <= visibleBottom + 1;
      },{element,top,visibleBottom},{timeout:3000});
    } catch (error) {
      const box = await locator.boundingBox();
      throw new Error(`${locator} outside visible viewport ${top}–${visibleBottom}: ${JSON.stringify(box)}`,{cause:error});
    } finally {
      await element.dispose();
    }
  }

  await page.goto(app+'/orders/new');
  await page.getByRole('button',{name:'Add French Fries',exact:true}).click();
  const name = page.getByRole('combobox',{name:'Customer name'});
  const notes = page.getByRole('textbox',{name:'Order notes (optional)'});
  const cart = page.locator('.cart-panel');
  const checkout = cart.getByRole('button',{name:'Complete order'});
  await name.fill('Order');
  const suggestions = page.getByRole('listbox',{name:'Matching customers'});
  await visible(suggestions);
  const closedHeight = (await suggestions.boundingBox()).height;
  await viewport(true);
  if (!touch) {
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await root.getAttribute('data-keyboard-open'),null);
    assert.equal((await suggestions.boundingBox()).height,closedHeight);
    await viewport(false);
    return;
  }
  await aboveKeyboard(name);
  await aboveKeyboard(suggestions);
  assert.ok((await suggestions.boundingBox()).height <= closedHeight);
  const option = await suggestions.getByRole('option',{name:'Order fixture',exact:true}).boundingBox();
  assert.ok(option && option.y + option.height <= visibleBottom);
  await page.touchscreen.tap(option.x + option.width/2,option.y + option.height/2);
  assert.equal(await name.inputValue(),'Order fixture');
  await suggestions.waitFor({state:'hidden'});

  await notes.evaluate((input) => input.focus({preventScroll:true}));
  await aboveKeyboard(notes);
  const checkoutScroll = await checkout.evaluate((button,visibleBottom) => {
    const previous = scrollY;
    window.scrollBy(0,button.getBoundingClientRect().bottom - visibleBottom + 15);
    return { previous, scrolled:scrollY };
  },visibleBottom);
  assert.notEqual(checkoutScroll.scrolled,checkoutScroll.previous);
  await aboveKeyboard(checkout);
  assert.equal(await page.evaluate(() => document.activeElement.name),'notes');
  assert.equal(await cart.evaluate((panel) => getComputedStyle(panel).overflowY),'visible');
  assert.equal(await page.evaluate(() => scrollX),0);
  await noPageOverflow();
  await viewport(false);
  assert.equal(await notes.evaluate((input) => input === document.activeElement),true);
  assert.equal(await name.evaluate((input) => input.closest('[data-keyboard-autocomplete]').style.getPropertyValue('--keyboard-suggestions-height')),'');

  await page.goto(app+'/products');
  await page.getByRole('button',{name:'Add product',exact:true}).click();
  const dialog = page.getByRole('dialog');
  const productName = dialog.getByLabel('Product Name',{exact:true});
  await productName.focus();
  const normalDialogHeight = (await dialog.boundingBox()).height;
  await viewport(true);
  await aboveKeyboard(dialog);
  await aboveKeyboard(productName);
  const lastInput = dialog.locator('input:not([type=file]):not([type=hidden]):not([type=checkbox]):not([type=radio])').last();
  await lastInput.evaluate((input) => input.focus({preventScroll:true}));
  await aboveKeyboard(lastInput);
  await viewport(false);
  assert.ok(Math.abs((await dialog.boundingBox()).height - normalDialogHeight) < 2);

  await page.goto(app+'/check-balance');
  await page.getByRole('button',{name:'Pumasok',exact:true}).click();
  const publicName = page.getByLabel('Pangalan Mo');
  await publicName.focus();
  await viewport(true);
  await publicName.fill('Order');
  await aboveKeyboard(publicName);
  await aboveKeyboard(page.getByRole('list',{name:'Mga Nahanap na Customer'}));
  await noPageOverflow();
  await viewport(false);
}

async function testTusokForm() {
  await page.getByRole('button',{name:'Add product',exact:true}).click();
  const dialog = page.getByRole('dialog');
  const category = dialog.locator('select[name="category"]');
  const checkbox = dialog.getByRole('checkbox',{name:'Has Ingredients',exact:true});
  const packs = dialog.getByLabel('Number of Packs',{exact:true});
  const ingredient = dialog.getByLabel('Ingredient 1 name',{exact:true});
  await category.selectOption('dessert');
  await visible(ingredient);
  assert.equal(await checkbox.count(),0);
  assert.equal(await dialog.getByLabel('Cup size').count(),0);
  await category.selectOption('drinks');
  await visible(dialog.getByLabel('Cup size'));
  assert.equal(await checkbox.count(),0);

  await category.selectOption('tusok');
  await visible(packs);
  assert.equal(await checkbox.isChecked(),false);
  await assertCompactControl(checkbox);
  await checkbox.check();
  await visible(ingredient);
  assert.equal(await dialog.getByLabel('Cup size').count(),0);
  await checkbox.uncheck();
  await visible(packs);
  assert.equal(await ingredient.count(),0);
  await dialog.getByLabel('Total Purchase Cost').fill('999');
  await checkbox.check();
  assert.equal(await packs.count(),0);
  await dialog.getByLabel('Product Name',{exact:true}).fill('Kwek-kwek fixture');
  const ingredients = [['Quail Eggs',200],['Flour',30],['Cooking Oil',50],['Sauce',20]];
  for (const [index,[name,cost]] of ingredients.entries()) {
    if (index) await dialog.getByRole('button',{name:'Add Ingredient',exact:true}).click();
    await dialog.getByLabel('Ingredient '+(index+1)+' name',{exact:true}).fill(name);
    await dialog.getByLabel('Ingredient '+(index+1)+' cost',{exact:true}).fill(String(cost));
  }
  await dialog.getByRole('button',{name:'Add Ingredient',exact:true}).click();
  await dialog.getByRole('button',{name:'Remove ingredient 5',exact:true}).click();
  await dialog.getByLabel('Total servings produced',{exact:true}).fill('50');
  await dialog.getByLabel('Regular price (₱)',{exact:true}).fill('20');
  for (const [label,total] of [
    ['Total Production Cost','₱300.00'],['Cost per Serving','₱6.00'],['Profit per Serving','₱14.00'],
    ['Potential Total Sales','₱1,000.00'],['Potential Gross Profit','₱700.00'],
  ]) {
    await visible(dialog.getByText(label,{exact:true}).locator('..').getByText(total,{exact:true}));
  }
  await dialog.getByRole('button',{name:'Save',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  const production = calls.find(({action,input}) => action === 'save_bazaar_produced_product' && input.p_values.category_id === 'tusok').input;
  assert.deepEqual(production.p_ingredients,ingredients.map(([name,cost]) => ({name,cost:String(cost)})));
  assert.deepEqual([production.p_quantity,production.p_cup_size,production.p_additional_cost],[50,null,'0']);

  await page.reload({waitUntil:'domcontentloaded'});
  const row = page.getByRole('row').filter({hasText:'Kwek-kwek fixture'});
  await productAction(row,'Edit');
  assert.equal(await checkbox.isChecked(),true);
  assert.equal(await ingredient.inputValue(),'Quail Eggs');
  assert.equal(await dialog.getByLabel('Ingredient 1 cost',{exact:true}).inputValue(),'200');
  await checkbox.uncheck();
  await visible(packs);
  await visible(dialog.getByText('Use up the remaining servings and loose pieces before changing the costing method.'));
  await cancelDialog(dialog);
  await productAction(row,'Add stock');
  await visible(dialog.getByLabel('Servings to add',{exact:true}));
  assert.equal(await ingredient.count(),0);
  await dialog.getByLabel('Servings to add',{exact:true}).fill('10');
  await visible(dialog.getByText('₱60.00',{exact:true}));
  await dialog.getByRole('checkbox',{name:'This is the actual cost I paid.'}).check();
  await dialog.getByRole('button',{name:'Record stock',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  const restock = calls.find(({action,input}) => action === 'receive_bazaar_purchase' && input.p_product === 'tusok-ingredient-product').input;
  assert.deepEqual([restock.p_batch.restock.type,restock.p_batch.production_cost,restock.p_batch.purchase_cost],['servings',60,0]);
  await visible(row.getByRole('cell',{name:'60',exact:true}));
  await productAction(row,'Add stock');
  await dialog.getByText('Record a detailed production batch',{exact:true}).click();
  assert.equal(await checkbox.isChecked(),true);
  assert.equal(await ingredient.inputValue(),'Quail Eggs');
  assert.equal(await dialog.getByLabel('Ingredient 1 cost',{exact:true}).inputValue(),'');
  await cancelDialog(dialog);
}

async function testQuickStockForm() {
  const item = {...product('quick-hotdog',active,'Restock Hotdog',40),serving_size:'1 piece',
    configuration:{unit:'pieces',units_per_pack:20,units_per_serving:1}};
  products.push(item);
  const disposable = product('disposable-product',active,'Unused Inventory Product');
  products.push(disposable);
  resources.inventory_movements.push({id:'quick-hotdog-movement',event_id:active,product_id:item.id});
  resources.inventory_purchase_batches.push({id:'quick-hotdog-batch',movement_id:'quick-hotdog-movement',unit:'pieces',
    expense_id:'quick-hotdog-expense',created_at:'2026-12-06T02:00:00Z',
    packs:2,units_per_pack:20,units_per_serving:1,purchase_cost:200,production_cost:0,servings:40,
    expense:{method:'Cash',funding_source:'sales',event_id:active}});
  await page.reload({waitUntil:'domcontentloaded'});
  const row = page.getByRole('row').filter({hasText:'Restock Hotdog'});
  await page.getByRole('button',{name:'Add product',exact:true}).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Product Name',{exact:true}).fill(' restock   hotdog ');
  await visible(dialog.getByText('This product already exists in this bazaar.',{exact:false}));
  await dialog.getByRole('button',{name:'Add stock',exact:true}).click();
  await dialog.getByLabel('Packs to add',{exact:true}).fill('2');
  await visible(dialog.getByText('80 Pieces',{exact:true}));
  await visible(dialog.getByText('₱200.00',{exact:true}));
  await dialog.getByRole('button',{name:'Record stock',exact:true}).click();
  await visible(dialog.getByText('Confirm the suggested cost or enter the actual cost.',{exact:true}));
  assert.equal(calls.filter(({action,input}) => action === 'receive_bazaar_purchase' && input.p_product === item.id).length,0);
  await dialog.getByRole('checkbox',{name:'This is the actual cost I paid.'}).check();
  await dialog.getByRole('button',{name:'Record stock',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  await visible(row.getByRole('cell',{name:'80',exact:true}));
  await productAction(row,'Add stock');
  await dialog.locator('select[name="stock_quantity_type"]').selectOption('pieces');
  await dialog.getByLabel('Pieces to add',{exact:true}).fill('10');
  await visible(dialog.getByText('90 Pieces',{exact:true}));
  await visible(dialog.getByText('₱50.00',{exact:true}));
  await dialog.getByText('Cost and funding options',{exact:true}).click();
  await dialog.getByLabel('Actual additional cost (₱)',{exact:true}).fill('55');
  const funding = dialog.locator('select[name="bazaar_funding"]');
  assert.equal(await funding.inputValue(),'sales');
  await funding.selectOption('capital');
  await dialog.getByRole('button',{name:'Record stock',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  await visible(row.getByRole('cell',{name:'90',exact:true}));
  const purchases = calls.filter(({action,input}) => action === 'receive_bazaar_purchase' && input.p_product === item.id).map(({input}) => input.p_batch);
  assert.deepEqual(purchases.map((batch) => [batch.event,batch.restock.type,batch.purchase_cost,batch.funding_source]),
    [[active,'pack',200,'sales'],[active,'pieces',55,'capital']]);
  assert.equal(products.filter((product) => product.id === item.id).length,1);

  const openingBatch = resources.inventory_purchase_batches.find((batch) => batch.id === 'quick-hotdog-batch');
  const movementId = 'later-hotdog-movement';
  resources.inventory_movements.push({id:movementId,event_id:active,product_id:item.id});
  const laterBatch = {...openingBatch,id:'later-hotdog-batch',movement_id:movementId,expense_id:'later-hotdog-expense',
    created_at:'2026-12-06T04:00:00Z',purchase_cost:55,expense:{method:'Cash',funding_source:'capital',event_id:active}};
  resources.inventory_purchase_batches.push(laterBatch);
  await page.reload({waitUntil:'domcontentloaded'});
  await visible(row);
  assert.equal(await row.getByRole('button',{name:'Edit funding',exact:true}).count(),0);
  await productAction(row,'Edit');
  await dialog.getByLabel('Purchase batch',{exact:true}).selectOption(laterBatch.id);
  const source = dialog.getByLabel('Funding source',{exact:true});
  assert.equal(await source.inputValue(),'capital');
  await source.selectOption('personal');
  await dialog.getByLabel('Name of person who advanced funds',{exact:true}).fill('Test contributor');
  await dialog.locator('[name="threshold"]').fill('7');
  await dialog.getByRole('button',{name:'Save',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(laterBatch.expense.advance_contributor,'Test contributor');
  assert.equal(openingBatch.expense.funding_source,'sales');
  assert.equal(Number(item.low_stock_threshold),7);
  await visible(row.getByRole('cell',{name:'90',exact:true}));
  await productAction(row,'Edit');
  await dialog.getByLabel('Purchase batch',{exact:true}).selectOption(laterBatch.id);
  await page.waitForFunction(() => document.querySelector('[name="recorded_funding_source"]')?.value === 'personal');
  await source.selectOption('sales');
  await dialog.getByRole('button',{name:'Save',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(laterBatch.expense.funding_source,'sales');
  assert.equal(laterBatch.expense.advance_contributor,null);

  await productAction(row,'Delete');
  await dialog.getByRole('button',{name:'Delete',exact:true}).click();
  await visible(dialog.getByRole('alert').filter({hasText:'This product has stock or linked records.'}));
  await cancelDialog(dialog);
  await visible(row.getByRole('cell',{name:'90',exact:true}));

  const unusedRow = page.getByRole('row').filter({hasText:disposable.product_name});
  await productAction(unusedRow,'Delete');
  await visible(dialog.getByRole('heading',{name:'Delete product?',exact:true}));
  await cancelDialog(dialog);
  assert.ok(products.includes(disposable));
  await productAction(unusedRow,'Delete');
  await dialog.getByRole('button',{name:'Delete',exact:true}).click();
  await unusedRow.waitFor({state:'hidden'});
  assert.ok(!products.includes(disposable));
}

async function testBazaar() {
  const dashboard = page.getByRole('main');
  await visible(dashboard.getByText('Total Sales',{ exact:true }));
  await visible(dashboard.getByText('Bazaar earnings after expenses and sharing',{exact:true}));
  await visible(dashboard.locator('dd').getByText('₱80.00',{exact:true}));
  for (const shortcut of ['New Order','Add Expense','Open Balance','Record Payment']) {
    assert.equal(await dashboard.getByRole('link',{ name:shortcut,exact:true }).count(),0);
  }
  for (const label of ['Overall bazaar finances','Operating Expenses',"Today's Sales"]) {
    assert.equal(await dashboard.getByText(label,{ exact:true }).count(),0);
  }
  const enterFullscreen = page.getByRole('button',{ name:'Enter fullscreen',exact:true });
  const exitFullscreen = page.getByRole('button',{ name:'Exit fullscreen',exact:true });
  await enterFullscreen.click();
  await visible(exitFullscreen);
  assert.ok(await page.evaluate(() => document.fullscreenElement === document.documentElement));
  await noPageOverflow();
  await exitFullscreen.click();
  await visible(enterFullscreen);
  await enterFullscreen.click();
  await visible(exitFullscreen);
  await page.evaluate(() => document.exitFullscreen());
  await visible(enterFullscreen);

  pricingMigrationPending = true;
  await page.goto(app+'/products');
  await visible(page.getByText('French Fries',{exact:true}));
  await visible(page.getByText('Selling price adjustments will be available after the database update.',{exact:true}));
  const productRow = page.getByRole('row',{name:/French Fries/});
  const priceUnavailable = await openProductActions(productRow);
  assert.equal(await priceUnavailable.getByRole('button',{name:'Adjust Selling Price',exact:true}).count(),0);
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'Product Performance',exact:true}).click();
  await visible(page.getByText('Product Performance will be available after the database update.',{exact:true}));
  await page.goto(app+'/orders/new');
  await visible(page.getByRole('article').filter({hasText:'French Fries'}).getByText('₱30.00',{exact:true}));
  await page.goto(app+'/reports?tab=unpaid');
  await checkProductLines();
  pricingMigrationPending = false;
  await page.goto(app+'/products');
  const priceMenu = await openProductActions(productRow);
  await visible(priceMenu.getByRole('button',{name:'Adjust Selling Price',exact:true}));
  await page.keyboard.press('Escape');
  await visible(productRow.getByRole('cell',{name:'Packed snacks',exact:true}));
  const productLayout = await productRow.locator('.table-product').evaluate((cell) => {
    const thumbnail = cell.querySelector('img').getBoundingClientRect();
    const name = cell.querySelector('strong');
    const text = document.createRange();
    text.selectNodeContents(name);
    return {
      thumbnailWidth:thumbnail.width,
      textStart:text.getBoundingClientRect().left,
      textEnd:text.getBoundingClientRect().right,
      thumbnailEnd:thumbnail.right,
      cellEnd:cell.getBoundingClientRect().right,
    };
  });
  assert.ok(productLayout.thumbnailWidth >= 34 && productLayout.textStart > productLayout.thumbnailEnd
    && productLayout.textEnd <= productLayout.cellEnd + 1, JSON.stringify(productLayout));
  const estimateSummary = page.getByRole('region',{name:'Inventory estimates'});
  const estimateAmount = (label) => estimateSummary.getByRole('article').filter({has:page.getByText(label,{exact:true})}).locator('strong');
  await visible(estimateAmount('Estimated profit at regular prices').filter({hasText:'₱180.00'}));
  await visible(estimateAmount('Estimated profit with bundles').filter({hasText:'₱180.00'}));
  await page.getByLabel('Bazaar date').selectOption(upcoming);
  await visible(estimateAmount('Estimated profit at regular prices').filter({hasText:'₱75.00'}));
  await page.getByLabel('Bazaar date').selectOption(active);
  await noPageOverflow();

  await page.goto(app+'/bazaars');
  await page.getByRole('button',{name:'Create Bazaar',exact:true}).click();
  let modal = page.getByRole('dialog');
  await modal.getByLabel('Bazaar date').fill('2026-12-20');
  await visible(modal.getByRole('radio',{name:'Start from Scratch',exact:true}));
  assert.equal(await modal.getByLabel('Bazaar name').count(),0);
  await modal.getByRole('radio',{name:'Same as Last Bazaar',exact:true}).click();
  await visible(modal.getByRole('checkbox',{name:'Previous Fries',exact:true}));
  const dialogBox = await modal.boundingBox();
  assert.ok(dialogBox.width <= Math.min(550,width - 24) + 1 && dialogBox.height < 600, JSON.stringify(dialogBox));
  for (const control of await modal.locator('input[type=radio], input[type=checkbox]').all()) {
    await assertCompactControl(control);
  }
  const createButton = await modal.getByRole('button',{name:'Create Bazaar',exact:true}).boundingBox();
  assert.ok(createButton.y + createButton.height <= dialogBox.y + dialogBox.height);
  await modal.getByText('Edit configuration',{exact:true}).first().click();
  await visible(modal.getByLabel('Product name',{exact:true}).first());
  await modal.getByRole('radio',{name:'Use Default Products',exact:true}).click();
  await visible(modal.getByText('Default Hotdog',{exact:true}));
  await modal.getByText('Edit configuration',{exact:true}).click();
  assert.equal(await modal.getByLabel('Bundle price (₱)').inputValue(),'40');
  await modal.getByLabel('Bundle price (₱)').fill('39');
  await modal.getByPlaceholder('Find products').fill('Hidden for final review');
  await modal.getByRole('button',{name:'Create Bazaar',exact:true}).click();
  await modal.waitFor({state:'hidden'});
  const created = calls.find((call) => call.action === 'create_date_bazaar').input;
  assert.equal(created.p_date,'2026-12-20');
  assert.equal(created.p_products[0].product_name,'Default Hotdog');
  assert.equal(created.p_products[0].stock,undefined);
  assert.deepEqual(created.p_products[0].configuration.bundle_prices,[{quantity:2,price:39}]);
  await noPageOverflow();

  const eventSelect = page.getByRole('combobox',{name:'Bazaar date',exact:true});
  async function selectedEventIs(id) {
    await page.waitForFunction((selectedId) => {
      const control = [...document.querySelectorAll('.main select')].find((select) => select.labels?.[0]?.innerText.startsWith('Bazaar date'));
      return control?.value === selectedId;
    },id);
    assert.equal(await eventSelect.inputValue(),id);
  }
  await page.waitForFunction(({userId,eventId}) => localStorage.getItem('kkc-selected-bazaar:' + userId) === eventId,{userId,eventId:created.p_id});
  for (const path of ['/','/reports','/transactions','/payments','/finance','/products','/orders/new']) {
    await page.goto(app+path,{waitUntil:'domcontentloaded'});
    await selectedEventIs(created.p_id);
    await noPageOverflow();
  }
  await visible(page.getByText('Orders are only available for the active bazaar.',{exact:true}));
  assert.equal(await page.getByRole('button',{name:'Complete order',exact:true}).count(),0);
  await page.goto(app+'/products',{waitUntil:'domcontentloaded'});
  await visible(page.getByText('Default Hotdog',{exact:true}));
  assert.equal(await page.getByText('French Fries',{exact:true}).count(),0);
  await page.goto(app+'/finance',{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Add Expense',exact:true}).click();
  assert.equal(await modal.getByLabel('Bazaar date').inputValue(),created.p_id);
  await cancelDialog(modal);
  await page.getByRole('button',{name:'Reimbursements / Abono',exact:true}).click();
  await selectedEventIs(created.p_id);
  resources.sales.push({ ...resources.sales[0],id:'older-order',event_id:complete,
    sale_items:[{ id:'older-item',product_id:'older-product',product_name:'Older product',quantity:1,subtotal:30 }],
  });
  await page.goto(app+'/reports?tab=products',{waitUntil:'domcontentloaded'});
  await selectedEventIs(created.p_id);
  await visible(page.getByText('No records in this reporting period',{exact:true}));
  await eventSelect.selectOption('');
  await visible(page.getByRole('cell',{name:'Squid Ball',exact:true}));
  await visible(page.getByRole('cell',{name:'Older product',exact:true}));
  await eventSelect.selectOption(active);
  await visible(page.getByRole('cell',{name:'Squid Ball',exact:true}));
  await page.getByRole('cell',{name:'Older product',exact:true}).waitFor({state:'hidden'});
  const exportDownload = page.waitForEvent('download');
  await page.getByRole('button',{name:'Export CSV',exact:true}).click();
  const exportContent = await readFile(await (await exportDownload).path(),'utf8');
  assert.match(exportContent,/Squid Ball/);
  assert.doesNotMatch(exportContent,/Older product/);
  resources.sales.pop();
  await page.evaluate(() => { window.print = () => {
    document.body.dataset.printedReport = document.querySelector('.report-print')?.textContent;
  }; });
  await page.getByRole('button',{name:'Print report',exact:true}).click();
  assert.match(await page.locator('body').getAttribute('data-printed-report'),/December 6, 2026/);
  await page.getByLabel('Date scope').selectOption('custom');
  const dateRequest = page.waitForRequest((request) => request.url().endsWith('/rpc/bazaar_financial_summary')
    && request.postDataJSON().p_event === active && request.postDataJSON().p_from === '2026-11-30');
  await page.getByLabel('From date',{exact:true}).fill('2026-11-30');
  await dateRequest;
  await page.reload({waitUntil:'domcontentloaded'});
  await selectedEventIs(active);
  const menu = page.getByRole('button',{name:'Open navigation',exact:true});
  if (await menu.isVisible()) await menu.click();
  await page.locator('#app-sidebar').getByRole('link',{name:'Products & Inventory',exact:true}).click();
  await selectedEventIs(active);
  await visible(page.getByText('French Fries',{exact:true}));
  assert.equal(await page.getByText('Upcoming Hotdog',{exact:true}).count(),0);
  await page.getByRole('button',{name:'Add product',exact:true}).click();
  modal = page.getByRole('dialog');
  await modal.getByLabel('Product Name',{exact:true}).fill('Fixture Fries');
  await modal.locator('select[name="category"]').selectOption('packs');
  await modal.getByLabel('Number of Packs').fill('2');
  await modal.getByLabel('Pieces per Pack').fill('50');
  await modal.getByLabel('Pieces per Serving').fill('6');
  await modal.getByLabel('Total Purchase Cost').fill('240');
  await modal.getByLabel('Regular price (₱)').fill('30');
  const enableBundles = modal.getByRole('checkbox',{name:'Enable bundle pricing'});
  const bundleQuantity = modal.getByLabel('Quantity per bundle');
  const bundlePrice = modal.getByLabel('Bundle price (₱)');
  await enableBundles.check();
  await bundleQuantity.fill('2');
  await bundlePrice.fill('50');
  await modal.getByRole('button',{name:'Add bundle',exact:true}).click();
  await bundleQuantity.nth(1).fill('2');
  await bundlePrice.nth(1).fill('45');
  await visible(modal.getByText('Each bundle quantity must be unique.',{exact:true}));
  await modal.getByRole('button',{name:'Remove bundle 2'}).click();
  await modal.getByRole('button',{name:'Add bundle',exact:true}).click();
  await bundleQuantity.nth(1).fill('3');
  await bundlePrice.nth(1).fill('70');
  await visible(modal.getByText('Estimated with bundle pricing',{exact:true}));
  await visible(modal.getByText('100 pcs',{exact:true}));
  await visible(modal.getByText(/4 leftover pieces/));
  assert.equal(await modal.locator('input[name="purchase_event"]').inputValue(),active);
  const saveTemplate = modal.getByRole('checkbox',{name:'Save as reusable product template'});
  await assertCompactControl(saveTemplate);
  await modal.getByText('Save as reusable product template',{exact:true}).click();
  assert.equal(await saveTemplate.isChecked(),true);
  const funding = modal.locator('select[name="purchase_funding"]');
  const percentage = modal.locator('input[name="profit_share_percentage"]');
  assert.equal(await percentage.count(),0);
  await funding.selectOption('personal');
  assert.equal(await percentage.inputValue(),'0');
  await percentage.fill('100.01');
  assert.ok(await percentage.evaluate((input) => input.validity.rangeOverflow));
  await percentage.fill('-1');
  assert.ok(await percentage.evaluate((input) => input.validity.rangeUnderflow));
  await percentage.fill('30');
  await visible(modal.getByText(/Bazaar share 70%/));
  assert.equal(await modal.getByLabel('Original advance',{exact:true}).inputValue(),'₱240.00');
  await modal.locator('[name="advance_contributor"]').fill('Member A');
  await modal.locator('[name="confirm_product_share"]').check();
  sharingMigrationPending = true;
  await modal.getByRole('button',{name:'Save',exact:true}).click();
  await visible(modal.getByText('Profit sharing will be available after the database update.',{exact:true}));
  assert.ok(!calls.some(({action,input}) => action === 'save_bazaar_catalog_product' && input.p_batch?.advance));
  sharingMigrationPending = false;
  await modal.getByRole('button',{name:'Save',exact:true}).click();
  await modal.waitFor({state:'hidden'});
  const savedPack = calls.find(({action,input}) => action === 'save_bazaar_catalog_product' && input.p_batch?.advance).input;
  assert.equal(savedPack.p_batch.advance.profit_share_percentage,'30');
  assert.deepEqual(savedPack.p_values.configuration.bundle_prices,[{quantity:2,price:50},{quantity:3,price:70}]);
  await page.getByRole('button',{name:'Add product',exact:true}).click();
  modal = page.getByRole('dialog');
  await modal.getByLabel('Product Name',{exact:true}).fill('Fixture Mango');
  await modal.locator('select[name="category"]').selectOption('drinks');
  await modal.getByLabel('Ingredient 1 name').fill('Mango');
  await modal.getByLabel('Ingredient 1 cost').fill('60');
  await modal.getByLabel('Total cups produced').fill('10');
  await modal.getByLabel('Cup size').fill('12');
  await modal.getByLabel('Regular price (₱)').fill('35');
  await modal.getByLabel('Additional costs').fill('10');
  await enableBundles.check();
  await bundleQuantity.fill('3');
  await bundlePrice.fill('90');
  await visible(modal.getByText('₱7.00',{exact:true}));
  await assertCompactControl(saveTemplate);
  assert.equal(await percentage.count(),0);
  await funding.selectOption('personal');
  assert.equal(await percentage.inputValue(),'0');
  await percentage.fill('50');
  await visible(modal.getByText(/Bazaar share 50%/));
  assert.equal(await modal.getByLabel('Original advance',{exact:true}).inputValue(),'₱70.00');
  await modal.locator('[name="advance_contributor"]').fill('Member A');
  await modal.locator('[name="confirm_product_share"]').check();
  await modal.getByRole('button',{name:'Save',exact:true}).click();
  await modal.waitFor({state:'hidden'});
  const savedProduction = calls.find(({action}) => action === 'save_bazaar_produced_product').input;
  assert.equal(savedProduction.p_advance.profit_share_percentage,'50');
  assert.deepEqual(savedProduction.p_values.configuration.bundle_prices,[{quantity:3,price:90}]);
  await testTusokForm();
  await testQuickStockForm();
  await productAction(productRow,'Edit');
  const updateTemplate = modal.getByRole('checkbox',{name:'Update Product Master Template'});
  await assertCompactControl(updateTemplate);
  await updateTemplate.check();
  const piecesPerServing = modal.locator('input[name="pieces_per_serving"]');
  assert.equal(await piecesPerServing.inputValue(),'5');
  await piecesPerServing.fill('7');
  await visible(modal.getByText('After saving: 8 whole servings and 4 loose pieces.',{exact:true}));
  await modal.getByRole('button',{name:'Save',exact:true}).click();
  await modal.waitFor({state:'hidden'});
  const resized = calls.find(({action,input}) => action==='save_bazaar_catalog_product' && input.p_values.serving_change).input;
  const { size,before,stock,loose } = resized.p_values.serving_change;
  assert.deepEqual([size,before,stock,loose],[7,5,12,0]);
  assert.equal(resized.p_values.update_template,true);
  await page.getByRole('button',{name:'Product Master List',exact:true}).click();
  const archived = page.getByRole('checkbox',{name:'Show archived templates'});
  await assertCompactControl(archived);
  await archived.check();
  await page.getByRole('button',{name:'Add product template',exact:true}).click();
  modal = page.getByRole('dialog');
  await modal.getByLabel('Product name',{exact:true}).fill('Mango Cup');
  await modal.getByLabel('Default selling price').fill('25');
  await modal.getByLabel('Product setup').selectOption('cups');
  await modal.getByLabel('Cup size').fill('12');
  await modal.getByRole('button',{name:'Add ingredient'}).click();
  await modal.getByRole('button',{name:'Remove ingredient 1'}).click();
  await modal.getByRole('button',{name:'Add ingredient'}).click();
  await modal.getByLabel('Ingredient 1',{exact:true}).fill('Mango');
  await modal.getByLabel('Reference cost 1').fill('20');
  const defaultProduct = modal.getByRole('checkbox',{name:'Default product'});
  await assertCompactControl(defaultProduct);
  await defaultProduct.check();
  const templateBox = await modal.boundingBox();
  const saveButton = modal.getByRole('button',{name:'Save',exact:true});
  const saveBox = await saveButton.boundingBox();
  assert.ok(templateBox.width <= Math.min(620,width - 24) + 1 && saveBox.y + saveBox.height + 8 <= templateBox.y + templateBox.height, JSON.stringify({ templateBox, saveBox }));
  await saveButton.click();
  await modal.waitFor({state:'hidden'});
  const savedTemplate = calls.find((call) => call.action === 'save_template').input;
  assert.equal(savedTemplate.is_default,true);
  assert.equal(savedTemplate.configuration.ingredients[0].name,'Mango');
  await noPageOverflow();

  await page.goto(app+'/orders/new');
  await visible(page.getByText('French Fries',{exact:true}));
  assert.equal(await page.getByText('Upcoming Hotdog',{exact:true}).count(),0);
  assert.equal(await page.getByText('Pending product',{exact:true}).count(),0);
  const notes = page.getByRole('textbox',{ name:'Order notes (optional)',exact:true });
  const customerName = page.getByRole('combobox',{ name:'Customer name',exact:true });
  const matchingCustomer = page.getByRole('option',{name:'Order fixture',exact:true});
  await customerName.fill('o');
  await visible(matchingCustomer);
  await customerName.fill('OrD');
  await visible(matchingCustomer);
  await customerName.fill('rder');
  await matchingCustomer.waitFor({state:'hidden'});
  await customerName.fill('');
  const productSearch = page.getByPlaceholder('Search products');
  await productSearch.fill('Fre');
  await visible(page.getByText('French Fries',{exact:true}));
  await productSearch.fill('rench');
  await page.getByText('French Fries',{exact:true}).waitFor({state:'hidden'});
  await productSearch.fill('');
  await notes.fill('Extra napkins');
  assert.equal(await notes.evaluate((input) => input.tagName),'INPUT');
  assert.equal((await notes.boundingBox()).height,(await customerName.boundingBox()).height);
  const cart = page.locator('.cart-panel');
  assert.deepEqual(await cart.evaluate((panel) => {
    const style = getComputedStyle(panel);
    return [style.overflowY,style.maxHeight];
  }),['visible','none']);
  await cart.getByRole('button',{ name:'Complete order',exact:true }).scrollIntoViewIfNeeded();
  await noPageOverflow();

  await page.goto(app+'/transactions');
  await checkProductLines();
  const transactionSearch = page.getByPlaceholder('Customer or order number');
  const orderRow = page.getByRole('row').filter({hasText:'Order fixture'});
  await transactionSearch.fill('rder');
  await orderRow.waitFor({state:'hidden'});
  await transactionSearch.fill('6');
  await visible(orderRow);
  await transactionSearch.fill('00006');
  await visible(orderRow);
  await noPageOverflow();
  await page.goto(app+'/payments?tab=unpaid');
  await checkProductLines();
  await page.goto(app+'/customers');
  await page.getByRole('button',{name:'Actions for Order fixture',exact:true}).click();
  await page.locator('.row-action-menu:popover-open').getByRole('button',{name:'View',exact:true}).click();
  await checkProductLines(page.getByRole('dialog'));
  await page.goto(app+'/bazaars');
  const upcomingCard = page.locator('.event-card').filter({ has:page.getByRole('heading',{ name:'Bazaar — December 13, 2026',exact:true }) });
  await visible(upcomingCard.getByText('Net profit',{exact:true}).locator('..').getByText('-₱302.00',{exact:true}));
  await visible(upcomingCard.getByText('Expenses',{exact:true}).locator('..').getByText('₱967.00',{exact:true}));
  await upcomingCard.getByRole('button',{name:'View Bazaar Details',exact:true}).click();
  const upcomingOverview = page.getByRole('dialog');
  await visible(upcomingOverview.getByText('Net profit',{exact:true}).locator('..').getByText('-₱302.00',{exact:true}));
  await visible(upcomingOverview.getByText('Expense/Capital',{exact:true}).locator('..').getByText('₱967.00',{exact:true}));
  await upcomingOverview.getByRole('button',{name:'Close dialog'}).click();
  const eventCard = page.locator('.event-card').filter({ has:page.getByRole('heading',{ name:'Bazaar — December 6, 2026',exact:true }) });
  await visible(eventCard.getByText('Capital',{exact:true}).locator('..').getByText('₱1,600.00',{exact:true}));
  await eventCard.getByRole('button',{ name:'View Bazaar Details',exact:true }).click();
  await visible(page.getByRole('dialog').getByText('Net profit',{exact:true}).locator('..').getByText('₱0.00',{exact:true}));
  await page.getByRole('dialog').getByRole('button',{ name:'Transactions',exact:true }).click();
  await checkProductLines(page.getByRole('dialog'));
  await page.goto(app+'/reports?tab=unpaid');
  await checkProductLines();

  const reportPayment = { sale_id:'fixture-sale',paid_at:financeEntry.created_at,collection_event_id:active };
  resources.payments = [
    { ...reportPayment,id:'report-cash',event_id:active,method:'Cash',amount:60 },
    { ...reportPayment,id:'report-cash-refund',event_id:active,method:'Cash',amount:-10 },
    { ...reportPayment,id:'report-gcash',event_id:active,method:'GCash',amount:30 },
    { ...reportPayment,id:'report-other-cash',event_id:complete,method:'Cash',amount:20 },
  ];
  summary.capital = 500;
  const priorFundsRequests = calls.filter(({action}) => action === 'bazaar_available_funds').length;
  await page.goto(app+'/reports?tab=payments');
  const reportCards = page.locator('.report-print article.stat');
  const cardValue = (label,value) => reportCards.filter({has:page.getByText(label,{exact:true})}).getByText(value,{exact:true});
  await visible(cardValue('Capital received','₱1,600.00'));
  await visible(cardValue('Cash order payments','₱50.00'));
  await visible(cardValue('GCash order payments','₱30.00'));
  for (const label of ['Available funds','Available cash','Available GCash']) {
    assert.equal(await reportCards.getByText(label,{exact:true}).count(),0);
  }
  await page.getByRole('combobox',{name:'Bazaar date',exact:true}).selectOption('');
  await visible(cardValue('Cash order payments','₱70.00'));
  await visible(cardValue('Capital received','₱500.00'));
  assert.equal(calls.filter(({action}) => action === 'bazaar_available_funds').length,priorFundsRequests);
  delete resources.payments;
  delete summary.capital;

  await page.goto(app+'/reports?event='+upcoming);
  await visible(cardValue('Capital received','₱1,600.00'));
  await visible(cardValue('Expense/Capital','₱967.00'));
  await visible(cardValue('Net profit','-₱302.00'));
  await page.getByRole('button',{name:'Profit and Loss Report',exact:true}).click();
  const netProfitRow = page.getByRole('row').filter({has:page.getByText('Net profit',{exact:true})});
  await visible(netProfitRow.getByRole('cell',{name:'-₱302.00',exact:true}));
  await page.getByRole('combobox',{name:'Bazaar date',exact:true}).selectOption(active);
  await visible(netProfitRow.getByRole('cell',{name:'₱0.00',exact:true}));
  await page.goto(app+'/reports?event='+upcoming,{waitUntil:'domcontentloaded'});
  await selectedEventIs(upcoming);
  await eventSelect.selectOption(active);
  await page.waitForURL(app+'/reports');
  await page.reload({waitUntil:'domcontentloaded'});
  await selectedEventIs(active);

  await page.goto(app+'/products?event='+complete);
  await visible(page.getByText('Archived Cup',{exact:true}));
  assert.equal(await page.getByRole('button',{name:'Add product',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Add stock',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Adjust Selling Price',exact:true}).count(),0);
  await page.getByRole('button',{name:'Product Performance',exact:true}).click();
  await visible(page.getByRole('cell',{name:'₱40.00',exact:true}));
  await noPageOverflow();
  await page.goto(app+'/reports?tab=product-performance&event='+complete);
  await visible(page.getByRole('cell',{name:'Archived Cup',exact:true}));
  await visible(page.getByRole('columnheader',{name:'Remaining at close',exact:true}));
  await visible(page.getByText('Archived Cup · Member A · Finalized',{exact:true}));
  await page.goto(app+'/reports?tab=profit&event='+complete);
  await visible(page.getByText('Total contributor shares',{exact:true}));
  await page.goto(app+'/bazaars');
  const completedCard = page.locator('.event-card').filter({has:page.getByRole('heading',{name:'Bazaar — November 29, 2026',exact:true})});
  await completedCard.getByRole('button',{name:'View Bazaar Details',exact:true}).click();
  await page.getByRole('dialog').getByRole('button',{name:'Product Performance',exact:true}).click();
  await visible(page.getByRole('dialog').getByRole('cell',{name:'₱40.00',exact:true}));
  await visible(page.getByRole('dialog').getByText('Archived Cup · Member A · Finalized',{exact:true}));
  await page.goto(app+'/finance');
  const funds = page.getByRole('region',{name:'Bazaar budget summary'});
  const bazaarDate = page.getByRole('combobox',{name:'Bazaar date',exact:true});
  await selectedEventIs(complete);
  await bazaarDate.selectOption(active);
  await visible(funds);
  assert.deepEqual(await funds.locator('article p').allTextContents(),['Starting Budget','Budget Spending','Remaining Budget','Collected Sales Payments']);
  assert.deepEqual(await funds.locator('article strong').allTextContents(),['₱1,600.00','₱967.00','₱633.00','₱300.00']);
  assert.equal(await bazaarDate.inputValue(),active);
  await bazaarDate.selectOption(upcoming);
  await visible(funds.getByRole('article').filter({hasText:'Remaining Budget'}).getByText('₱1,600.00',{exact:true}));
  await bazaarDate.selectOption(complete);
  await visible(page.getByText('Spending exceeded the budget by ₱90.00.',{exact:true}));
  await bazaarDate.selectOption('');
  await visible(page.getByText('Choose a bazaar to view its budget',{exact:true}));
  await bazaarDate.selectOption(active);
  const financeTabs = page.getByRole('button',{ name:'Capital/Expenses',exact:true }).locator('..');
  assert.deepEqual(await financeTabs.getByRole('button').allTextContents(),['Capital/Expenses','Reimbursements / Abono']);
  await visible(page.locator('.card-toolbar').getByText('Bazaar date',{exact:true}));
  assert.equal(await page.getByLabel('From date',{exact:true}).count(),0);
  assert.equal(await page.getByLabel('To date',{exact:true}).count(),0);
  const capitalEntry = page.getByRole('cell',{ name:'Capital fixture',exact:true });
  const expenseEntry = page.getByRole('cell',{ name:'Expense fixture',exact:true });
  await visible(capitalEntry);
  await visible(expenseEntry);
  await page.getByRole('combobox',{ name:'Transaction type',exact:true }).selectOption('capital');
  await expenseEntry.waitFor({ state:'hidden' });
  await visible(capitalEntry);
  showReimbursementLoss = true;
  resources.bazaar_reimbursement_payables.push(...[75,25].map((advanced,index) => ({
    id:`loss-fixture-advance-${index}`,name:'Loss fixture',product_id:'loss-fixture-product',product_name:'Loss fixture',
    event_id:complete,contributor:'Member A',status:'Unpaid',record_date:'2026-11-29',
    advanced,remaining:advanced,total_payable:advanced,reimbursed:0,profit_share:0,
  })));
  await financeTabs.getByRole('button',{ name:'Reimbursements / Abono',exact:true }).click();
  await visible(page.getByText('Outstanding Reimbursement Balance',{ exact:true }));
  const reimbursementCard = (label) => page.locator('article.stat').filter({has:page.getByText(label,{exact:true})});
  const contributorProfit = reimbursementCard('Total Contributor Profit Share');
  const retainedProfit = reimbursementCard('Total Bazaar Retained Profit from Personally Funded Products');
  await visible(contributorProfit.getByText('₱100.00',{exact:true}));
  await visible(contributorProfit.getByText(/December 6, 2026.*Includes estimates/));
  const estimatedRow = page.getByRole('row',{name:/French Fries/});
  await visible(estimatedRow.getByRole('cell',{name:/₱100.00 \(50%\).*Estimated/}));
  await estimatedRow.getByRole('button',{name:'Profit share breakdown',exact:true}).click();
  const expandedProfit = page.getByRole('region',{name:'Profit share breakdown',exact:true});
  const detail = (parent,label) => parent.getByText(label,{exact:true}).locator('..').locator('dd');
  assert.equal(await detail(expandedProfit,'Total contributor payable').textContent(),'₱200.00');
  assert.equal(await detail(expandedProfit,'Finalized profit share (50%)').textContent(),'₱0.00');
  await page.getByRole('combobox',{name:'Bazaar date',exact:true}).selectOption('');
  await visible(page.getByText('Member A · Remaining payable ₱600.00',{exact:true}));
  const payableRow = page.getByRole('row',{name:/Archived Cup/});
  await visible(payableRow.getByRole('cell',{name:'₱100.00 (40%)',exact:true}));
  await visible(contributorProfit.getByText('₱200.00',{exact:true}));
  await visible(retainedProfit.getByText('₱230.00',{exact:true}));
  await page.getByRole('row',{name:/Loss fixture/}).first().getByRole('button',{name:'Profit share breakdown',exact:true}).click();
  await visible(expandedProfit.getByText('No profit-share agreement is recorded for this product.',{exact:true}));
  await visible(detail(expandedProfit,'Total distributable product profit').getByText('-₱20.00',{exact:true}));
  const shareRequests = () => calls.filter(({action}) => action === 'bazaar_product_share_summary').length;
  const requestsBeforeOpening = shareRequests();
  await payableRow.getByRole('button',{name:'View details and payments',exact:true}).click();
  const reimbursement = page.getByRole('dialog');
  const finalizedProfit = reimbursement.getByRole('region',{name:'Profit share breakdown',exact:true});
  await visible(finalizedProfit.getByText('Finalized',{exact:true}));
  assert.equal(await detail(finalizedProfit,'Actual product sales').textContent(),'₱450.00');
  assert.equal(await detail(finalizedProfit,'Direct costs and inventory losses').textContent(),'₱50.00');
  assert.equal(await detail(finalizedProfit,'Total distributable product profit').textContent(),'₱250.00');
  assert.equal(await detail(finalizedProfit,'Finalized profit share (40%)').textContent(),'+ ₱100.00');
  await visible(finalizedProfit.getByText('Bazaar share · 60%',{exact:true}));
  await visible(finalizedProfit.getByText('Contributor share · 40%',{exact:true}));
  assert.equal(shareRequests(),requestsBeforeOpening);
  await page.evaluate(() => {
    localStorage.setItem('kkc-language','fil');
    window.dispatchEvent(new StorageEvent('storage',{key:'kkc-language'}));
  });
  await visible(reimbursement.getByText('Kabuuang Tubong Paghahatian',{exact:true}));
  await visible(reimbursement.getByRole('heading',{name:'Detalye ng Hatian sa Tubo',exact:true}));
  await page.evaluate(() => {
    localStorage.setItem('kkc-language','en');
    window.dispatchEvent(new StorageEvent('storage',{key:'kkc-language'}));
  });
  await reimbursement.getByRole('button',{name:'Close dialog',exact:true}).click();
  await payableRow.getByRole('button',{name:'Reimburse',exact:true}).click();
  await reimbursement.getByLabel('Payment allocation').selectOption('share');
  await reimbursement.locator('[name="amount"]').fill('65');
  await reimbursement.getByLabel('Payment method').selectOption('GCash');
  await visible(reimbursement.getByText('The selected fund is insufficient. The amount remains payable.',{exact:true}));
  await reimbursement.getByLabel('Payment method').selectOption('Cash');
  await reimbursement.getByRole('button',{name:'Record payment',exact:true}).click();
  await visible(reimbursement.getByRole('cell',{name:'₱65.00',exact:true}).first());
  await visible(detail(finalizedProfit,'Already paid').getByText('₱65.00',{exact:true}));
  await visible(detail(finalizedProfit,'Remaining payable').getByText('₱235.00',{exact:true}));
  const payout = calls.find(({action}) => action === 'record_bazaar_contributor_payment').input;
  assert.deepEqual([payout.p_expense,payout.p_method,payout.p_amount,payout.p_allocation],['fixture-review-advance','Cash','65','share']);
  await reimbursement.getByRole('button',{name:'Close dialog',exact:true}).click();
  await page.getByRole('row',{name:/French Fries/}).getByRole('button',{name:'Reimburse',exact:true}).click();
  const payoutSource = reimbursement.getByRole('combobox',{name:'Funding source',exact:true});
  await payoutSource.locator('option[value="budget"]').waitFor({state:'attached'});
  await payoutSource.selectOption('budget');
  await reimbursement.getByLabel('Payment allocation').selectOption('advance');
  await reimbursement.locator('[name="amount"]').fill('25');
  await reimbursement.getByRole('button',{name:'Record payment',exact:true}).click();
  await visible(reimbursement.getByRole('cell',{name:'Allocated bazaar budget',exact:true}));
  const budgetPayout = calls.find(({action}) => action === 'record_bazaar_funded_reimbursement').input;
  assert.deepEqual([budgetPayout.p_source,budgetPayout.p_allocation,budgetPayout.p_amount],['budget','advance','25']);
  await reimbursement.getByRole('button',{name:'Close dialog',exact:true}).click();
  showReimbursementLoss = false;
  await financeTabs.getByRole('button',{ name:'Capital/Expenses',exact:true }).click();
  await visible(capitalEntry);
  await visible(expenseEntry);
  await page.goto(app+'/finance?tab=expenses');
  await visible(expenseEntry);
  assert.equal(await capitalEntry.count(),0);
  await page.getByRole('button',{name:'Add Expense',exact:true}).click();
  modal = page.getByRole('dialog');
  await visible(modal.getByLabel('Date',{exact:true}));
  await cancelDialog(modal);
  assert.equal(await page.getByRole('button',{name:'Overall Opening Balance',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Open Balance',exact:true}).count(),0);
  await page.getByRole('button',{name:'Add Funds',exact:true}).click();
  modal = page.getByRole('dialog');
  await visible(modal.getByRole('heading',{name:'Add Funds',exact:true}));
  await modal.getByLabel('Amount (₱)',{exact:true}).fill('100');
  await modal.getByRole('combobox',{name:'Source account',exact:true}).selectOption('GCash');
  await modal.getByLabel('Reason',{exact:true}).fill('Additional packaging');
  await modal.getByRole('button',{name:'Add funds',exact:true}).click();
  await modal.waitFor({state:'hidden'});
  const budgetAllocation = calls.find(({action}) => action === 'allocate_bazaar_budget').input;
  assert.deepEqual([budgetAllocation.p_event,budgetAllocation.p_amount,budgetAllocation.p_method],[active,'100','GCash']);
  await visible(funds.getByText('₱733.00',{exact:true}));
  await page.getByText('Additional budget allocations',{exact:true}).click();
  await visible(page.getByText(/General funds \(GCash\).*Additional packaging/));
  await noPageOverflow();
  await page.goto(app+'/finance?tab=capital&new=1');
  await visible(modal.getByRole('heading',{name:'Add Funds',exact:true}));
  await cancelDialog(modal);
  await page.goto(app+'/bazaars');
  await page.getByRole('button',{name:'Complete Bazaar',exact:true}).click();
  modal = page.getByRole('dialog');
  await visible(modal.getByText('Actual product purchases',{exact:true}));
  await visible(modal.getByText('Remaining Budget',{exact:true}));
  await modal.locator('fieldset').filter({hasText:'French Fries'}).locator('select').first().selectOption('waste');
  await modal.getByLabel('Quantity',{exact:true}).fill('2');
  await modal.getByLabel('Reason',{exact:true}).fill('Fixture closing loss');
  await visible(modal.locator('dd').getByText('₱85.00',{exact:true}).first());
  await modal.locator('[name="confirm_profit_sharing"]').check();
  const reviewedCheckbox = modal.getByRole('checkbox',{name:/reviewed the remaining stock/});
  await assertCompactControl(reviewedCheckbox);
  await modal.getByText('I reviewed the remaining stock and financial summary.',{exact:true}).click();
  assert.equal(await reviewedCheckbox.isChecked(),true);
  await modal.getByRole('button',{name:'Complete Bazaar',exact:true}).click();
  await modal.waitFor({state:'hidden'});
  const reviewed = calls.find((call) => call.action === 'complete_date_bazaar').input;
  assert.equal(reviewed.p_event,active);
  assert.equal(reviewed.p_review['1'].expected,12);
  assert.equal(reviewed.p_review['1'].action,'waste');
  assert.equal(reviewed.p_review.confirm_profit_sharing,true);
  assert.deepEqual(reviewed.p_review.reviewed_profit_shares['1'],{
    expense:shareDraft.expense_id,percentage:50,mixed:false,profit:170,paid:0,payable:200,
  });
  assert.ok(!calls.some(({ action }) => action === 'bazaar_unallocated_funds'));
  const testBazaar = page.locator('article').filter({ has:page.getByRole('heading',{name:'Bazaar — December 20, 2026',exact:true}) });
  await testBazaar.getByRole('button',{name:'Delete Bazaar',exact:true}).click();
  await visible(modal.getByText(/permanently removes/));
  await cancelDialog(modal);
  assert.ok(!calls.some(({ action }) => action === 'delete_test_bazaar'));
  await testBazaar.getByRole('button',{name:'Delete Bazaar',exact:true}).click();
  await modal.getByRole('button',{name:'Delete Bazaar',exact:true}).click();
  await testBazaar.waitFor({state:'hidden',timeout:10000});
  assert.equal(calls.find(({ action }) => action === 'delete_test_bazaar').input.p_event,created.p_id);
  const importedBazaar = page.locator('article').filter({ has:page.getByRole('heading',{name:'Nov 29, 2026',exact:true}) });
  await importedBazaar.getByRole('button',{name:'View event',exact:true}).click();
  await visible(modal.getByRole('heading',{name:'Nov 29, 2026',exact:true}));
  await modal.getByRole('button',{name:'Close dialog',exact:true}).click();
  await importedBazaar.getByRole('button',{name:'Edit',exact:true}).click();
  assert.equal(await modal.locator('[name="event_date"]').inputValue(),'2026-11-29');
  assert.equal(await modal.locator('[name="name"]').count(),0);
  await cancelDialog(modal);
  await page.getByRole('button',{name:'Add Previous Bazaar',exact:true}).click();
  await modal.locator('[name="event_date"]').fill('2026-11-22');
  await modal.locator('[name="reported_profit"]').fill('200');
  await modal.getByRole('button',{name:'Save previous bazaar',exact:true}).click();
  await visible(page.getByRole('heading',{name:'Nov 22, 2026',exact:true}));
  const imported = calls.find(({action}) => action === 'save_previous_bazaar').input;
  assert.deepEqual([imported.event_date,imported.name],['2026-11-22','2026-11-22']);
  await importedBazaar.getByRole('button',{name:'Add to Available Funds',exact:true}).click();
  await modal.getByLabel('Cash (₱)',{exact:true}).fill('1500');
  await modal.getByRole('button',{name:'Add net profit',exact:true}).click();
  await visible(modal.getByRole('alert'));
  await modal.getByLabel('GCash (₱)',{exact:true}).fill('2500');
  await modal.getByRole('button',{name:'Add net profit',exact:true}).click();
  await visible(importedBazaar.getByText('Net profit added',{exact:true}));
  assert.equal(await importedBazaar.getByRole('button',{name:'Add to Available Funds',exact:true}).count(),0);
  assert.deepEqual(calls.find(({ action }) => action === 'deposit_previous_bazaar_profit').input,{
    p_previous:previousBazaar.id,p_cash:'1500',p_gcash:'2500',
  });
  await importedBazaar.getByRole('button',{name:'Edit',exact:true}).click();
  const importedDate = modal.locator('[name="event_date"]');
  assert.equal(await importedDate.getAttribute('max'),'2026-11-30');
  await importedDate.fill('2026-11-28');
  await modal.getByRole('button',{name:'Save changes',exact:true}).click();
  const correctedBazaar = page.locator('article').filter({has:page.getByRole('heading',{name:'Nov 28, 2026',exact:true})});
  await visible(correctedBazaar.getByText('Net profit added',{exact:true}));
  assert.equal(calls.filter(({action}) => action === 'deposit_previous_bazaar_profit').length,1);
  await page.goto(app+'/reports?tab=cash');
  await eventSelect.selectOption('');
  const closingFunds = page.getByRole('row').filter({hasText:'Closing available funds'});
  await visible(closingFunds.getByText('₱4,150.00',{exact:true}));
  await page.goto(app+'/bazaars');
  await correctedBazaar.getByRole('button',{name:'Delete',exact:true}).click();
  await visible(modal.getByText('The posted profit will be deducted from Available Funds.',{exact:true}));
  await visible(modal.getByText('₱1,500.00',{exact:true}));
  await visible(modal.getByText('₱2,500.00',{exact:true}));
  await modal.getByRole('button',{name:'Delete Previous Bazaar',exact:true}).click();
  await correctedBazaar.waitFor({state:'hidden',timeout:10000});
  await page.goto(app+'/reports?tab=cash');
  await eventSelect.selectOption('');
  await visible(closingFunds.getByText('₱150.00',{exact:true}));

  const savedKey = 'kkc-selected-bazaar:' + userId;
  await page.evaluate((key) => localStorage.setItem(key,'unavailable-event'),savedKey);
  await page.goto(app+'/reports?event=unavailable-event',{waitUntil:'domcontentloaded'});
  await selectedEventIs(active);
  const normalEvents = [...events];
  const near = dateRow('10000000-0000-4000-8000-000000000005','2099-12-01','upcoming');
  const far = dateRow('10000000-0000-4000-8000-000000000006','2099-12-07','upcoming');
  events.splice(0,events.length,far,near,normalEvents.find((event) => event.id === complete));
  await page.reload({waitUntil:'domcontentloaded'});
  await selectedEventIs(near.id);
  events.splice(0,2);
  await page.reload({waitUntil:'domcontentloaded'});
  await selectedEventIs(complete);
  events.splice(0,events.length);
  await page.reload({waitUntil:'domcontentloaded'});
  await visible(page.getByText('Choose a bazaar to view its reports.',{exact:true}));
  assert.equal(await eventSelect.inputValue(),'unselected');
  events.push(...normalEvents);

  await page.goto(app+'/settings');
  await visible(page.getByRole('img',{name:'Current logo'}));
  await visible(page.getByText('Preview unavailable',{exact:true}));
  await page.getByRole('button',{name:'Remove logo'}).click();
  await cancelDialog(modal);
  assert.equal(resources.system_settings[0].logo_path,branding.logo_path);
  for (const [label,column] of [['logo','logo_path'],['original bazaar banner','banner_path'],['original menu poster','menu_path']]) {
    const remove = page.getByRole('button',{name:'Remove ' + label,exact:true});
    await remove.click();
    await modal.getByRole('button',{name:'Remove',exact:true}).click();
    await remove.waitFor({state:'hidden',timeout:10000});
    assert.equal(resources.system_settings[0][column],null);
  }
  assert.deepEqual(calls.filter(({ action }) => action === 'remove_branding').map(({ column }) => column),Object.keys(branding));
  assert.equal(resources.system_settings[0].organization,'KKC Food Bazaar');
  await page.getByRole('button',{name:'Edit settings'}).click();
  assert.equal(await modal.locator('input[type=file]').count(),3);
  await cancelDialog(modal);
  await noPageOverflow();
  await page.addInitScript(() => {
    Object.defineProperty(Element.prototype,'requestFullscreen',{
      value:() => Promise.reject(new Error('Fullscreen blocked by browser')),
    });
  });
  await page.reload();
  await enterFullscreen.click();
  await visible(page.getByText('Fullscreen is unavailable in this browser or window.',{ exact:true }));
  await visible(enterFullscreen);
  await page.addInitScript(() => Object.defineProperty(document,'fullscreenEnabled',{ value:false }));
  await page.reload();
  await visible(page.getByRole('link',{ name:'Account settings',exact:true }));
  assert.equal(await enterFullscreen.count(),0);
  await noPageOverflow();

  const navigation = page.getByRole('button',{name:'Open navigation',exact:true});
  if (await navigation.isVisible()) await navigation.click();
  const logout = page.locator('#app-sidebar').getByRole('button',{name:'Logout',exact:true});
  const confirmation = page.getByRole('dialog',{name:'Logout',exact:true});
  await logout.click();
  await visible(confirmation.getByText('Are you sure you want to logout?',{exact:true}));
  await cancelDialog(confirmation);
  await confirmation.waitFor({state:'hidden'});
  assert.equal(page.url(),app+'/settings');
  assert.equal(calls.filter(({action}) => action === 'sign_out').length,0);
  await logout.click();
  await confirmation.getByRole('button',{name:'Logout',exact:true}).click();
  await page.waitForURL(app+'/login');
  assert.equal(calls.filter(({action}) => action === 'sign_out').length,1);
}

async function testLocalization() {
  const publicPages = [
    ['/login','Magandang araw!','Welcome back'], ['/sign-up','Mag-sign Up','Sign up'],
    ['/forgot-password','Nakalimutan ang Password Mo?','Forgot your password?'],
    ['/reset-password','Ilagay ang Password Mo','Set your password'],
    ['/check-balance','Tingnan ang Iyong Utang','Check Your Balance'],
    ['/account-approval','Aprubahan ang Account','Approve Account'],
  ];
  const managementPages = [
    ['/orders/new','Bagong Order','New Order'], ['/transactions','Mga Transaksyon','Transactions'],
    ['/customers','Mga Customer','Customers'], ['/products','Produkto at Stocks','Products & Inventory'],
    ['/payments','Bayad at Utang','Payments & Unpaid Orders'], ['/finance','Puhunan at Gastos','Capital & Expenses'],
    ['/bazaars','Mga Nakaraang Bazaar','Bazaar History'], ['/reports','Ulat ng Benta at Kita','Sales & Financial Reports'],
    ['/settings','Settings','Settings'], ['/users','Mga Account','User Management'],
  ];
  async function checkPages(pages, language) {
    for (const [route, filipino, english] of pages) {
      await page.goto(app+route);
      if (route === '/check-balance') await page.getByRole('button',{name:'Pumasok',exact:true}).click();
      await visible(page.getByRole('heading',{level:1,name:language === 'fil' ? filipino : english,exact:true}));
      assert.equal(await page.locator('html').getAttribute('lang'),language + '-PH');
      await noPageOverflow();
    }
  }
  await checkPages(publicPages,'fil');
  await page.goto(app+'/login');
  const initialDocument = await page.evaluate(() => performance.timeOrigin);
  assert.equal(await page.getByRole('combobox',{name:/^(Wika|Language)$/}).count(),0);
  await page.getByRole('link',{name:'Tingnan ang Utang Ko',exact:true}).click();
  await page.getByRole('button',{name:'Pumasok',exact:true}).click();
  await visible(page.getByRole('heading',{name:'Tingnan ang Iyong Utang',exact:true}));
  assert.equal(await page.evaluate(() => performance.timeOrigin),initialDocument);
  const tagalogPages = publicPages.filter(([route]) => ['/login','/check-balance'].includes(route));
  await page.evaluate(() => localStorage.setItem('kkc-language','en'));
  await checkPages(tagalogPages,'fil');
  assert.equal(await page.evaluate(() => localStorage.getItem('kkc-language')),'en');
  await page.evaluate(() => localStorage.setItem('kkc-language','fil'));
  await page.goto(app+'/login');
  const loginEmail = page.getByLabel('Email address');
  const rememberMe = page.getByRole('checkbox',{name:'Tandaan Ako'});
  await loginEmail.fill('admin@example.test');
  await rememberMe.check();
  await page.reload();
  assert.equal(await rememberMe.isChecked(),true);
  assert.equal(await loginEmail.inputValue(),'admin@example.test');
  await rememberMe.uncheck();
  assert.equal(await loginEmail.inputValue(),'admin@example.test');
  await page.reload();
  assert.equal(await rememberMe.isChecked(),false);
  assert.equal(await loginEmail.inputValue(),'');
  await loginEmail.fill('admin@example.test');
  await page.locator('input[name="password"]').fill('fixture-password');
  await page.getByText('Tandaan Ako').click();
  await page.getByRole('button',{name:'Mag-login',exact:true}).click();
  await page.waitForURL(app+'/');
  await visible(page.getByText('Kabuuang Benta',{exact:true}).first());
  await visible(page.getByText('Totoong kita di kasama yung utang',{exact:true}));
  await visible(page.getByText('Malinis na kita matapos ibawas ang hindi pa nakokolektang bayad.',{exact:true}));
  await checkPages(managementPages,'fil');
  await page.goto(app+'/reports');
  await visible(page.getByText('Kita Bawas Utang',{exact:true}));
  await page.goto(app+'/customers');
  await visible(page.getByRole('button',{name:'Mga Aktibong Customer (1)',exact:true}));
  await page.getByRole('button',{name:'Mga aksyon para kay Order fixture',exact:true}).click();
  await page.locator('.row-action-menu:popover-open').getByRole('button',{name:'I-archive',exact:true}).click();
  const archive = page.getByRole('dialog',{name:'I-archive ang customer?',exact:true});
  await visible(archive.getByText('Mawawala ang customer sa active list, pero mananatili ang kanyang transactions, bayad, at purchase history. Maaari mo siyang ibalik anumang oras.',{exact:true}));
  await archive.getByRole('button',{name:'Kanselahin',exact:true}).click();
  await page.getByRole('button',{name:'Mga aksyon para kay Order fixture',exact:true}).click();
  await page.locator('.row-action-menu:popover-open').getByRole('button',{name:'Alisin',exact:true}).click();
  const remove = page.getByRole('dialog',{name:'Permanenteng alisin ang customer?',exact:true});
  await visible(remove.getByText('Hindi maaaring i-remove ang customer dahil mayroon siyang na-record na transactions o bayad. Maaari mo siyang i-archive o i-edit.',{exact:true}));
  await remove.getByRole('button',{name:'Kanselahin',exact:true}).click();
  await page.goto(app+'/products');
  await visible(page.getByText('Tantiyang Tubo sa Regular na Presyo',{exact:true}));
  await visible(page.getByText('Tantiyang Tubo Gamit ang Bundle',{exact:true}));
  await visible(page.getByText('Posibleng tubo kapag nabenta ang lahat ng natitirang stocks gamit ang bundle pricing.',{exact:true}));
  await page.getByRole('button',{name:'Baguhin ang Presyo',exact:true}).first().click();
  const priceDialog = page.getByRole('dialog',{name:'Baguhin ang Presyo',exact:true});
  await visible(priceDialog.getByText('Orihinal na Presyo ng Benta',{exact:true}));
  await priceDialog.getByLabel('Bagong Presyo ng Benta',{exact:true}).fill('10');
  await visible(priceDialog.getByText('Posibleng Benta sa Natitirang Stocks',{exact:true}));
  await priceDialog.getByRole('button',{name:'Kanselahin',exact:true}).click();
  await priceDialog.waitFor({state:'hidden'});
  await page.getByRole('button',{name:'Magdagdag ng Produkto',exact:true}).click();
  const productDialog = page.getByRole('dialog');
  await visible(productDialog.getByText('Pinagmulan ng Pera',{exact:true}));
  const funding = productDialog.locator('select[name="purchase_funding"]');
  assert.equal(await funding.locator('option[value="personal"]').textContent(),'Abono');
  await funding.selectOption('personal');
  await productDialog.getByLabel('Share ng Nag-abono sa Tubo (%)',{exact:true}).fill('50');
  await visible(productDialog.getByText(/Kabuuang Hatian sa Tubo.*Share ng Bazaar 50%/));
  await productDialog.locator('select[name="category"]').selectOption('tusok');
  const ingredients = productDialog.getByRole('checkbox',{name:'May Ingredients',exact:true});
  assert.equal(await ingredients.isChecked(),false);
  await ingredients.check();
  await visible(productDialog.locator('input[name="production_quantity"]'));
  assert.equal(await productDialog.locator('input[name="cup_size"]').count(),0);
  await productDialog.getByRole('button',{name:'Kanselahin',exact:true}).click();
  await page.goto(app+'/bazaars');
  await page.getByRole('button',{name:'I-delete ang Bazaar',exact:true}).first().click();
  const deleteDialog = page.getByRole('dialog',{name:'I-delete ang Bazaar',exact:true});
  await visible(deleteDialog.getByText(/Permanenteng aalisin ang mga order, bayad, gastos, pondo, at stocks/));
  await deleteDialog.getByRole('button',{name:'Kanselahin',exact:true}).click();
  await page.goto(app+'/transactions');
  await visible(page.getByRole('cell',{name:'Order fixture',exact:true}));
  await visible(page.getByRole('columnheader',{name:'Customer',exact:true}));
  await visible(page.getByRole('cell',{name:'Hindi pa Bayad',exact:true}));
  await page.goto(app+'/reports?tab=product-performance&event='+complete);
  await visible(page.getByRole('heading',{name:'Kita sa Bawat Produkto',exact:true}));
  await visible(page.getByRole('columnheader',{name:'Gastos sa Nabenta',exact:true}));

  await page.goto(app+'/settings');
  await page.getByLabel('Wika',{exact:true}).selectOption('en');
  await page.reload();
  await visible(page.getByLabel('Language',{exact:true}));
  assert.equal(await page.getByLabel('Language',{exact:true}).inputValue(),'en');
  await checkPages(managementPages,'en');
  await checkPages(tagalogPages.filter(([route]) => route === '/check-balance'),'fil');
  assert.equal(await page.evaluate(() => localStorage.getItem('kkc-language')),'en');
  await page.getByRole('link',{name:'Bumalik sa Login',exact:true}).click();
  await page.waitForURL(app+'/');
  await visible(page.getByText('Total Sales',{exact:true}).first());
  assert.equal(await page.locator('html').getAttribute('lang'),'en-PH');
  console.log('Passed Tagalog Login and Check My Balance, English management preference and persistence, translated report labels, and preserved customer names at ' + width + 'px.');
}

try {
  if (languageTest) {
    await testLocalization();
  } else {
    await page.goto(app+'/login');
    await page.getByLabel('Email address').fill('admin@example.test');
    await page.locator('input[name="password"]').fill('fixture-password');
    await page.getByText('Tandaan Ako').click();
    assert.equal(await page.getByRole('button',{name:'Ipadala Ulit ang Verification Email'}).count(),0);
    await page.getByRole('button',{name:'Mag-login',exact:true}).click();
    await page.waitForURL(app+'/');
    if (keyboardTest) {
      await testKeyboard();
      console.log(`Passed keyboard layout at ${width}×${height} (${touch ? keyboardTest : 'desktop'}).`);
    } else if (draftTest) {
      await testDraftRecovery();
    } else {
      await testBazaar();
      console.log('Passed at ' + width + '×' + height + ': fullscreen, product lists, ordering, inventory, finance, Bazaar History, and settings.');
    }
  }
  assert.deepEqual(errors,[]);
} finally {
  await browser.close();
}
