import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.KKC_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.KKC_PLAYWRIGHT_MODULE).href : 'playwright-core');
const app = process.env.KKC_TEST_APP || 'http://127.0.0.1:4180';
const browser = await chromium.launch({ executablePath:process.env.KKC_CHROMIUM, headless:true });
const width = Number(process.env.KKC_UI_WIDTH || 390);
const height = Number(process.env.KKC_UI_HEIGHT || 844);
const touch = process.env.KKC_UI_TOUCH === 'true' || width < 600;
const keyboardTest = process.env.KKC_KEYBOARD_TEST;
const context = await browser.newContext({ viewport:{ width,height }, isMobile:touch, hasTouch:touch, deviceScaleFactor:1 });
if (keyboardTest === 'layout') {
  await context.addInitScript(() => Object.defineProperty(window,'visualViewport',{value:undefined}));
}
const page = await context.newPage();
const active = '10000000-0000-4000-8000-000000000001';
const upcoming = '10000000-0000-4000-8000-000000000002';
const complete = '10000000-0000-4000-8000-000000000003';
const userId = '10000000-0000-4000-8000-000000000004';
const expiresAt = Math.floor(Date.now()/1000)+3600;
const fakeUser = { id:userId,email:'admin@example.test',role:'authenticated',aud:'authenticated',app_metadata:{},user_metadata:{},created_at:'2026-11-01T00:00:00Z' };
const access = Buffer.from('{"alg":"HS256"}').toString('base64url')+'.'+Buffer.from(JSON.stringify({ sub:userId, exp:expiresAt })).toString('base64url')+'.dGVzdA';
const errors = [];
const calls = [];
const dateRow = (id,date,status) => ({ id,event_date:date,status,name:'Fixture bazaar',inventory_isolated:true });
const events = [dateRow(upcoming,'2026-12-13','upcoming'),dateRow(active,'2026-12-06','active'),dateRow(complete,'2026-11-29','completed')];
const product = (id,event_id,product_name,stock = 0) => ({ id,event_id,product_name,price:30,stock,description:'',is_active:true,low_stock_threshold:5,configuration:{} });
const products = [{ ...product('1',active,'French Fries',12), template_id:'template' },product('2',upcoming,'Upcoming Hotdog',5),product('3',complete,'Archived Cup',7),product('4',active,'Pending product')];
const categories = [{ id:'drinks',name:'Drinks',kind:'product',active:true },{ id:'packs',name:'Packed snacks',kind:'product',active:true }];
const templates = [{ id:'template',product_name:'Default Hotdog',price:25,is_default:true,archived:false,category_id:'packs',configuration:{ unit:'pieces',units_per_pack:50,units_per_serving:6 } }];
const summary = { sales:0,unpaid:0,orders:0,items:0,purchases:0,collected:0,complete_cost:true,cost:0,operating:0,expenses:0,profit:0,gross:0 };
const branding = { logo_path:'logo.png',banner_path:'banner.png',menu_path:'menu.png' };
const previousBazaar = { id:'previous-summary',name:'Imported test bazaar',event_date:'2026-11-29',net_profit:4000,recording_method:'profit_only',profit_deposits:[] };
const financeEntry = { event_id:active,record_date:'2026-11-30',created_at:'2026-11-30T02:00:00Z',method:'Cash' };
const orderProducts = ['Squid Ball','Penoy','Kwek-kwek','Kikiam'];
const resources = {
  profiles:[{ id:userId,display_name:'Test admin',role:'admin',active:true }],
  bazaar_events:events, products, categories, bazaar_product_templates:templates, previous_bazaar_summaries:[previousBazaar],
  system_settings:[{ id:true,system_name:'KKC Food Bazaar',organization:'KKC Food Bazaar',default_threshold:5,...branding }],
  capital_contributions:[{ ...financeEntry,id:'fixture-capital',contributor:'Capital fixture',kind:'initial',amount:500 }],
  expenses:[{ ...financeEntry,id:'fixture-expense',name:'Expense fixture',accounting_type:'operating',amount:150 }],
  customers:[{ id:'fixture-customer',name:'Order fixture',created_at:financeEntry.created_at }],
  sales:[{ id:'fixture-sale',order_no:6,customer_id:'fixture-customer',customer_name:'Order fixture',event_id:active,created_at:financeEntry.created_at,
    total:80,amount_paid:0,balance:80,status:'unpaid',
    sale_items:orderProducts.map((product_name,index) => ({ id:'line-'+index,product_id:String(index+1),product_name,quantity:1 })) }],
};
if (keyboardTest) {
  resources.customers.push(...Array.from({length:7}, (_, index) => ({
    id:`keyboard-customer-${index}`,name:`Order fixture ${index}`,created_at:financeEntry.created_at,
  })));
}

page.on('pageerror',(error) => errors.push(error.message));
await context.route('https://bazaar-test.supabase.co/**',async (route) => {
  const request = route.request();
  const path = new URL(request.url()).pathname;
  const headers = {
    'access-control-allow-origin':'*',
    'access-control-allow-methods':'GET,POST,PATCH,OPTIONS',
    'access-control-allow-headers':'*',
  };
  if (request.method() === 'OPTIONS') return route.fulfill({ status:204,headers });
  let body = [];
  if (path === '/auth/v1/token') {
    body = { access_token:access,refresh_token:'test-refresh',expires_in:3600,token_type:'bearer',user:fakeUser };
  } else if (path.startsWith('/storage/v1/object/sign/bazaar-branding/')) {
    if (request.method() === 'GET') {
      return route.fulfill({ status:200,headers,contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XcqsAAAAASUVORK5CYII=','base64') });
    }
    if (path.endsWith('/menu.png')) return route.fulfill({ status:404,headers,json:{ message:'Preview unavailable' } });
    body = { signedURL:path.replace('/storage/v1','') + '?token=fixture' };
  } else if (path.startsWith('/rest/v1/rpc/')) {
    const action = path.split('/').at(-1);
    const input = request.postDataJSON();
    calls.push({action,input});
    if (action === 'create_date_bazaar') {
      events.unshift(dateRow(input.p_id,input.p_date,'upcoming'));
      body = input.p_id;
    } else if (action === 'bazaar_reusable_lineup') {
      body = ['Previous Fries','Kikiam','Squid Ball'].map((product_name,index) => ({
        id:'copied-'+index,product_name,price:28,configuration:{ unit:'pieces',units_per_pack:50,units_per_serving:6 },
      }));
    } else if (action === 'bazaar_financial_summary') {
      body = summary;
    } else if (action === 'bazaar_available_funds') {
      const cash = 120 + (previousBazaar.profit_deposits.find((item) => item.payment_method === 'Cash')?.amount ?? 0);
      const gcash = 30 + (previousBazaar.profit_deposits.find((item) => item.payment_method === 'GCash')?.amount ?? 0);
      body = { cash,gcash,available:cash+gcash,outstanding_reimbursements:0 };
    } else if (action === 'deposit_previous_bazaar_profit') {
      previousBazaar.profit_deposits = [['Cash',input.p_cash],['GCash',input.p_gcash]].map(([payment_method,amount]) => ({payment_method,amount:Number(amount)}));
      body = null;
    } else if (action === 'bazaar_inventory_values') {
      body = products.map((item) => ({ id:item.id, stock_value:item.stock * 15 }));
    } else if (action === 'complete_date_bazaar') {
      body = null;
    } else if (action === 'delete_test_bazaar') {
      const index = events.findIndex((event) => event.id === input.p_event);
      if (index !== -1) events.splice(index,1);
      body = null;
    } else if (action === 'search_customer_balances') {
      body = { matches:resources.customers.map(({id,name}) => ({selection:id,name})) };
    }
  } else {
    body = resources[path.split('/').at(-1)] ?? [];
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
  const publicName = page.getByLabel('Your name');
  await publicName.focus();
  await viewport(true);
  await publicName.fill('Order');
  await aboveKeyboard(publicName);
  await aboveKeyboard(page.getByRole('list',{name:'Matching customers'}));
  await noPageOverflow();
  await viewport(false);
}

async function testBazaar() {
  const dashboard = page.getByRole('main');
  await visible(dashboard.getByText('Total Sales',{ exact:true }));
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
  await modal.getByRole('button',{name:'Create Bazaar',exact:true}).click();
  await modal.waitFor({state:'hidden'});
  const created = calls.find((call) => call.action === 'create_date_bazaar').input;
  assert.equal(created.p_date,'2026-12-20');
  assert.equal(created.p_products[0].product_name,'Default Hotdog');
  assert.equal(created.p_products[0].stock,undefined);
  await noPageOverflow();

  await page.goto(app+'/products');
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
  await modal.getByLabel('Selling Price').fill('30');
  await visible(modal.getByText('100 pcs',{exact:true}));
  await visible(modal.getByText(/4 leftover pieces/));
  assert.equal(await modal.locator('input[name="purchase_event"]').inputValue(),active);
  const saveTemplate = modal.getByRole('checkbox',{name:'Save as reusable product template'});
  await assertCompactControl(saveTemplate);
  await modal.getByText('Save as reusable product template',{exact:true}).click();
  assert.equal(await saveTemplate.isChecked(),true);
  await modal.getByRole('button',{name:'Cancel',exact:true}).click();
  await page.getByRole('button',{name:'Add product',exact:true}).click();
  modal = page.getByRole('dialog');
  await modal.locator('select[name="category"]').selectOption('drinks');
  await modal.getByLabel('Ingredient 1 name').fill('Mango');
  await modal.getByLabel('Ingredient 1 cost').fill('60');
  await modal.getByLabel('Total cups produced').fill('10');
  await modal.getByLabel('Cup size').fill('12');
  await modal.getByLabel('Selling price per cup').fill('35');
  await modal.getByLabel('Additional costs').fill('10');
  await visible(modal.getByText('₱7.00',{exact:true}));
  await assertCompactControl(saveTemplate);
  await modal.getByRole('button',{name:'Cancel',exact:true}).click();
  await page.getByRole('row',{name:/French Fries/}).getByRole('button',{name:'Edit',exact:true}).click();
  const updateTemplate = modal.getByRole('checkbox',{name:'Update Product Master Template'});
  await assertCompactControl(updateTemplate);
  await updateTemplate.check();
  await modal.getByRole('button',{name:'Cancel',exact:true}).click();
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
  await page.getByRole('row').filter({ hasText:'Order fixture' }).getByRole('button',{ name:'View',exact:true }).click();
  await checkProductLines(page.getByRole('dialog'));
  await page.goto(app+'/bazaars');
  const eventCard = page.locator('.event-card').filter({ has:page.getByRole('heading',{ name:'Bazaar — December 6, 2026',exact:true }) });
  await eventCard.getByRole('button',{ name:'View Bazaar Details',exact:true }).click();
  await page.getByRole('dialog').getByRole('button',{ name:'Transactions',exact:true }).click();
  await checkProductLines(page.getByRole('dialog'));
  await page.goto(app+'/reports?tab=unpaid');
  await checkProductLines();

  await page.goto(app+'/products?event='+complete);
  await visible(page.getByText('Archived Cup',{exact:true}));
  assert.equal(await page.getByRole('button',{name:'Add product',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Add stock',exact:true}).count(),0);
  await page.goto(app+'/finance');
  const funds = page.getByRole('region',{name:'Funds summary'});
  for (const label of ['Overall Cash','Overall GCash','Total available funds']) {
    await visible(funds.getByText(label,{exact:true}));
  }
  assert.equal(await funds.getByText('Unallocated capital ledger',{exact:true}).count(),0);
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
  await financeTabs.getByRole('button',{ name:'Reimbursements / Abono',exact:true }).click();
  await visible(page.getByText('Outstanding Reimbursement Balance',{ exact:true }));
  await financeTabs.getByRole('button',{ name:'Capital/Expenses',exact:true }).click();
  await visible(capitalEntry);
  await visible(expenseEntry);
  await page.goto(app+'/finance?tab=expenses');
  await visible(expenseEntry);
  assert.equal(await capitalEntry.count(),0);
  await page.getByRole('button',{name:'Add Expense',exact:true}).click();
  modal = page.getByRole('dialog');
  await visible(modal.getByLabel('Date',{exact:true}));
  await modal.getByRole('button',{name:'Cancel',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'Overall Opening Balance',exact:true}).count(),0);
  const openBalance = page.locator('button.primary').and(page.getByRole('button',{name:'Open Balance',exact:true}));
  await openBalance.click();
  modal = page.getByRole('dialog');
  await visible(modal.getByRole('heading',{name:'Set Opening Balance',exact:true}));
  assert.equal(await modal.locator('select[name="event"]').inputValue(),active);
  await visible(modal.getByLabel('Effective date'));
  await modal.getByRole('button',{name:'Cancel',exact:true}).click();
  await noPageOverflow();
  await page.goto(app+'/finance?tab=capital&new=1');
  await visible(modal.getByRole('heading',{name:'Set Opening Balance',exact:true}));
  await modal.getByRole('button',{name:'Cancel',exact:true}).click();
  await page.goto(app+'/bazaars');
  await page.getByRole('button',{name:'Complete Bazaar',exact:true}).click();
  modal = page.getByRole('dialog');
  await visible(modal.getByText('Actual product purchases',{exact:true}));
  const reviewedCheckbox = modal.getByRole('checkbox',{name:/reviewed the remaining stock/});
  await assertCompactControl(reviewedCheckbox);
  await modal.getByText('I reviewed the remaining stock and financial summary.',{exact:true}).click();
  assert.equal(await reviewedCheckbox.isChecked(),true);
  await modal.getByRole('button',{name:'Complete Bazaar',exact:true}).click();
  await modal.waitFor({state:'hidden'});
  const reviewed = calls.find((call) => call.action === 'complete_date_bazaar').input;
  assert.equal(reviewed.p_event,active);
  assert.equal(reviewed.p_review['1'].expected,12);
  assert.equal(reviewed.p_review['1'].action,'keep');
  assert.ok(!calls.some(({ action }) => action === 'bazaar_unallocated_funds'));
  const testBazaar = page.locator('article').filter({ has:page.getByRole('heading',{name:'Bazaar — December 20, 2026',exact:true}) });
  await testBazaar.getByRole('button',{name:'Delete Bazaar',exact:true}).click();
  await visible(modal.getByText(/permanently removes/));
  await modal.getByRole('button',{name:'Cancel',exact:true}).click();
  assert.ok(!calls.some(({ action }) => action === 'delete_test_bazaar'));
  await testBazaar.getByRole('button',{name:'Delete Bazaar',exact:true}).click();
  await modal.getByRole('button',{name:'Delete Bazaar',exact:true}).click();
  await testBazaar.waitFor({state:'hidden',timeout:10000});
  assert.equal(calls.find(({ action }) => action === 'delete_test_bazaar').input.p_event,created.p_id);
  const importedBazaar = page.locator('article').filter({ has:page.getByRole('heading',{name:'Imported test bazaar',exact:true}) });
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
  await page.goto(app+'/finance');
  await visible(funds.getByText('₱4,150.00',{exact:true}));
  await page.goto(app+'/settings');
  await visible(page.getByRole('img',{name:'Current logo'}));
  await visible(page.getByText('Preview unavailable',{exact:true}));
  await page.getByRole('button',{name:'Remove logo'}).click();
  await modal.getByRole('button',{name:'Cancel',exact:true}).click();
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
  await modal.getByRole('button',{name:'Cancel',exact:true}).click();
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
}

try {
  await page.goto(app+'/login');
  await page.getByLabel('Email address').fill('admin@example.test');
  await page.locator('input[name="password"]').fill('fixture-password');
  await page.getByText('Remember me').click();
  assert.equal(await page.getByRole('button',{name:'Resend verification email'}).count(),0);
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.waitForURL(app+'/');
  if (keyboardTest) {
    await testKeyboard();
    console.log(`Passed keyboard layout at ${width}×${height} (${touch ? keyboardTest : 'desktop'}).`);
  } else {
    await testBazaar();
    console.log('Passed at ' + width + '×' + height + ': fullscreen, product lists, ordering, inventory, finance, Bazaar History, and settings.');
  }
  assert.deepEqual(errors,[]);
} finally {
  await browser.close();
}
