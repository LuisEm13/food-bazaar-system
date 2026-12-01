import { rows, rpc } from './api';

export const availableFunds = ({ from, to } = {}) => rpc('bazaar_available_funds', { p_from:from || null, p_to:to || null });
export const unallocatedFunds = async () => ({ available:await rpc('bazaar_unallocated_funds') });
export const addAvailableFunds = (id, amount) => rpc('add_bazaar_available_funds', { p_id:id, p_amount:amount });
export const profitDepositStatus = (eventId) => rpc('bazaar_profit_deposit_status', { p_event_id:eventId });
export const depositNetProfit = (eventId, amount) => rpc('deposit_bazaar_net_profit', { p_event_id:eventId, p_expected_amount:amount });
export const setOpeningFunds = (values) => rpc('set_bazaar_opening_funds', values);
export const recordFundsAdjustment = (values) => rpc('record_bazaar_funds_adjustment', values);
export const listOpeningFunds = () => rows('bazaar_opening_funds', 'id,event_id,effective_date,cash,gcash,notes', 'effective_date');
