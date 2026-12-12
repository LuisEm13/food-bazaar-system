import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { testPublicCustomerBalances } from './test-public-balance-db.mjs';
import { testRegistrationApproval } from './test-registration-approval-db.mjs';
import { testUserDeletion } from './test-user-deletion-db.mjs';
import { testPreviousBazaarBalances } from './test-previous-bazaar-balances-db.mjs';
import { testProductPerformance } from './test-product-performance-db.mjs';
import { testProfitSharing } from './test-profit-sharing-db.mjs';
import { testDbBootstrap } from './test-db-bootstrap.mjs';
import { testFixedBazaarBudget } from './test-fixed-bazaar-budget-db.mjs';
import { testGcashPayments } from './test-gcash-payments-db.mjs';
import { testBundlePricing } from './test-bundle-pricing-db.mjs';
import { testPieceServing } from './test-piece-serving-db.mjs';
import { testTusokIngredients } from './test-tusok-ingredients-db.mjs';
import { testQuickRestock } from './test-quick-restock-db.mjs';
import { testCustomerDebtPayments } from './test-customer-debt-payments-db.mjs';
import { testBulkCustomers } from './test-bulk-customers-db.mjs';

const packagePath = process.env.KKC_PGLITE_MODULE;
const { PGlite } = await import(packagePath ? pathToFileURL(packagePath).href : '@electric-sql/pglite');
const db = new PGlite();
const migrations = new URL('../database/migrations/',import.meta.url);
const budgetMigration = '20261205110000_fixed_bazaar_budget.sql';
const gcashMigration = '20261205120000_gcash_payment_submissions.sql';
const directPaymentMigration = '20261206090000_direct_gcash_payment.sql';
const deleteSubmissionMigration = '20261206100000_delete_gcash_submissions.sql';
const customerPaymentStatusMigration = '20261207100000_customer_payment_status.sql';
const admin = '10000000-0000-4000-8000-000000000005';
const query = async (sql, values = []) => (await db.query(sql,values)).rows;
const one = async (...args) => (await query(...args))[0];
const created = (id,date,products = []) => query('select public.create_date_bazaar($1,$2,$3)',[id,date,JSON.stringify(products)]);
const state = (id) => one('select status,started_at,closed_at,completed_by from public.bazaar_events where id=$1',[id]);
const summary = async (id = null) => (await one('select public.bazaar_financial_summary($1) as data',[id])).data;
const funds = async () => (await one('select public.bazaar_available_funds() as data')).data;
const pack = (overrides={}) => ({ packs:2, units_per_pack:50, units_per_serving:6, purchase_cost:240, unit:'pieces', method:'Cash', selling_price:30, ...overrides });
const purchase = (request,id,details) => query('select public.receive_bazaar_purchase($1,$2,$3)',[request,String(id),JSON.stringify(details)]);
const catalog = async (values, id, request, batch) => (await one('select public.save_bazaar_catalog_product($1,$2,$3,$4) as id',[
  JSON.stringify(values),id ?? null,request ?? null,batch ? JSON.stringify(batch) : null,
])).id;
const sale = async (id,event,product,quantity,price,paid,useExisting = true) => (await one(
  `select public.create_bazaar_order($1,$2,$3,
    (select id from public.customers where name='Test customer' and $5),'Test customer','','','Cash',$4,$4,'') as id`,
  [id,JSON.stringify([{ id:String(product),quantity,unit_price:price }]),event,paid,useExisting],
)).id;
const close = (event,review) => query('select public.complete_date_bazaar($1,$2)',[event,JSON.stringify(review)]);
const deleteBazaar = (event) => query('select public.delete_test_bazaar($1)',[event]);
const row = (id) => one(`select p.id::text,p.stock,v.stock_value,p.price,p.configuration,p.template_id,p.closing_stock,
  (select closed.stock_value from public.bazaar_closing_values(p.event_id) closed where closed.id=p.id::text) as closing_stock_value
  from public.products p join public.bazaar_inventory_values() v on v.id=p.id::text where p.id::text=$1`,[String(id)]);
const money = (value) => Number(value);
function assertStock(product,quantity,value) {
  assert.equal(product.stock,quantity);
  assert.equal(money(product.stock_value),value);
}

try {
  await db.exec(testDbBootstrap);
  await query("insert into auth.users(id,email,email_confirmed_at,confirmation_sent_at) values($1,'admin@example.test',now(),now())",[admin]);
  const filenames = (await readdir(migrations)).filter((f) => f.endsWith('.sql')).sort();
  filenames.splice(filenames.indexOf('20261130_bazaar_system.sql'),1);
  filenames.unshift('20261130_bazaar_system.sql');
  let legacy;
  async function baseline() {
    return one(`select (select count(*) from public.bazaar_events) as events,
      (select sum(amount) from public.expenses) as expenses, (select sum(total) from public.sales) as sales,
      (select sum(amount) from public.payments) as payments, (select sum(stock) from public.products) as stock,
      (select sum(net_profit) from public.previous_bazaar_summaries) as imported_profit`);
  }
  for (const filename of filenames) {
    if ([budgetMigration,gcashMigration,directPaymentMigration,deleteSubmissionMigration,customerPaymentStatusMigration].includes(filename)) continue;
    if (filename === '20261201110000_date_bazaars_and_catalog.sql') {
      const historic = (await one("insert into public.bazaar_events(name,event_date,status) values ('Historic','2026-11-30','completed') returning id")).id;
      await query("insert into public.bazaar_events(name,event_date,status) values ('Existing date','2026-11-30','upcoming')");
      await query("insert into public.products(product_name,price,stock,cost_per_serving) values ('Shared test stock',15,3,2)");
      const legacySale = (await one(`insert into public.sales(event_id,recorded_by,customer_name,request_id,total,amount_paid,created_at)
        values($1,$2,'Legacy customer',$3,25,25,'2026-11-29T09:00:00+08') returning id`,[historic,admin,randomUUID()])).id;
      await query(`insert into public.payments(sale_id,event_id,collection_event_id,recorded_by,method,amount,paid_at)
        values($1,$2,$2,$3,'Cash',25,'2026-11-29T09:00:00+08')`,[legacySale,historic,admin]);
      await query(`insert into public.expenses(event_id,recorded_by,category_id,name,amount,method,record_date,purchaser)
        values($1,$2,(select id from public.categories where kind='expense' limit 1),'Legacy expense',10,'Cash','2026-11-29','Test admin')`,[historic,admin]);
      await query("insert into public.previous_bazaar_summaries(name,event_date,recording_method,reported_profit,recorded_by) values ('Profit-only import','2026-11-15','profit_only',75,$1)",[admin]);
      await query("insert into public.bazaar_opening_funds(cash,gcash,effective_date,recorded_by) values (500,200,'2026-11-29',$1)",[admin]);
      legacy = await baseline();
    }
    if (filename === '20261205090000_unique_customer_names.sql') {
      await query(`insert into public.customers(name,archived,created_at) values
        ('Casey Fixture',true,'2020-01-01'),('casey fixture',false,'2020-02-01')`);
    }
    try { await db.exec(await readFile(new URL(filename,migrations),'utf8')); }
    catch (error) { throw new Error(filename + ': ' + error.message,{cause:error}); }
  }
  assert.deepEqual(await baseline(),legacy);
  await query("select set_config('request.jwt.claim.sub',$1,false)",[admin]);
  await db.exec('set role authenticated');
  assert.equal((await funds()).available,700);
  await assert.rejects(query("select public.set_bazaar_central_opening(20,0,'2026-11-30','Duplicate')"),/already recorded/);
  const deposit = randomUUID();
  await query("select public.add_bazaar_cash_funds($1,50,'GCash','2026-11-30')",[deposit]);
  await query("select public.add_bazaar_cash_funds($1,50,'GCash','2026-11-30')",[deposit]);
  assert.equal((await funds()).gcash,250);

  const first = randomUUID(), second = randomUUID(), third = randomUUID();
  await assert.rejects(created(randomUUID(),'2026-11-30'),/already exists/);
  await created(first,'2026-12-06');
  await created(first,'2026-12-06');
  await assert.rejects(created(randomUUID(),'2026-12-06'),/already exists/);
  await created(third,'2026-12-20');
  assert.equal((await state(first)).status,'upcoming');
  assert.deepEqual(await one('select name,inventory_isolated from public.bazaar_events where id=$1',[first]),{
    name:'Bazaar — December 6, 2026',inventory_isolated:true,
  });
  const stockRequest = randomUUID();
  const product = await catalog({ product_name:'French Fries', price:30, serving_size:'6 pieces',event_id:first,save_template:true },
    null,stockRequest,pack({ event:first,purchase_date:'2026-11-29' }));
  assert.equal(await catalog({ product_name:'French Fries',price:30,event_id:first },null,stockRequest,pack({ event:first })),product);
  assertStock(await row(product),16,240);
  assert.equal((await summary(first)).purchases,240);
  assert.equal((await summary(first)).operating,0);
  assert.equal((await funds()).cash,500);
  assert.equal((await one('select count(*) as count from public.expenses where event_id=$1',[first])).count,1);
  const template = await one('select id,price,configuration from public.bazaar_product_templates where id=$1',[(await row(product)).template_id]);
  assert.equal(template.configuration.units_per_pack,50);
  assert.equal(template.configuration.packs,undefined);
  await assert.rejects(sale(randomUUID(),first,product,1,30,0),/active bazaar is required/);
  await catalog({ product_name:'French Fries',price:30,serving_size:'6 pieces',low_stock_threshold:5,is_active:true },product);
  assert.equal((await summary(first)).purchases,240);
  await query('update public.bazaar_product_templates set price=32,is_default=true where id=$1',[template.id]);
  assert.equal(money((await row(product)).price),30);
  const defaults = await query('select product_name,price,category_id,image_path,serving_size,configuration,id as template_id from public.bazaar_product_templates where is_default');
  await created(second,'2026-12-13',defaults);
  const copied = (await one('select id::text from public.products where event_id=$1',[second])).id;
  assertStock(await row(copied),0,0);
  assert.equal((await summary(second)).purchases,0);

  const drink = (await one("select id from public.categories where lower(name)='drinks'"))?.id
    ?? (await one("insert into public.categories(kind,name) values ('product','Drinks') returning id")).id;
  const drinkId = (await one('select public.save_bazaar_produced_product($1,$2,$3,$4,10,12,1.40,null,$5) as id',[
    JSON.stringify({ product_name:'Mango Tapioca',category_id:drink,price:35,event_id:first,save_template:true }),
    randomUUID(),first,JSON.stringify([{name:'Mango',cost:60},{name:'Sago',cost:25}]),
    JSON.stringify({contributor:'Test contributor',date:'2026-11-29'}),
  ])).id;
  assertStock(await row(drinkId),10,86.4);
  assert.equal((await summary(first)).outstanding_reimbursements,86.4);
  const beforeRepayment = await funds();
  const bazaarBeforeRepayment = await summary(first);
  assert.equal(beforeRepayment.cash,500);
  const expense = (await one('select id from public.expenses where purchase_product_id::text=$1',[drinkId])).id;
  await query("select public.record_bazaar_reimbursement($1,$2,30,'Cash','2026-11-30','','')",[randomUUID(),expense]);
  const afterCashRepayment = await funds();
  assert.deepEqual([afterCashRepayment.cash,afterCashRepayment.gcash],[beforeRepayment.cash-30,beforeRepayment.gcash]);
  assert.deepEqual(await summary(first),{ ...bazaarBeforeRepayment, reimbursement_outflows:30, outstanding_reimbursements:56.4 });
  assert.equal(afterCashRepayment.movements.expenses?.total,beforeRepayment.movements.expenses?.total);
  assert.deepEqual(afterCashRepayment.movements.reimbursements,{ cash:-30,gcash:0,total:-30 });

  await query("select public.transition_bazaar($1,'active')",[first]);
  assert.ok((await state(first)).started_at);
  await assert.rejects(query("select public.transition_bazaar($1,'active')",[second]),/active bazaar/);
  await assert.rejects(sale(randomUUID(),first,copied,1,32,0),/different inventory/);
  await assert.rejects(sale(randomUUID(),first,product,17,30,0),/Insufficient/);
  const orderReq = randomUUID();
  const order = await sale(orderReq,first,product,3,30,60);
  assert.equal(await sale(orderReq,first,product,3,30,60),order);
  await assert.rejects(sale(randomUUID(),first,product,1,30,0,false),{ code:'BZ002' });
  const unpaid = await sale(randomUUID(),first,product,1,30,0);
  const paid = await sale(randomUUID(),first,product,1,30,30);
  assertStock(await row(product),11,165);
  const { customer_id:orderCustomer } = await one('select customer_id from public.sales where id=$1',[order]);
  const unusedCustomer = (await one("insert into public.customers(name) values('Incorrect Customer Fixture') returning id")).id;
  await query('select public.delete_bazaar_customer($1)',[unusedCustomer]);
  await query('select public.delete_bazaar_customer($1)',[unusedCustomer]);
  assert.equal(await one('select id from public.customers where id=$1',[unusedCustomer]),undefined);
  assert.ok((await one("insert into public.customers(name) values('Incorrect Customer Fixture') returning id")).id);
  await assert.rejects(query('select public.delete_bazaar_customer($1)',[orderCustomer]),/has linked records/);
  const beforeArchive = [await summary(first),await funds(),await row(product)];
  await query('update public.customers set archived=true where id=$1',[orderCustomer]);
  assert.equal(await one('select id from public.customers where id=$1 and not archived',[orderCustomer]),undefined);
  assert.equal((await one('select customer_id from public.sales where id=$1',[order])).customer_id,orderCustomer);
  assert.deepEqual([await summary(first),await funds(),await row(product)],beforeArchive);
  await assert.rejects(sale(randomUUID(),first,product,1,30,0),/Choose an available customer/);
  await assert.rejects(sale(randomUUID(),first,product,1,30,0,false),{ code:'BZ002' });
  await query('update public.customers set archived=false where id=$1',[orderCustomer]);
  assert.equal((await one('select id from public.customers where id=$1 and not archived',[orderCustomer])).id,orderCustomer);
  assert.deepEqual([await summary(first),await funds(),await row(product)],beforeArchive);
  await query("select public.void_bazaar_order($1,'Test refund')",[paid]);
  assertStock(await row(product),12,180);
  const costBefore = (await summary(first)).cost;
  const restock = randomUUID();
  await purchase(restock,product,pack({ event:first,units_per_pack:6,packs:1,purchase_cost:20,method:'GCash' }));
  await purchase(restock,product,pack({ event:first,units_per_pack:6,packs:1,purchase_cost:20,method:'GCash' }));
  assertStock(await row(product),13,200);
  assert.equal((await summary(first)).cost,costBefore);

  const currentSummary = await summary(first);
  const cashBeforeClose = (await funds()).cash;
  const gcashBeforeClose = (await funds()).gcash;
  assert.equal(gcashBeforeClose,230);
  await assert.rejects(close(first,{}),/stock changed/);
  const review = Object.fromEntries([
    [product,{expected:13,action:'transfer',quantity:3,destination:second}],
    [drinkId,{expected:10,action:'donation',quantity:2,reason:'Food donated'}],
  ]);
  await close(first,review);
  await close(first,review);
  assert.equal((await state(first)).status,'completed');
  assert.equal((await state(first)).completed_by,admin);
  assert.equal((await funds()).cash,cashBeforeClose);
  assert.equal((await funds()).gcash,gcashBeforeClose);
  assertStock(await row(copied),3,46.15);
  assert.equal((await summary(second)).purchases,0);
  assert.equal((await summary(first)).inventory_losses,17.28);
  assert.equal(money((await row(product)).closing_stock_value),153.85);
  assert.equal((await summary(first)).purchases,currentSummary.purchases);
  const adjusted = randomUUID();
  const originalPackExpense = (await one('select id from public.expenses where purchase_product_id::text=$1 order by record_date, id limit 1',[product])).id;
  await query("select public.correct_bazaar_purchase_cost($1,$2,250,'2026-11-30','Supplier charge correction')",[adjusted,originalPackExpense]);
  await query("select public.correct_bazaar_purchase_cost($1,$2,250,'2026-11-30','Supplier charge correction')",[adjusted,originalPackExpense]);
  assert.equal((await summary(first)).purchase_cost_adjustments,10);
  assert.equal((await summary(first)).purchases,currentSummary.purchases+10);
  assert.equal((await summary(first)).cost,costBefore);
  const corrected = await summary(first);
  assert.equal(corrected.profit,Math.round((corrected.gross-corrected.operating-corrected.inventory_losses-10)*100)/100);
  assertStock(await row(product),10,153.85);
  await assert.rejects(query("select public.correct_bazaar_purchase_cost($1,$2,20,'2026-11-30','Rejected adjustment')",[randomUUID(),expense]),/already reimbursed/);
  await assert.rejects(catalog({ product_name:'Changed',price:30,low_stock_threshold:5,is_active:true },product),/closed to catalog changes/);
  await query('update public.customers set archived=true where id=$1',[orderCustomer]);
  const archivedFunds = await funds();
  await query("select public.record_bazaar_payment($1,$2,30,'Cash','',now(),false)",[unpaid,randomUUID()]);
  assert.equal((await summary(first)).unpaid,30);
  assert.equal((await funds()).cash,archivedFunds.cash+30);
  await query('update public.customers set archived=false where id=$1',[orderCustomer]);
  const beforeGCashRepayment = await funds();
  const bazaarBeforeGCashRepayment = await summary(first);
  await query("select public.record_bazaar_reimbursement($1,$2,56.40,'GCash','2026-11-30','','')",[randomUUID(),expense]);
  const afterGCashRepayment = await funds();
  assert.deepEqual([afterGCashRepayment.cash,afterGCashRepayment.gcash],[beforeGCashRepayment.cash,beforeGCashRepayment.gcash-56.4]);
  assert.deepEqual(afterGCashRepayment.movements.expenses,beforeGCashRepayment.movements.expenses);
  assert.deepEqual(afterGCashRepayment.movements.reimbursements,{ cash:-30,gcash:-56.4,total:-86.4 });
  assert.deepEqual(await summary(first),{ ...bazaarBeforeGCashRepayment, reimbursement_outflows:86.4, outstanding_reimbursements:0 });
  assert.equal((await summary(first)).purchases,currentSummary.purchases+10);
  const previous = (await one('select public.bazaar_reusable_lineup($1) as products',[first])).products;
  assert.equal(previous.length,2);
  await query('select public.import_bazaar_products($1,$2)',[third,JSON.stringify(previous)]);
  await query('select public.import_bazaar_products($1,$2)',[third,JSON.stringify(previous)]);
  assert.equal((await one('select count(*) as count from public.products where event_id=$1',[third])).count,2);
  assert.equal((await summary(third)).purchases,0);
  const adjust = randomUUID();
  await query("select public.adjust_bazaar_stock_once($1,$2,$3,'waste',1,'Damaged')",[adjust,copied,second]);
  await query("select public.adjust_bazaar_stock_once($1,$2,$3,'waste',1,'Damaged')",[adjust,copied,second]);
  assertStock(await row(copied),2,30.77);
  assert.equal((await summary(second)).inventory_losses,15.38);

  await assert.rejects(deleteBazaar(first),/stock linked/);
  await assert.rejects(deleteBazaar(second),/stock linked/);
  assertStock(await row(copied),2,30.77);
  const legacyId = (await one("select id from public.bazaar_events where not inventory_isolated and status='completed' limit 1")).id;
  await assert.rejects(deleteBazaar(legacyId),/own event inventory/);
  await query("select public.add_bazaar_cash_funds($1,100,'Cash','2026-11-30')",[randomUUID()]);
  const beforeDeleteTest = await funds();
  const disposable = randomUUID();
  await created(disposable,'2026-12-28',defaults);
  const disposableProduct = (await one('select id::text from public.products where event_id=$1',[disposable])).id;
  await query("select public.set_bazaar_opening_funds(100,0,'2026-11-30','Test opening',$1)",[disposable]);
  const afterOpeningAllocation = await funds();
  assert.equal(afterOpeningAllocation.cash,beforeDeleteTest.cash-100);
  assert.equal(afterOpeningAllocation.available,beforeDeleteTest.available-100);
  await purchase(randomUUID(),disposableProduct,pack({ event:disposable,packs:1,units_per_pack:12,purchase_cost:20,
    advance:{ contributor:'Testing advance',date:'2026-11-30' },selling_price:32 }));
  const disposableExpense = (await one('select id from public.expenses where event_id=$1',[disposable])).id;
  await query("select public.record_bazaar_reimbursement($1,$2,10,'Cash','2026-11-30','','')",[randomUUID(),disposableExpense]);
  await query("select public.transition_bazaar($1,'active')",[disposable]);
  const disposableOrder = await sale(randomUUID(),disposable,disposableProduct,1,32,32);
  await db.exec('begin');
  try {
    await query("select public.record_bazaar_payment($1,$2,10,'Cash','',now(),false)",[order,randomUUID()]);
    await assert.rejects(deleteBazaar(disposable),/payment linked/);
  } finally {
    await db.exec('rollback');
  }
  await close(disposable,{ [disposableProduct]:{ expected:1,action:'keep' } });
  const openingReturn = (await one("select id from public.bazaar_available_funds_ledger where event_id=$1 and kind='opening_return'",[disposable])).id;
  assert.equal(money((await one('select amount from public.bazaar_available_funds_ledger where id=$1',[openingReturn])).amount),80);
  await db.exec('reset role');
  await assert.rejects(query('delete from public.capital_contributions where opening_return_ledger_id=$1',[openingReturn]),/cannot be edited or voided/);
  await db.exec('set role authenticated');
  await deleteBazaar(disposable);
  await deleteBazaar(disposable);
  assert.equal(await state(disposable),undefined);
  assert.equal(await row(disposableProduct),undefined);
  assert.equal((await one('select count(*) as count from public.payments where sale_id=$1',[disposableOrder])).count,0);
  assert.equal((await one('select count(*) as count from public.bazaar_reimbursement_payments where expense_id=$1',[disposableExpense])).count,0);
  assert.equal((await one('select count(*) as count from public.bazaar_opening_funds where event_id=$1',[disposable])).count,0);
  assert.deepEqual(await query("select action from public.audit_logs where table_name='bazaar_events' and record_id=$1",[disposable]),[{ action:'DELETE' }]);
  assert.deepEqual(await funds(),beforeDeleteTest);
  assert.equal((await one('select count(*) as count from public.bazaar_product_templates where id=$1',[template.id])).count,1);
  assertStock(await row(copied),2,30.77);
  assert.equal((await state(legacyId)).status,'completed');
  await created(disposable,'2026-12-28');
  await query("select public.transition_bazaar($1,'active')",[disposable]);
  await deleteBazaar(disposable);
  assert.equal(await state(disposable),undefined);
  await created(disposable,'2026-12-28');

  const imported = (await one("select id from public.previous_bazaar_summaries where name='Profit-only import'")).id;
  const postProfit = (id,cash,gcash) => query('select public.deposit_previous_bazaar_profit($1,$2,$3)',[id,cash,gcash]);
  const balanceBeforeProfit = await funds();
  await assert.rejects(postProfit(imported,60,10),/must add up/);
  await postProfit(imported,50,25);
  await postProfit(imported,50,25);
  const balanceAfterProfit = await funds();
  assert.equal(balanceAfterProfit.cash,balanceBeforeProfit.cash+50);
  assert.equal(balanceAfterProfit.gcash,balanceBeforeProfit.gcash+25);
  assert.equal(balanceAfterProfit.available,balanceBeforeProfit.available+75);
  await assert.rejects(postProfit(imported,75,0),/already added/);
  await assert.rejects(query('update public.previous_bazaar_summaries set reported_profit=80 where id=$1',[imported]),/is fixed/);
  const postedFunds = () => query(`select id,amount,payment_method,movement_date from public.bazaar_available_funds_ledger
    where previous_bazaar_id=$1 order by payment_method`,[imported]);
  const originalPostings = await postedFunds();
  const correctedImport = await one("update public.previous_bazaar_summaries set event_date='2026-11-16' where id=$1 returning event_date::text",[imported]);
  assert.equal(correctedImport.event_date,'2026-11-16');
  await postProfit(imported,50,25);
  assert.deepEqual(await postedFunds(),originalPostings);
  assert.deepEqual(await funds(),balanceAfterProfit);
  assert.deepEqual(await query(`select before_values->>'event_date' as old_date,after_values->>'event_date' as new_date
    from public.audit_logs where table_name='previous_bazaar_summaries' and record_id=$1 and action='UPDATE'`,[imported]),[
    { old_date:'2026-11-15',new_date:'2026-11-16' },
  ]);
  await query("update public.previous_bazaar_summaries set notes='Verified' where id=$1",[imported]);
  const transfer = (id) => query(`insert into public.capital_contributions(contributor,kind,amount,record_date,method,event_id,source_previous_id,source_funding)
    values('Imported capital','transfer',10,'2026-11-30','Cash',$1,$2,'capital')`,[disposable,id]);
  await assert.rejects(transfer(imported),/already in Available Funds/);
  const transferred = (await one(`insert into public.previous_bazaar_summaries(name,event_date,recording_method,reported_profit,available_cash)
    values('Already transferred','2026-11-20','profit_only',30,30) returning id`)).id;
  await transfer(transferred);
  await assert.rejects(postProfit(transferred,30,0),/already has a capital transfer/);
  const deletePrevious = (id) => query('select public.delete_previous_bazaar($1)',[id]);
  await assert.rejects(deletePrevious(transferred),/linked to a capital transfer/);
  const beforeReversal = await funds();
  const beforeUnallocated = (await one('select public.bazaar_unallocated_funds()::numeric as total')).total;
  await deletePrevious(imported);
  await deletePrevious(imported);
  assert.equal(await one('select id from public.previous_bazaar_summaries where id=$1',[imported]),undefined);
  const afterReversal = await funds();
  assert.deepEqual([afterReversal.cash,afterReversal.gcash],[beforeReversal.cash-50,beforeReversal.gcash-25]);
  assert.equal(Number((await one('select public.bazaar_unallocated_funds() as total')).total),Number(beforeUnallocated)-75);
  assert.deepEqual(await query(`select ledger.payment_method,adjustment.cash_delta,adjustment.gcash_delta,ledger.previous_bazaar_id
    from public.bazaar_available_funds_ledger ledger join public.bazaar_funds_adjustments adjustment on adjustment.reversed_deposit_id=ledger.id
    where ledger.id in ($1,$2) order by ledger.payment_method`,originalPostings.map((row) => row.id)),[
    {payment_method:'Cash',cash_delta:'-50.00',gcash_delta:'0.00',previous_bazaar_id:null},
    {payment_method:'GCash',cash_delta:'0.00',gcash_delta:'-25.00',previous_bazaar_id:null},
  ]);
  assert.equal((await one(`select before_values->>'event_date' as event_date from public.audit_logs
    where table_name='previous_bazaar_summaries' and record_id=$1 and action='DELETE'`,[imported])).event_date,'2026-11-16');
  const loss = (await one(`insert into public.previous_bazaar_summaries(name,event_date,recording_method,reported_profit)
    values('Loss','2026-11-20','profit_only',-5) returning id`)).id;
  await assert.rejects(postProfit(loss,0,0),/Only positive net profit/);
  await db.exec('begin');
  try {
    const sameDay = (await one(`insert into public.previous_bazaar_summaries(name,event_date,recording_method,reported_profit)
      values('Cutoff test','2026-11-20','profit_only',25) returning id`)).id;
    await db.exec('reset role');
    await query("update public.bazaar_opening_funds set effective_date=(now() at time zone 'Asia/Manila')::date where event_id is null");
    await db.exec('set role authenticated');
    await db.exec('savepoint opening_cutoff_check');
    await assert.rejects(postProfit(sameDay,25,0),/after the opening balance date/);
    await db.exec('rollback to savepoint opening_cutoff_check');
    await db.exec('reset role');
    await query(`insert into public.bazaar_available_funds_ledger(kind,amount,recorded_by,payment_method,movement_date,previous_bazaar_id)
      values ('deposit',25,$1,'Cash','2026-11-21',$2)`,[admin,sameDay]);
    await db.exec('set role authenticated');
    await db.exec('savepoint original_posting_date_check');
    await assert.rejects(query("update public.previous_bazaar_summaries set event_date='2026-11-22' where id=$1",[sameDay]),/on or before the profit deposit date/);
    await db.exec('rollback to savepoint original_posting_date_check');
    const openingCash = (await funds()).cash;
    await deletePrevious(sameDay);
    assert.equal((await funds()).cash,openingCash-25);
  } finally {
    await db.exec('rollback');
  }

  const unverified = randomUUID();
  await db.exec('reset role');
  await query("insert into auth.users(id,email) values($1,'member@example.test')",[unverified]);
  await query("select set_config('request.jwt.claim.sub',$1,false)",[unverified]);
  await db.exec('set role authenticated');
  await assert.rejects(created(randomUUID(),'2026-12-27'),/Access denied/);
  await assert.rejects(query('select stock_value from public.products'),/permission denied/);
  await db.exec('reset role');
  await query("update public.profiles set active=true,approval_status='approved',role='staff' where id=$1",[unverified]);
  await db.exec('set role authenticated');
  await assert.rejects(deleteBazaar(disposable),/Access denied/);
  await assert.rejects(deletePrevious(transferred),/Access denied/);
  await assert.rejects(postProfit(imported,50,25),/Access denied/);
  assert.deepEqual(await query("update public.previous_bazaar_summaries set event_date='2026-11-14' where id=$1 returning id",[transferred]),[]);

  await testPublicCustomerBalances(db, admin);
  await testRegistrationApproval(db, admin);
  await testUserDeletion(db, admin);
  await testPreviousBazaarBalances(db, admin, unverified);
  await query("select set_config('request.jwt.claim.sub',$1,false)",[admin]);
  await db.exec('set role authenticated');
  const finalStockEvent = randomUUID();
  await created(finalStockEvent,'2026-12-30');
  const lastProduct = await catalog({ product_name:'Last unit fixture',price:30,event_id:finalStockEvent },
    null,randomUUID(),pack({ event:finalStockEvent,packs:1,units_per_pack:6,purchase_cost:4 }));
  await query("select public.transition_bazaar($1,'active')",[finalStockEvent]);
  const attempts = await Promise.allSettled([
    sale(randomUUID(),finalStockEvent,lastProduct,1,30,0),
    sale(randomUUID(),finalStockEvent,lastProduct,1,30,0),
  ]);
  assert.equal(attempts.filter(({ status }) => status === 'fulfilled').length,1);
  assert.match(attempts.find(({ status }) => status === 'rejected').reason.message,/Insufficient stock/);
  assertStock(await row(lastProduct),0,0);
  await query("select set_config('realtime.topic','kkc-bazaar',false)");
  assert.ok((await query("select event from realtime.messages where event='orders' and payload='{}' and private")).length);
  assert.deepEqual(await query("select topic from realtime.messages where topic='kkc-bazaar-admin'"),[]);
  await query("select set_config('request.jwt.claim.sub',$1,false)",[unverified]);
  assert.deepEqual(await query('select event from realtime.messages'),[]);
  await assert.rejects(query('select public.delete_bazaar_customer($1)',[orderCustomer]),/Access denied/);
  await db.exec('reset role');
  await testProductPerformance(db,admin,unverified,finalStockEvent);
  await testProfitSharing(db,admin,unverified);
  await testFixedBazaarBudget(db,admin,unverified,await readFile(new URL(budgetMigration,migrations),'utf8'));
  await db.exec(await readFile(new URL(gcashMigration,migrations),'utf8'));
  await db.exec(await readFile(new URL(directPaymentMigration,migrations),'utf8'));
  await db.exec(await readFile(new URL(deleteSubmissionMigration,migrations),'utf8'));
  await db.exec(await readFile(new URL(customerPaymentStatusMigration,migrations),'utf8'));
  await testGcashPayments(db,admin,unverified);
  const activeBeforeBundles = await one("select id from public.bazaar_events where status='active'");
  await testBundlePricing(db,admin,unverified,activeBeforeBundles?.id);
  await testPieceServing(db,admin,unverified);
  await testTusokIngredients(db,admin,unverified);
  await testQuickRestock(db,admin,unverified);
  await testCustomerDebtPayments(db,admin);
  await testBulkCustomers(db,admin,unverified,orderCustomer);
  await db.exec('reset role');
  const directoryEvent = (await one("select id from public.bazaar_events where status='active'"))?.id ?? null;
  await query("select set_config('request.jwt.claim.sub',$1,false)",[admin]);
  await db.exec('set role authenticated');
  const [{ directory:{ rows:directory } }] = await query('select public.bazaar_customer_directory($1) as directory',[directoryEvent]);
  const customers = await query('select id,archived from public.customers');
  const orders = await query('select id,customer_id,event_id,total,balance,voided_at from public.sales');
  const payments = await query('select sale_id,amount from public.payments');
  const imports = await query('select customer_id,balance,voided_at from public.bazaar_previous_receivables');
  const collections = await query('select customer_id,amount from public.bazaar_previous_collections');
  const cents = (records,field) => records.reduce((total,record) => total+Math.round(Number(record[field])*100),0);
  assert.equal(directory.length,customers.length);
  for (const customer of customers) {
    const summary = directory.find(({id}) => id === customer.id);
    const allOrders = orders.filter(({customer_id}) => customer_id === customer.id);
    const valid = allOrders.filter(({voided_at}) => !voided_at);
    const activeOrders = valid.filter(({event_id}) => directoryEvent != null && event_id === directoryEvent);
    const oldBalance = cents(imports.filter(({customer_id,voided_at}) => customer_id === customer.id && !voided_at),'balance');
    const collected = cents(payments.filter(({sale_id}) => allOrders.some(({id}) => id===sale_id)),'amount') +
      cents(collections.filter(({customer_id}) => customer_id === customer.id),'amount');
    assert.equal(summary.archived,customer.archived);
    assert.equal(summary.count,valid.length);
    assert.equal(Math.round(summary.total*100),cents(valid,'total'));
    assert.equal(Math.round(summary.currentOutstanding*100),cents(activeOrders,'balance'));
    assert.equal(Math.round(summary.balance*100),cents(valid,'balance')+oldBalance);
    assert.equal(Math.round(summary.paid*100),collected);
  }
  const agreements = await query('select expense_id,event_id,finalized_at from public.bazaar_product_profit_shares where cancelled_at is null');
  const expectedPending = [...new Set(agreements.filter(({finalized_at}) => !finalized_at).map(({event_id}) => event_id))].sort();
  const payables = await query('select id,profit_share from public.bazaar_reimbursement_payables where share_percentage>0');
  const { totals } = await one('select public.bazaar_profit_share_totals() as totals');
  const settled = payables.filter(({id}) => agreements.some(({expense_id,event_id}) => expense_id===id && !expectedPending.includes(event_id)));
  assert.deepEqual(totals.pending_events,expectedPending);
  assert.equal(Math.round(totals.finalized_total*100),cents(settled,'profit_share'));
  await db.exec('reset role');
  await db.exec('set role anon');
  await assert.rejects(query('select public.bazaar_customer_directory($1)',[directoryEvent]),/permission denied/);
  await assert.rejects(query('select public.bazaar_profit_share_totals()'),/permission denied/);
  await db.exec('reset role');
  console.log('Passed: customer directory totals, archived balances, refunds and receipts, event attribution, and anonymous access denial.');
  console.log('Passed: schema replay, legacy reconciliation, funds, date uniqueness, configuration copying, stock and checkout, settlement, transfers, cost correction, test bazaar deletion, previous profit posting, and permissions.');
} catch (error) {
  console.error(error.message);
  if (error.where || error.cause?.where) console.error(error.where || error.cause.where);
  if (error.query) console.error(error.query.slice(0,350));
  process.exitCode = 1;
} finally {
  await db.close();
}
