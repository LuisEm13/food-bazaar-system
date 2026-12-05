import { rows, rpc } from './api';

export const listPayables = () => rows('bazaar_reimbursement_payables','*','record_date');
export const listReimbursements = () => rows('bazaar_reimbursement_payments','*','payment_date');
export function recordReimbursement({ p_allocation, p_source, ...values }) {
  if (p_source && p_source !== 'general') return rpc('record_bazaar_funded_reimbursement',{
    ...values,p_source,p_allocation:p_allocation || 'advance',
  });
  return p_allocation ? rpc('record_bazaar_contributor_payment',{ ...values,p_allocation }) : rpc('record_bazaar_reimbursement',values);
}
export const adjustProfitShare = (values) => rpc('adjust_bazaar_profit_share',values);
export async function profitShareSummary(eventId) {
  try {
    const result = await rpc('bazaar_product_share_summary',{ p_event:eventId });
    return result?.rows ? result : { rows:[] };
  } catch (error) {
    if (error.cause?.code === 'PGRST202') return { rows:[] };
    throw error;
  }
}
