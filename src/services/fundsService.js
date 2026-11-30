import { rows, rpc } from './api';

export const availableFunds = ({ from, to } = {}) => rpc('bazaar_available_funds', { p_from:from || null, p_to:to || null });
export const setOpeningFunds = (values) => rpc('set_bazaar_opening_funds', values);
export const recordFundsAdjustment = (values) => rpc('record_bazaar_funds_adjustment', values);
export const listFundsAdjustments = () => rows('bazaar_funds_adjustments', '*', 'record_date');
