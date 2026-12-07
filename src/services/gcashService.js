import { supabase } from '../lib/supabase';
import { rpc } from './api';

export const getPaymentSettings = () => rpc('get_gcash_payment_settings');
export const savePaymentSettings = (settings) => rpc('save_gcash_payment_settings',{p_settings:settings});
export const openPayment = (selection) => rpc('open_gcash_payment',{p_selection:selection});
export const paymentSubmissionCount = () => rpc('count_pending_gcash_payments');
export const submissions = ({status,search,bazaar,from,to,page}) => rpc('list_gcash_submissions',{
  p_status:status || null,p_search:search || null,p_bazaar:bazaar || null,p_from:from || null,p_to:to || null,p_offset:page*25,
});
export const paymentDetail = (id,amount = null,received = null) => rpc('get_gcash_submission',{
  p_id:id,p_amount:amount || null,p_received:received || null,
});
export const reviewPayment = (details) => rpc('review_gcash_payment',details);
export const rejectPayment = (id,note,reason) => rpc('reject_gcash_payment',{p_id:id,p_note:note,p_customer_reason:reason});
export const paymentStatusRecovery = (id) => rpc('get_gcash_status_recovery',{p_id:id});
export const deleteSubmission = (id,status) => rpc('delete_gcash_submission',{p_id:id,p_expected_status:status});
export const retryPaymentEmail = (id) => rpc('retry_gcash_notification',{p_id:id});

export async function paymentImage(action,{file,token,requestId,amount,id,onProgress} = {}) {
  const headers = { 'x-gcash-action':action,apikey:import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY };
  if (token) headers['x-gcash-token']=token;
  if (requestId) { headers['x-gcash-request']=requestId; headers['x-gcash-amount']=amount; }
  if (id) headers['x-gcash-submission']=id;
  if (action.startsWith('admin-')) {
    const {data,error}=await supabase.auth.getSession();
    if (error || !data.session) throw new Error('Administrator access is required.');
    headers.Authorization='Bearer '+data.session.access_token;
  }
  const endpoint=new URL('/functions/v1/gcash-payments',import.meta.env.VITE_SUPABASE_URL);
  return new Promise((resolve,reject) => {
    const xhr=new XMLHttpRequest();
    const unavailable=() => reject(new Error('The payment service is unavailable. Please try again.'));
    xhr.open('POST',endpoint.href);
    xhr.timeout=60000;
    xhr.responseType=action==='qr' ? 'blob' : 'json';
    Object.entries(headers).forEach(([header,value]) => xhr.setRequestHeader(header,value));
    if (file) xhr.setRequestHeader('Content-Type',file.type);
    if (onProgress) xhr.upload.onprogress=(event) => { if (event.lengthComputable) onProgress(event.loaded/event.total); };
    xhr.onload=async () => {
      if (xhr.status>=200 && xhr.status<300 && xhr.response) return resolve(xhr.response);
      if (action==='qr') {
        try {
          const error=JSON.parse(await xhr.response.text());
          return reject(new Error(error.error));
        } catch { return unavailable(); }
      }
      reject(new Error(xhr.response?.error || 'The payment service is unavailable. Please try again.'));
    };
    xhr.onerror=unavailable;
    xhr.ontimeout=unavailable;
    xhr.send(file ?? null);
  });
}
