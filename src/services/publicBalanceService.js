async function lookup(endpoint, input, signal) {
  const url = new URL(`/rest/v1/rpc/${endpoint}`, import.meta.env.VITE_SUPABASE_URL);
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  const response = await fetch(url, {
    method:'POST',
    headers:{ apikey:key, 'Content-Type':'application/json' },
    body:JSON.stringify(input),
    cache:'no-store',
    signal,
  });
  const data = await response.json().catch(() => null);
  if (data?.error) throw new Error(data.error);
  if (!response.ok || !data) throw new Error('The balance checker is unavailable. Please try again later.');
  return data;
}

export async function searchCustomerBalances(name, signal) {
  const data = await lookup('search_customer_balances',{ p_name:name },signal);
  return data.matches;
}

export const getCustomerBalance = (selection, signal) =>
  lookup('get_customer_balance',{ p_selection:selection },signal);

async function paymentStatus(input,signal) {
  const response = await fetch('/api/payment-status',{
    method:'POST',headers:{ 'Content-Type':'application/json' },credentials:'same-origin',cache:'no-store',
    body:JSON.stringify(input),signal,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || 'Payment status could not be loaded. Try refreshing your balance.');
  return data;
}

export const rememberPayment = (key,signal) => paymentStatus({ key },signal);
export const getPaymentSubmissions = (selection,signal) => paymentStatus({ selection },signal);
