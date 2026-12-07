import { supabase } from '../lib/supabase';
import { result, rows, rpc } from './api';
import { listCustomers } from './customerService';
import { listPayments } from './paymentService';
const fields = '*,sale_items(id,sale_id,product_id:product_id::text,product_name,serving_size,quantity,unit_price,subtotal';
async function withPricingSnapshot(read) {
  try { return await read(fields + ',pricing_snapshot)'); }
  catch (problem) {
    const { code,message } = problem.cause ?? {};
    if ((code !== '42703' && code !== 'PGRST204') || !message?.includes('pricing_snapshot')) throw problem;
    return read(fields + ')');
  }
}
export const listSales = () => withPricingSnapshot((selection) => rows('sales', selection));
export const getSale = (id) => withPricingSnapshot((selection) => result(supabase.from('sales').select(selection + ',payments(*)').eq('id', id).single()));
export const createOrder = (values) => rpc('create_bazaar_order', values);
export const editOrder = (values) => rpc('edit_bazaar_order', values);
export const voidOrder = (id, reason) => rpc('void_bazaar_order', { p_sale: id, p_reason: reason });
export const listRecorders = () => rpc('bazaar_recorders');

export async function salesData() {
  const [sales, payments, customers, recorders] = await Promise.all([listSales(), listPayments(), listCustomers(), listRecorders()]);
  return { sales, payments, customers, recorders };
}
