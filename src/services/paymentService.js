import { rows, rpc } from './api';
export const listPayments = () => rows('payments', '*', 'paid_at');
export const recordPayment = (values) => rpc('record_bazaar_payment', values);
