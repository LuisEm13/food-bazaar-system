import { rows, rpc } from './api';
export const listPayments = (options) => rows('payments', '*', 'paid_at', options);
export const recordPayment = (values) => rpc('record_bazaar_payment', values);
