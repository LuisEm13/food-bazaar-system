import { rows, rpc, save, withImages } from './api';
export const listExpenses = (options) => rows('expenses', '*', 'record_date', options);
export const voidExpense = (id, reason) => rpc('void_bazaar_finance', { p_table: 'expenses', p_id: id, p_reason: reason });
export const voidPurchaseExpense = (id, reason) => rpc('void_bazaar_purchase_expense', { p_expense:id, p_reason:reason });
export const correctPurchaseCost = (request, id, total, date, reason) =>
  rpc('correct_bazaar_purchase_cost', { p_id:request, p_expense:id, p_total:total, p_date:date, p_reason:reason });
export async function saveExpense(values, file, record) {
  return withImages('bazaar-receipts', { receipt_path:file },
    (images) => save('expenses', { ...values, receipt_path:record?.receipt_path || null, ...images }, record?.id));
}
