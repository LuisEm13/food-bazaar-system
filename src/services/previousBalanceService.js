import { rows, rpc } from './api';
import { reportData } from './reportService';
import { listRecorders, listSales, salesData } from './salesService';
import { listPaymentsForCustomer } from './paymentService';

async function withPreviousBalances(load, { event, collection, signal } = {}) {
  const [data, previousBalances, previousCollections] = await Promise.all([
    load({ event,collection,signal }),
    rows('bazaar_previous_receivables','*','bazaar_date',{ signal, filter:event ? (query) => query.eq('event_id',event) : undefined }),
    rows('bazaar_previous_collections','*','paid_at',{ signal, filter:event ? (query) => query.eq(collection ? 'collection_event_id' : 'event_id',event) : undefined }),
  ]);
  return { ...data, previousBalances, previousCollections };
}

export const receiptsData = () => withPreviousBalances(salesData);
export async function customerHistory(customer, signal) {
  const options = { signal,filter:(query) => query.eq('customer_id',customer) };
  const [sales,payments,recorders,previousBalances,previousCollections] = await Promise.all([
    listSales(options),listPaymentsForCustomer(customer,signal),listRecorders(),
    rows('bazaar_previous_receivables','*','bazaar_date',options),
    rows('bazaar_previous_collections','*','paid_at',options),
  ]);
  return { sales,payments,recorders,previousBalances,previousCollections };
}
export const financialReportData = (scope) => withPreviousBalances(reportData,scope);
export const savePreviousBalance = (values) => rpc('save_previous_history_balance', values);
export const recordPreviousPayment = (values) => rpc('record_previous_bazaar_payment', values);
export const voidPreviousBalance = (id, reason) => rpc('void_previous_bazaar_balance', { p_id:id, p_reason:reason });
