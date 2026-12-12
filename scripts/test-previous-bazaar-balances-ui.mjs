import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

const { chromium } = await import(process.env.KKC_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.KKC_PLAYWRIGHT_MODULE).href : 'playwright-core');
const app = process.env.KKC_TEST_APP || 'http://127.0.0.1:4180';
const browser = await chromium.launch({ executablePath:process.env.KKC_CHROMIUM, headless:true });
const width = Number(process.env.KKC_UI_WIDTH || 1280);
const context = await browser.newContext({ viewport:{ width,height:900 }, isMobile:width < 600, hasTouch:width < 600 });
await context.addInitScript(() => localStorage.setItem('kkc-language','en'));
const stamp = '2022-11-03T00:00:00Z';
const profile = { id:randomUUID(),display_name:'Fixture Admin',account_email:'admin@example.test',
  email_confirmed_at:stamp,active:true,approval_status:'approved',role:'admin' };
const session = {
  user:{ ...profile,email:profile.account_email,aud:'authenticated',user_metadata:{},app_metadata:{} },
  access_token:Buffer.from('{"alg":"HS256"}').toString('base64url') + '.'
    + Buffer.from(JSON.stringify({ sub:profile.id,exp:Math.floor(Date.now()/1000)+3600 })).toString('base64url') + '.dGVzdA',
  refresh_token:'fixture',expires_at:Math.floor(Date.now()/1000)+3600,
};
const customer = { id:randomUUID(), name:'Alex Fixture', contact:'09171234567', archived:false, created_at:stamp };
const unusedCustomer = { id:randomUUID(),name:'Incorrect Name Fixture',archived:false,created_at:stamp };
const protectedCustomer = { id:randomUUID(),name:'Pending payment fixture',archived:false,created_at:stamp };
const customers = [customer,unusedCustomer,protectedCustomer];
const protectedIds = new Set([customer.id,protectedCustomer.id]);
let protectOnRemove;
const event = { id:randomUUID(), name:'Bazaar · Nov 1, 2022', event_date:'2022-11-01', status:'completed', created_at:stamp };
const summary = { id:randomUUID(), name:'November 29', event_date:'2022-11-01', recording_method:'profit_only', net_profit:4000 };
const sale = { id:randomUUID(), order_no:15, customer_id:customer.id, customer_name:'Order fixture', event_id:event.id, created_at:stamp,
  total:50, amount_paid:15, balance:35, status:'partial', sale_items:[] };
const payment = { id:randomUUID(), sale_id:sale.id, event_id:event.id, paid_at:stamp, amount:15, method:'Cash' };
const bazaarEvents = [event];
const sales = [sale];
const orderPayments = [payment];
const debtReceipts = [];
const opening = { id:randomUUID(), event_id:event.id, effective_date:event.event_date, cash:1000, gcash:0 };
const capital = [
  { id:randomUUID(), event_id:event.id, record_date:event.event_date, contributor:'Opening Balance', kind:'initial', amount:1000, method:'Cash', opening_funds_id:opening.id },
  { id:randomUUID(), event_id:event.id, record_date:event.event_date, contributor:'Opening Balance returned', kind:'return', amount:512, method:'Cash', opening_return_ledger_id:randomUUID() },
];
const expenses = [70,60,200,80,78].map((amount) => ({
  id:randomUUID(), event_id:event.id, record_date:event.event_date, accounting_type:'stock_purchase', funding_source:'capital', method:'Cash', amount,
}));
const reimbursement = { id:randomUUID(), expense_id:expenses[0].id, payment_date:event.event_date, method:'GCash', amount:30 };
const previous = { id:randomUUID(), customer_id:customer.id, bazaar_date:'2022-10-01', created_at:stamp,
  opening_balance:50,collected:0,balance:50,status:'unpaid' };
const balances = [previous];
const collections = [];
const calls = [];
const errors = [];
await context.addInitScript((fixture) => localStorage.setItem('sb-bazaar-test-auth-token',JSON.stringify(fixture)),session);
const page = await context.newPage();
page.on('pageerror',(error) => errors.push(error.message));
const headers = { 'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET, POST, PATCH, OPTIONS' };
const duplicateName = 'A customer with this name already exists. Check Active and Archived customers.';
const report = { sales:0,collected:0,unpaid:0,expenses:0,profit:0,complete_cost:true };
await context.route('https://bazaar-test.supabase.co/**',async (route) => {
  const request = route.request();
  if (request.method() === 'OPTIONS') return route.fulfill({ status:204,headers });
  const key = new URL(request.url()).pathname.split('/').at(-1);
  const respond = (json) => route.fulfill({ json,headers });
  if (key === 'profiles') return respond(profile);
  if (key === 'user') return respond(session.user);
  if (key === 'system_settings') return respond({ id:true,system_name:'KKC Food Bazaar' });
  if (key === 'customers') {
    if (request.method() === 'POST') {
      return route.fulfill({ status:400,headers,json:{ code:'BZ002',message:duplicateName } });
    }
    if (request.method() === 'PATCH') {
      const data = request.postDataJSON();
      calls.push({ key,data });
      Object.assign(customer,data);
      return respond(customer);
    }
    return respond(customers);
  }
  if (key === 'delete_bazaar_customer') {
    const data = request.postDataJSON();
    calls.push({ key,data });
    if ([customer.id,protectedCustomer.id].includes(data.p_customer)) return route.fulfill({ status:400,headers,json:{ code:'P0001',message:'This customer has linked records. Edit their name to correct it.' } });
    const index = customers.findIndex((item) => item.id===data.p_customer);
    if (index>=0) customers.splice(index,1);
    return respond(null);
  }
  if (key === 'manage_bazaar_customers') {
    const data = request.postDataJSON();
    calls.push({key,data});
    const targets = customers.filter(({id,archived}) => data.p_ids.includes(id) && archived === data.p_archived);
    if (data.p_action === 'preview_remove') return respond(targets.map(({id,name}) => ({id,name,protected:protectedIds.has(id)})));
    if (data.p_action === 'remove') {
      if (protectOnRemove) { protectedIds.add(protectOnRemove); protectOnRemove = null; }
      if (targets.some(({id}) => protectedIds.has(id))) return route.fulfill({status:400,headers,json:{
        code:'BZ003',message:'Some customers now have financial records. Review the updated list before removing anyone.',
      }});
      for (const target of targets) customers.splice(customers.indexOf(target),1);
    } else for (const target of targets) target.archived = data.p_action === 'archive';
    return respond(targets.length);
  }
  if (key === 'bazaar_events') return respond(bazaarEvents);
  if (key === 'previous_bazaar_summaries') return respond([summary]);
  if (key === 'sales') return respond(sales);
  if (key === 'payments') return respond(orderPayments);
  if (key === 'bazaar_customer_payment_receipts') return respond(debtReceipts);
  if (key === 'record_customer_debt_payment') {
    const input = request.postDataJSON();
    calls.push({key,data:input});
    const receipt = {id:input.p_request,customer_name:customer.name, recorded_by_name:profile.display_name, paid_at:new Date().toISOString(),
      method:input.p_method,amount:Number(input.p_amount),reference:input.p_reference,remaining:85,allocations:[]};
    for (const entry of input.p_expected) {
      const row = (entry.kind === 'order' ? sales : balances).find((row) => row.id === entry.id);
      const pay = {id:randomUUID(),customer_payment_id:receipt.id,paid_at:receipt.paid_at,event_id:row.event_id,
        amount:entry.amount,method:receipt.method};
      row.balance -= entry.amount;
      row.status = row.balance ? 'partial' : 'paid';
      receipt.allocations.push({...entry,order_no:row.order_no ?? null});
      if (entry.kind === 'order') {
        row.amount_paid += entry.amount;
        orderPayments.push({...pay,sale_id:row.id});
      } else {
        row.collected += entry.amount;
        collections.push({...pay,balance_id:row.id,bazaar_date:row.bazaar_date,customer_id:row.customer_id});
      }
    }
    debtReceipts.push(receipt);
    return respond(receipt);
  }
  if (key === 'bazaar_opening_funds') return respond([opening]);
  if (key === 'bazaar_event_budget') return respond({fixed:false,starting:opening.cash+opening.gcash});
  if (key === 'capital_contributions') return respond(capital);
  if (key === 'expenses') return respond(expenses);
  if (key === 'bazaar_reimbursement_payments') return respond([reimbursement]);
  if (key === 'bazaar_previous_receivables') return respond(balances);
  if (key === 'bazaar_previous_collections') return respond(collections);
  if (key === 'bazaar_financial_summary') return respond(request.postDataJSON().p_event === event.id
    ? { ...report, capital:1000, expenses:488, profit:113.20,unpaid:sale.balance,
      cash:event.status === 'completed' ? 100 : 612, available:event.status === 'completed' ? 100 : 612,
      capital_returns:event.status === 'completed' ? 512 : 0 } : report);
  if (key === 'bazaar_available_funds') return respond({ cash:0,gcash:40,available:40,movements:{
    'historical collections':{ cash:0,gcash:70,total:70 },
    reimbursements:{ cash:0,gcash:-30,total:-30 },
  } });
  if (key === 'save_previous_history_balance') {
    const data = request.postDataJSON();
    calls.push({ key,data });
    balances.push({ id:data.p_id,customer_id:data.p_customer,previous_bazaar_id:summary.id,previous_bazaar_name:summary.name,bazaar_date:summary.event_date,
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

async function openActions(row) {
  const trigger = row.getByRole('button',{ name:/^Actions for/ });
  await trigger.waitFor();
  await trigger.evaluate((button) => button.scrollIntoView({ behavior:'instant', block:'center', inline:'nearest' }));
  await trigger.click({ trial:true });
  const rowLayout = () => row.evaluate((node) => [node.offsetTop,node.offsetHeight,node.closest('.table-card').offsetHeight]);
  const bounds = await rowLayout();
  await trigger.click();
  const menu = row.locator('[popover]:popover-open');
  await menu.waitFor();
  assert.deepEqual(await rowLayout(),bounds,'opening Actions should not move the row or resize the card');
  const overlay = await menu.boundingBox();
  assert.ok(overlay.x >= 0 && overlay.x + overlay.width <= width,'menu should fit inside the viewport');
  return menu;
}

try {
  await page.goto(app + '/payments');
  const expandTransactions = () => page.getByRole('button',{name:'View transactions',exact:true}).click();
  await expandTransactions();
  const orderMenu = await openActions(page.getByRole('row').filter({ hasText:'KKC-00015' }).last());
  await orderMenu.getByRole('button',{ name:'Record payment',exact:true }).waitFor();
  await page.keyboard.press('Escape');
  await orderMenu.waitFor({ state:'hidden' });
  await page.getByRole('button',{name:'Outstanding balances across all bazaars'}).click();
  await page.getByRole('button',{ name:'Add Previous Balance' }).click();
  const add = page.getByRole('dialog',{ name:'Add Previous Balance' });
  await add.getByRole('combobox',{ name:'Customer name' }).fill('Al');
  await add.getByRole('option',{ name:'Alex Fixture' }).click();
  const bazaar = add.getByRole('combobox',{ name:'Previous Bazaar',exact:true });
  await bazaar.selectOption(summary.id);
  assert.deepEqual(await bazaar.locator('option').allTextContents(),['Select a previous bazaar','November 29 · Nov 1, 2022']);
  assert.equal(await add.locator('input[type=date]').count(),0);
  await add.getByLabel('Amount details').selectOption('detailed');
  await add.getByLabel('Original amount (PHP)').fill('100');
  await add.getByLabel('Previously paid (PHP)').fill('20');
  await add.getByText('₱80.00',{ exact:true }).waitFor();
  await add.getByLabel('Private notes (optional)').fill('Private archived note');
  await add.getByRole('button',{ name:'Save Previous Balance' }).click();
  await add.waitFor({ state:'hidden' });
  const created = calls[0].data;
  assert.deepEqual([created.p_customer,created.p_previous,created.p_opening],[customer.id,summary.id,80]);
  assert.ok(!('p_date' in created) && !('p_event' in created));
  await page.getByLabel('Balance source').selectOption('imported');
  await expandTransactions();
  await page.getByRole('cell',{ name:'₱80.00',exact:true }).first().waitFor();
  assert.equal(await page.getByText('Recorded Bazaar Orders',{ exact:true }).count(),0);
  const imported = page.getByRole('row').filter({ hasText:'Nov 1, 2022' }).last();
  const importedMenu = await openActions(imported);
  await importedMenu.getByRole('button',{ name:'Void',exact:true }).waitFor();
  await importedMenu.getByRole('button',{ name:'Record Payment',exact:true }).click();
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
  const paidMenu = await openActions(imported);
  assert.equal(await paidMenu.getByRole('button',{ name:'Void',exact:true }).count(),0);
  await paidMenu.getByRole('button',{ name:'View Payment History',exact:true }).click();
  const history = page.getByRole('dialog',{ name:'Previous Balance Payment History' });
  await history.getByRole('cell',{ name:'GCash',exact:true }).waitFor();
  await history.getByText('Private archived note',{ exact:true }).waitFor();
  await history.getByRole('button',{ name:'Close dialog' }).click();
  await page.getByLabel('Balance source').selectOption('');
  await page.getByRole('button',{ name:'All Payments',exact:true }).click();
  const paymentMenu = await openActions(page.getByRole('row').filter({ hasText:'KKC-00015' }));
  await paymentMenu.getByRole('button',{ name:'Receipt',exact:true }).click();
  const receipt = page.getByRole('dialog',{ name:'Payment receipt',exact:true });
  await receipt.getByText('₱15.00',{ exact:true }).waitFor();
  await receipt.getByRole('button',{ name:'Close dialog' }).click();
  const importedPaymentMenu = await openActions(page.getByRole('row').filter({ hasText:'Imported previous balance' }).first());
  await importedPaymentMenu.getByRole('button',{ name:'View Payment History',exact:true }).waitFor();
  await page.keyboard.press('Escape');
  await page.goto(app + '/customers');
  const activeTab = page.getByRole('button',{name:/^Active Customers \(/});
  const archivedTab = page.getByRole('button',{name:/^Archived \(/});
  await activeTab.waitFor();
  assert.equal(await activeTab.getAttribute('aria-pressed'),'true');
  const search = page.getByRole('searchbox',{ name:'Search customer name' });
  await search.fill(customer.contact);
  await page.getByText('No matching customers',{ exact:true }).waitFor();
  await search.fill('Alex');
  assert.equal(await page.getByRole('columnheader',{ name:'Contact',exact:true }).count(),0);
  const customerRow = page.getByRole('row').filter({ hasText:customer.name });
  await (await openActions(customerRow)).getByRole('button',{ name:'View',exact:true }).click();
  const details = page.getByRole('dialog',{ name:customer.name });
  await details.getByText('Previous bazaar outstanding',{ exact:true }).waitFor();
  await details.getByRole('cell',{ name:'₱60.00',exact:true }).waitFor();
  assert.equal(await details.getByText(customer.contact,{ exact:true }).count(),0);
  await details.getByRole('button',{ name:'Close dialog' }).click();
  await (await openActions(customerRow)).getByRole('button',{ name:'Edit',exact:true }).click();
  const edit = page.getByRole('dialog',{ name:'Edit customer' });
  assert.equal(await edit.getByLabel('Contact number').count(),0);
  await edit.getByLabel('Notes').fill('Updated note');
  await edit.getByRole('button',{ name:'Save',exact:true }).click();
  await edit.waitFor({ state:'hidden' });
  assert.deepEqual(calls.find((call) => call.key === 'customers').data,{ name:customer.name,notes:'Updated note' });
  await page.getByRole('button',{ name:'Add customer',exact:true }).click();
  const addCustomer = page.getByRole('dialog',{ name:'Add customer' });
  assert.equal(await addCustomer.getByLabel('Contact number').count(),0);
  await addCustomer.getByLabel('Customer name').fill('  alex   fixture  ');
  await addCustomer.getByRole('button',{ name:'Save',exact:true }).click();
  await addCustomer.getByRole('alert').getByText(duplicateName,{ exact:true }).waitFor();
  await addCustomer.getByRole('button',{ name:'Cancel' }).click();
  await addCustomer.getByRole('button',{ name:'Discard Draft',exact:true }).click();
  const removeAction = (menu) => menu.getByRole('button',{ name:'Remove',exact:true });
  const linkedMenu = await openActions(customerRow);
  assert.ok((await removeAction(linkedMenu).getAttribute('class')).includes('row-action-danger'));
  await removeAction(linkedMenu).click();
  const remove = page.getByRole('dialog',{ name:'Permanently remove customer?' });
  const blockedMessage = 'This customer has recorded transactions or payments. You can archive or edit this customer.';
  await remove.getByText(customer.name,{ exact:true }).waitFor();
  await remove.getByRole('alert').getByText(blockedMessage,{exact:true}).waitFor();
  assert.equal(await removeAction(remove).count(),0);
  await remove.getByRole('button',{name:'Archive',exact:true}).click();
  const archive = page.getByRole('dialog',{name:'Archive customer?'});
  await archive.getByText(/Their transactions, payments, and purchase history will stay available/).waitFor();
  await archive.getByRole('button',{name:'Archive',exact:true}).click();
  await customerRow.waitFor({state:'hidden'});
  await page.getByRole('button',{name:'Active Customers (2)',exact:true}).waitFor();
  await page.getByRole('button',{name:'Archived (1)',exact:true}).click();
  await customerRow.waitFor();
  await search.fill('Incorrect');
  await page.getByText('No matching customers',{exact:true}).waitFor();
  await search.clear();
  const archivedMenu = await openActions(customerRow);
  assert.equal(await archivedMenu.getByRole('button',{name:'Edit',exact:true}).count(),0);
  await archivedMenu.getByRole('button',{name:'View',exact:true}).click();
  await details.getByRole('cell',{name:'₱60.00',exact:true}).waitFor();
  await details.getByRole('cell',{name:'₱15.00',exact:true}).last().waitFor();
  await details.getByRole('button',{name:'Close dialog'}).click();
  await (await openActions(customerRow)).getByRole('button',{name:'Restore',exact:true}).click();
  await page.getByRole('dialog',{name:'Restore customer'}).getByRole('button',{name:'Restore',exact:true}).click();
  await customerRow.waitFor({state:'hidden'});
  await activeTab.click();
  await customerRow.waitFor();
  assert.equal(await archivedTab.textContent(),'Archived (0)');
  const unusedRow=page.getByRole('row').filter({hasText:unusedCustomer.name});
  await removeAction(await openActions(unusedRow)).click();
  await remove.getByText('This will permanently delete the customer. This action cannot be undone.',{exact:true}).waitFor();
  await removeAction(remove).click();
  await unusedRow.waitFor({state:'hidden'});
  const protectedRow = page.getByRole('row').filter({hasText:protectedCustomer.name});
  await removeAction(await openActions(protectedRow)).click();
  await removeAction(remove).click();
  await remove.getByRole('alert').getByText(blockedMessage,{exact:true}).waitFor();
  await remove.getByRole('button',{name:'Cancel'}).click();
  await protectedRow.waitFor();
  assert.deepEqual(calls.filter((call) => call.key==='delete_bazaar_customer').map(({data}) => data.p_customer),[unusedCustomer.id,protectedCustomer.id]);
  assert.deepEqual(calls.filter((call) => call.key === 'customers' && 'archived' in call.data).map(({data}) => data),[{archived:true},{archived:false}]);
  await page.goto(app + '/bazaars');
  await page.getByRole('heading',{ name:'Previous Bazaars',exact:true }).waitFor();
  await page.getByRole('heading',{ name:'Nov 1, 2022',exact:true }).waitFor();
  await page.locator('.event-card').getByText('Capital',{exact:true}).locator('..').getByText('₱1,000.00',{exact:true}).waitFor();
  assert.equal(await page.getByRole('heading',{ name:'Imported Previous Balances' }).count(),0);
  await page.getByRole('button',{ name:'View Bazaar Details',exact:true }).click();
  const bazaarDetails = page.getByRole('dialog');
  await bazaarDetails.getByRole('article').filter({ hasText:'Expense/Capital' }).getByText('₱488.00',{ exact:true }).waitFor();
  await bazaarDetails.getByRole('article').filter({ hasText:'Net profit' }).getByText('₱113.20',{ exact:true }).waitFor();
  await bazaarDetails.getByRole('article').filter({ has:page.getByText('Outstanding Customer Balance',{ exact:true }) }).getByText('₱35.00',{ exact:true }).waitFor();
  await bazaarDetails.getByRole('article').filter({ hasText:'Profit Less Outstanding Receivables' }).getByText('₱78.20',{ exact:true }).waitFor();
  await bazaarDetails.getByRole('article').filter({ hasText:'Opening Balance' }).getByText('₱1,000.00',{ exact:true }).waitFor();
  await bazaarDetails.getByRole('article').filter({ hasText:'Cash on Hand' }).getByText('₱512.00',{ exact:true }).waitFor();
  await bazaarDetails.getByText('Unused opening cash at completion',{ exact:true }).waitFor();
  await bazaarDetails.getByRole('button',{ name:'Capital contributions',exact:true }).click();
  await bazaarDetails.getByRole('cell',{ name:'₱1,000.00',exact:true }).waitFor();
  event.status = 'active';
  capital.pop();
  await page.goto(app + '/bazaars');
  await page.getByRole('button',{ name:'View Bazaar Details',exact:true }).click();
  await bazaarDetails.getByRole('article').filter({ hasText:'Cash on Hand' }).getByText('₱512.00',{ exact:true }).waitFor();
  await bazaarDetails.getByText('Unused opening cash',{ exact:true }).waitFor();
  await page.goto(app + '/reports?tab=payments');
  await page.getByLabel('Bazaar date').selectOption('');
  await page.getByRole('cell',{ name:'Historical balance collection',exact:true }).first().waitFor();
  await page.getByRole('button',{ name:'Cash Flow Report',exact:true }).click();
  await page.getByRole('cell',{ name:'Historical balance collections',exact:true }).waitFor();
  const reimbursementRow = page.getByRole('row').filter({ hasText:'Reimbursements paid' });
  await reimbursementRow.getByRole('cell',{ name:/30\.00/ }).first().waitFor();
  await page.getByLabel('Bazaar date').selectOption(event.id);
  await page.getByRole('cell',{ name:'Bazaar-funded expense outflows',exact:true }).waitFor();
  assert.equal(await reimbursementRow.count(),0);

  const newer = {...event,id:randomUUID(),event_date:'2022-11-08',status:'completed'};
  const otherOrder = {...sale,id:randomUUID(),event_id:newer.id,order_no:22,total:100,amount_paid:0,balance:100,status:'unpaid'};
  const importedDebt = {...previous,id:randomUUID(),bazaar_date:'2020-01-01',opening_balance:50,collected:0,balance:50,status:'unpaid'};
  bazaarEvents.unshift(newer);
  sales.push(otherOrder);
  balances.splice(0,balances.length,importedDebt);
  collections.splice(0,collections.length);
  customer.archived = true;
  await page.goto(app+'/payments?event='+event.id,{waitUntil:'domcontentloaded'});
  const debtRow = page.getByRole('row').filter({has:page.getByRole('cell',{name:customer.name,exact:true})});
  await debtRow.getByRole('cell',{name:'₱35.00',exact:true}).waitFor();
  assert.equal(await debtRow.count(),1);
  await debtRow.getByRole('button',{name:'Record payment',exact:true}).click();
  const consolidated = page.getByRole('dialog',{name:'Record customer payment',exact:true});
  const paymentScope = consolidated.locator('select[name="payment_scope"]');
  const paymentAmount = consolidated.getByLabel('Payment amount (₱)',{exact:true});
  const payAll = consolidated.getByRole('button',{name:'Pay All',exact:true});
  const scopeName = consolidated.getByText('Bazaar — November 1, 2022',{exact:true});
  await scopeName.waitFor();
  const [scopeBox, nameBox, amountBox, buttonBox] = await Promise.all(
    [paymentScope,scopeName,paymentAmount,payAll].map((control) => control.boundingBox()));
  assert.ok(Math.abs(amountBox.y - buttonBox.y) <= 1 && Math.abs(amountBox.height - buttonBox.height) <= 1);
  assert.ok(buttonBox.x >= amountBox.x + amountBox.width);
  if (width > 410) {
    assert.ok(Math.abs(scopeBox.y + scopeBox.height / 2 - (nameBox.y + nameBox.height / 2)) <= 1);
    assert.ok(nameBox.x >= scopeBox.x + scopeBox.width);
  } else {
    assert.ok(nameBox.y >= scopeBox.y + scopeBox.height && amountBox.y >= nameBox.y + nameBox.height);
  }
  await payAll.click();
  assert.equal(await paymentAmount.inputValue(),'35.00');
  await paymentScope.selectOption('all');
  await scopeName.waitFor({state:'hidden'});
  await payAll.click();
  assert.equal(await paymentAmount.inputValue(),'185.00');
  await paymentAmount.fill('100');
  const allocations = consolidated.locator('tbody tr');
  assert.deepEqual(await allocations.evaluateAll((rows) => rows.map((row) => row.cells[0].textContent)),
    ['Imported previous balance','KKC-00015','KKC-00022']);
  await consolidated.getByRole('button',{name:'Confirm Payment',exact:true}).click();
  const combinedReceipt = page.getByRole('dialog',{name:'Consolidated payment receipt',exact:true});
  await combinedReceipt.getByText(profile.display_name,{exact:true}).waitFor();
  await combinedReceipt.getByText('Remaining balance after payment',{exact:true}).locator('..').getByText('₱85.00',{exact:true}).waitFor();
  const groupedCall = calls.find(({key}) => key === 'record_customer_debt_payment').data;
  assert.equal(groupedCall.p_event,null);
  assert.deepEqual(groupedCall.p_expected.map(({id,amount}) => [id,amount]),[[importedDebt.id,50],[sale.id,35],[otherOrder.id,15]]);
  await combinedReceipt.getByRole('button',{name:'Close dialog'}).click();
  await page.getByRole('button',{name:'All Payments',exact:true}).click();
  await page.getByRole('combobox',{name:'Bazaar date',exact:true}).selectOption('');
  const groupedRow = page.getByRole('row').filter({has:page.getByRole('cell',{name:'Consolidated payment',exact:true})});
  await groupedRow.getByRole('cell',{name:'₱100.00',exact:true}).waitFor();
  assert.equal(await groupedRow.count(),1);
  await groupedRow.getByRole('button',{name:'View receipt',exact:true}).click();
  await combinedReceipt.getByRole('cell',{name:'KKC-00022',exact:true}).waitFor();

  const fixtures = Array.from({length:17},(_,index) => ({id:randomUUID(),name:`Bulk fixture ${index+1}`,archived:false,created_at:stamp}));
  customers.unshift(...fixtures);
  customer.archived = false;
  await page.goto(app+'/customers',{waitUntil:'domcontentloaded'});
  const selectAll = page.getByRole('checkbox',{name:'Select all customers on this page',exact:true});
  const check = (name) => page.getByRole('checkbox',{name:'Select '+name,exact:true});
  const count = (total) => page.getByText('Selected customers: '+total,{exact:true});
  const toolbar = page.locator('.customer-selection-toolbar');
  await check(fixtures[0].name).check();
  await count(1).waitFor();
  assert.ok(await selectAll.evaluate((input) => input.indeterminate));
  await check(fixtures[1].name).check();
  await count(2).waitFor();
  assert.ok(await toolbar.evaluate((element) => element.scrollWidth <= element.clientWidth+1));
  await check(fixtures[1].name).uncheck();
  await count(1).waitFor();
  await selectAll.check();
  await count(15).waitFor();
  assert.equal(await check(fixtures[15].name).count(),0);
  await page.getByRole('button',{name:'Next page',exact:true}).click();
  await check(fixtures[15].name).waitFor();
  assert.equal(await toolbar.count(),0);
  await selectAll.check();
  await count(customers.length-15).waitFor();
  await toolbar.getByRole('button',{name:'Clear Selection',exact:true}).click();
  assert.equal(await toolbar.count(),0);
  await check(fixtures[15].name).check();
  const searchCustomers = page.getByRole('searchbox',{name:'Search customer name',exact:true});
  await searchCustomers.fill('Bulk fixture');
  assert.equal(await toolbar.count(),0);
  await check(fixtures[0].name).check();
  const balanceFilter = page.getByRole('combobox',{name:'Show customers',exact:true});
  await balanceFilter.selectOption('unpaid');
  assert.equal(await toolbar.count(),0);
  await balanceFilter.selectOption('all');
  await searchCustomers.clear();
  await check(fixtures[0].name).check();
  await page.getByRole('button',{name:/^Archived \(/}).click();
  assert.equal(await toolbar.count(),0);
  await page.getByRole('button',{name:/^Active Customers \(/}).click();
  await check(fixtures[0].name).check();
  await check(fixtures[1].name).check();
  await toolbar.getByRole('button',{name:'Archive',exact:true}).click();
  const archiveBulk = page.getByRole('dialog',{name:'Archive 2 selected customers?',exact:true});
  await archiveBulk.getByRole('button',{name:'Archive',exact:true}).click();
  await page.getByText('Customers archived: 2.',{exact:true}).waitFor();
  await check(fixtures[0].name).waitFor({state:'hidden'});
  await page.getByRole('button',{name:/^Archived \(/}).click();
  await selectAll.check();
  await count(2).waitFor();
  await toolbar.getByRole('button',{name:'Restore',exact:true}).click();
  const restoreBulk = page.getByRole('dialog',{name:'Restore 2 selected customers?',exact:true});
  await restoreBulk.getByRole('button',{name:'Restore',exact:true}).click();
  await page.getByText('Customers restored: 2.',{exact:true}).waitFor();
  await page.getByRole('button',{name:/^Active Customers \(/}).click();
  await check(fixtures[0].name).waitFor();

  await page.getByRole('button',{name:'Next page',exact:true}).click();
  await check(protectedCustomer.name).check();
  await check(fixtures[15].name).check();
  await check(fixtures[16].name).check();
  await toolbar.getByRole('button',{name:'Remove',exact:true}).click();
  const review = page.getByRole('dialog',{name:'Permanently remove 2 selected customers?',exact:true});
  await review.getByText('Eligible for removal (2)',{exact:true}).waitFor();
  await review.getByText('Protected customers (1)',{exact:true}).waitFor();
  await review.getByText(protectedCustomer.name,{exact:true}).waitFor();
  await review.getByRole('button',{name:'Archive protected customers',exact:true}).waitFor();
  protectOnRemove = fixtures[16].id;
  await review.getByRole('button',{name:'Remove',exact:true}).click();
  const updatedReview = page.getByRole('dialog',{name:'Permanently remove 1 selected customer?',exact:true});
  await updatedReview.getByText('Protected customers (2)',{exact:true}).waitFor();
  assert.equal(await updatedReview.getByText(fixtures[16].name,{exact:true}).count(),1);
  await updatedReview.getByRole('button',{name:'Remove',exact:true}).click();
  await page.getByText('Customers permanently removed: 1.',{exact:true}).waitFor();
  await check(fixtures[15].name).waitFor({state:'hidden'});
  assert.deepEqual(calls.filter(({key,data}) => key==='manage_bazaar_customers' && data.p_action==='remove').map(({data}) => data.p_ids),
    [[fixtures[15].id,fixtures[16].id],[fixtures[15].id]]);
  await check(protectedCustomer.name).check();
  await toolbar.getByRole('button',{name:'Remove',exact:true}).click();
  const protectedReview = page.getByRole('dialog',{name:'Review customer removal',exact:true});
  await protectedReview.getByText('Protected customers (1)',{exact:true}).waitFor();
  assert.equal(await protectedReview.getByRole('button',{name:'Remove',exact:true}).count(),0);
  await protectedReview.getByRole('button',{name:'Archive protected customers',exact:true}).click();
  await page.getByRole('dialog',{name:'Archive 1 selected customer?',exact:true}).getByRole('button',{name:'Archive',exact:true}).click();
  await page.getByText('Customers archived: 1.',{exact:true}).waitFor();
  await check(protectedCustomer.name).waitFor({state:'hidden'});
  await page.evaluate(() => {
    localStorage.setItem('kkc-language','fil');
    window.dispatchEvent(new StorageEvent('storage',{key:'kkc-language'}));
  });
  await page.getByRole('checkbox',{name:'Piliin lahat ng customer sa pahinang ito',exact:true}).check();
  await page.getByText(/^Napiling Customer: /).waitFor();
  await toolbar.getByRole('button',{name:'Alisin ang Selection',exact:true}).click();
  assert.equal(await toolbar.count(),0);

  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  assert.deepEqual(errors,[]);
  console.log('Passed: Payments, Customers, bulk selection, page and filter resets, archive, restore, protected removal, and localization at width ' + width + '.');
} finally {
  await browser.close();
}
