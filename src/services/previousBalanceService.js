import { rows, rpc } from './api';
import { listCustomers } from './customerService';
import { reportData } from './reportService';
import { salesData } from './salesService';

async function withPreviousBalances(load) {
  const [data, previousBalances, previousCollections] = await Promise.all([
    load(), rows('bazaar_previous_receivables', '*', 'bazaar_date'), rows('bazaar_previous_collections', '*', 'paid_at'),
  ]);
  return { ...data, previousBalances, previousCollections };
}

export const receiptsData = () => withPreviousBalances(salesData);
export const financialReportData = () => withPreviousBalances(reportData);
export const previousBalanceHistory = () => withPreviousBalances(async () => ({ customers:await listCustomers() }));

export const savePreviousBalance = (values) => rpc('save_previous_bazaar_balance', values);
export const recordPreviousPayment = (values) => rpc('record_previous_bazaar_payment', values);
export const voidPreviousBalance = (id, reason) => rpc('void_previous_bazaar_balance', { p_id:id, p_reason:reason });
