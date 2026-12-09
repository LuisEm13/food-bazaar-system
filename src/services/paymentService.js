import { supabase } from '../lib/supabase';
import { result, rows, rpc } from './api';
export const listPayments = (options) => rows('payments', '*', 'paid_at', options);
export const recordPayment = (values) => rpc('record_bazaar_payment', values);
export const listCustomerPaymentReceipts = () => rows('bazaar_customer_payment_receipts','*','paid_at');
export const getCustomerPaymentReceipt = (id) => result(supabase.from('bazaar_customer_payment_receipts').select('*').eq('id',id).single());
export const recordCustomerPayment = (values) => rpc('record_customer_debt_payment',values);
export const reverseCustomerPayment = (id,reason) => rpc('reverse_customer_debt_payment',{p_receipt:id,p_reason:reason});
