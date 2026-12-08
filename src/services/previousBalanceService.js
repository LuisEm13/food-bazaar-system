import { rows, rpc } from './api';
import { reportData } from './reportService';
import { salesData } from './salesService';

async function withPreviousBalances(load, { event, collection, signal } = {}) {
  const [data, previousBalances, previousCollections] = await Promise.all([
    load({ event,collection,signal }),
    rows('bazaar_previous_receivables','*','bazaar_date',{ signal, filter:event ? (query) => query.eq('event_id',event) : undefined }),
    rows('bazaar_previous_collections','*','paid_at',{ signal, filter:event ? (query) => query.eq(collection ? 'collection_event_id' : 'event_id',event) : undefined }),
  ]);
  return { ...data, previousBalances, previousCollections };
}

export const receiptsData = () => withPreviousBalances(salesData);
export const financialReportData = (scope) => withPreviousBalances(reportData,scope);
export const savePreviousBalance = (values) => rpc('save_previous_history_balance', values);
export const recordPreviousPayment = (values) => rpc('record_previous_bazaar_payment', values);
export const voidPreviousBalance = (id, reason) => rpc('void_previous_bazaar_balance', { p_id:id, p_reason:reason });
