import { supabase } from '../lib/supabase';
import { result, rows, rpc } from './api';

const openingFields = 'id,event_id,effective_date,cash,gcash,notes';

export const availableFunds = ({ from, to } = {}) => rpc('bazaar_available_funds', { p_from:from || null, p_to:to || null });
export const eventBudget = (eventId, atCompletion = false) => rpc('bazaar_event_budget', {
  p_event:eventId,p_at_completion:atCompletion,
});
export async function openingCapitalForBazaar(eventId) {
  return (await eventBudget(eventId,true))?.starting ?? null;
}
export const allocateBudget = (id, eventId, amount, method, reason) => rpc('allocate_bazaar_budget', {
  p_id:id, p_event:eventId, p_amount:amount, p_method:method, p_reason:reason,
});
export const addAvailableFunds = (id, amount, method, date) => rpc('add_bazaar_cash_funds', { p_id:id, p_amount:amount, p_method:method, p_date:date });
export const profitDepositStatus = (eventId) => rpc('bazaar_profit_deposit_status', { p_event_id:eventId });
export const depositNetProfit = (eventId, amount) => rpc('deposit_bazaar_net_profit', { p_event_id:eventId, p_expected_amount:amount });
export const depositPreviousProfit = (id, cash, gcash) => rpc('deposit_previous_bazaar_profit', { p_previous:id, p_cash:cash, p_gcash:gcash });
export const setOpeningFunds = (values) => rpc('set_bazaar_opening_funds', values);
export const recordFundsAdjustment = (values) => rpc('record_bazaar_funds_adjustment', values);
export const listOpeningFunds = () => rows('bazaar_opening_funds', openingFields, 'effective_date');
export const openingFundsForBazaar = (eventId) => result(
  supabase.from('bazaar_opening_funds').select(openingFields).eq('event_id',eventId).maybeSingle(),
);
