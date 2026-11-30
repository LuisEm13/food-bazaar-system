import { rows, rpc } from './api';

export const listPayables = () => rows('bazaar_reimbursement_payables','*','record_date');
export const listReimbursements = () => rows('bazaar_reimbursement_payments','*','payment_date');
export const recordReimbursement = (values) => rpc('record_bazaar_reimbursement',values);
