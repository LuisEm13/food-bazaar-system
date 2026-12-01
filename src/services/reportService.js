import { rows, rpc } from './api';
import { listCapital } from './capitalService';
import { listExpenses } from './expenseService';
import { listMovements } from './inventoryService';
import { listCategories } from './productService';
import { salesData } from './salesService';
import { listReimbursements } from './reimbursementService';
export const reportProducts = () => rows('products','id:id::text,product_name,price,stock,category_id,is_active,low_stock_threshold,event_id,closing_stock,serving_size');
export const financialSummary = ({ event, from, to, collection } = {}) => rpc('bazaar_financial_summary', { p_event:event || null, p_from:from || null, p_to:to || null, p_collection_event:collection || false });
export async function reportData() {
  const [orders, capital, expenses, movements, products, categories, reimbursements] = await Promise.all([salesData(),listCapital(),listExpenses(),listMovements(),reportProducts(),listCategories(),listReimbursements()]);
  return { ...orders, capital, expenses, movements, products, categories, reimbursements };
}
export async function staffData() {
  const [orders, products] = await Promise.all([salesData(),reportProducts()]);
  return { ...orders, products, capital:[], expenses:[], movements:[], categories:[], reimbursements:[] };
}
export async function compareEvents(events, filters) {
  const summaries = [];
  for (let offset = 0; offset < events.length; offset += 6) {
    summaries.push(...await Promise.all(events.slice(offset,offset + 6).map(async (event) => ({ ...event, ...await financialSummary({ ...filters, event:event.id }) }))));
  }
  return summaries;
}
