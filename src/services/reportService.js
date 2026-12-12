import { rows, rpc, signedImage } from './api';
import { openingCapitalForBazaar } from './fundsService';
import { listCapital } from './capitalService';
import { listExpenses } from './expenseService';
import { listMovements } from './inventoryService';
import { listCategories, readProductRows } from './productService';
import { salesData } from './salesService';
import { listReimbursements, profitShareSummary } from './reimbursementService';
import { sumMoney } from '../utils/calculations';
export async function reportProducts() {
  const { products } = await readProductRows('id:id::text,product_name,price,stock,category_id,is_active,low_stock_threshold,event_id,closing_stock,serving_size,configuration',{},true);
  return products;
}

export async function dashboardData({event,inventoryEvent,from,to,admin,signal}) {
  const dateFilter = (column, timestamp = false, transfers = false) => (query) => {
    if (event) query = transfers ? query.or(`event_id.eq.${event},source_event_id.eq.${event}`) : query.eq('event_id',event);
    if (from) query = query.gte(column,timestamp ? `${from}T00:00:00+08:00` : from);
    if (!to) return query;
    if (!timestamp) return query.lte(column,to);
    const next = new Date(`${to}T00:00:00+08:00`);
    next.setUTCDate(next.getUTCDate()+1);
    return query.lt(column,next.toISOString());
  };
  const [sales,payments,expenses,capital,products] = await Promise.all([
    rows('sales','id,event_id,customer_name,total,balance,status,voided_at,order_no,created_at,sale_items(product_id:product_id::text,product_name,quantity,subtotal)',
      'created_at',{signal,filter:dateFilter('created_at',true)}),
    rows('payments','id,sale_id,event_id,method,amount,paid_at,sale:sales(order_no)',
      'paid_at',{signal,filter:dateFilter('paid_at',true)}),
    admin ? rows('expenses','id,event_id,name,amount,record_date,voided_at,funding_source','record_date',{signal,filter:dateFilter('record_date')}) : [],
    admin ? rows('capital_contributions','id,event_id,source_event_id,source_previous_id,kind,amount,record_date,voided_at',
      'record_date',{signal,filter:dateFilter('record_date',false,true)}) : [],
    rows('products','id:id::text,event_id,product_name,stock,closing_stock,low_stock_threshold,is_active','created_at',{signal,filter:(query) => {
      const active = query.eq('is_active',true);
      if (inventoryEvent === undefined) return active;
      return inventoryEvent === null ? active.is('event_id',null) : active.eq('event_id',inventoryEvent);
    }}),
  ]);
  return {sales,payments,expenses,capital,products,movements:[]};
}
export async function productPerformance(event, { includeImages = true } = {}) {
  const data = await rpc('bazaar_product_performance',{p_event:event}).catch((problem) => {
    if (problem.cause?.code === 'PGRST202') throw new Error('Product Performance will be available after the database update.',{cause:problem});
    throw problem;
  });
  if (!includeImages) return data;
  const products = await Promise.all(data.rows.map(async (row) => ({
    ...row, image:await signedImage('bazaar-product-images',row.image_path).catch(() => null),
  })));
  return { ...data, rows:products };
}
export const financialSummary = ({ event, from, to, collection } = {}) => rpc('bazaar_financial_summary', { p_event:event || null, p_from:from || null, p_to:to || null, p_collection_event:collection || false });

const shareTotal = (sharing) => sharing.rows.length ? sharing.contributor_shares ?? null : 0;

async function sumEventShares(events, finalized = 0) {
  const shares = [];
  for (let offset = 0; offset < events.length; offset += 6) {
    shares.push(...await Promise.all(events.slice(offset,offset+6).map(async (id) => shareTotal(await profitShareSummary(id)))));
  }
  return { contributorShares:shares.some((share) => share == null) ? null : sumMoney([finalized,...shares],(share) => share) };
}

async function financialProfitShares({ event, from, to }) {
  if (event && !from && !to) {
    const sharing = await profitShareSummary(event);
    return { sharing, contributorShares:shareTotal(sharing) };
  }
  if (!from && !to && !event) {
    const totals = await rpc('bazaar_profit_share_totals').catch((error) => {
      if (error.cause?.code === 'PGRST202') return null;
      throw error;
    });
    if (Array.isArray(totals?.pending_events)) return sumEventShares(totals.pending_events,totals.finalized_total);
  }
  const agreements = await rows('bazaar_reimbursement_payables','id,event_id,product_id','record_date',{
    filter:(query) => event ? query.gt('share_percentage',0).eq('event_id',event) : query.gt('share_percentage',0),
  });
  if (from || to) return { contributorShares:0, sharedProductIds:new Set(agreements.map((row) => String(row.product_id))) };
  const events = [...new Set(agreements.map((row) => row.event_id).filter(Boolean))];
  return sumEventShares(events);
}

export async function financialOverview(options) {
  const [summary, sharing] = await Promise.all([financialSummary(options),financialProfitShares(options).catch((error) => ({
    contributorShares:null, sharingError:error.message,
  }))]);
  return { ...summary,...sharing };
}
export async function reportData({ event, collection, signal } = {}) {
  const scope = { signal, filter:event ? (query) => query.eq('event_id',event) : undefined };
  const transferScope = { signal, filter:event ? (query) => query.or(`event_id.eq.${event},source_event_id.eq.${event}`) : undefined };
  const [orders, capital, expenses, movements, products, categories, reimbursements] = await Promise.all([
    salesData({event,collection,signal}),listCapital(transferScope),listExpenses(scope),listMovements(scope),reportProducts(),listCategories(),listReimbursements(),
  ]);
  return { ...orders, capital, expenses, movements, products, categories, reimbursements };
}
export async function staffData(scope) {
  const [orders, products] = await Promise.all([salesData(scope),reportProducts()]);
  return { ...orders, products, capital:[], expenses:[], movements:[], categories:[], reimbursements:[] };
}
export async function compareEvents(events, { includeOpeningCapital = false, ...filters } = {}) {
  const summaries = [];
  for (let offset = 0; offset < events.length; offset += 6) {
    summaries.push(...await Promise.all(events.slice(offset,offset + 6).map(async (event) => {
      const [summary,capitalReceived] = await Promise.all([
        financialSummary({ ...filters, event:event.id }),
        includeOpeningCapital ? openingCapitalForBazaar(event.id) : null,
      ]);
      return { ...event,...summary,capitalReceived };
    })));
  }
  return summaries;
}
