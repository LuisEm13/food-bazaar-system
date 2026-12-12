import { supabase } from '../lib/supabase';

export async function result(promise) {
  const { data, error } = await promise;
  if (error) {
    const messages = { '42501': 'You do not have permission to perform this action.', '23505': 'That record already exists.', '23514': 'Check the values entered and try again.', '23503': 'A related record is no longer available.', PGRST205: 'The bazaar database has not been installed. See the project setup guide.', PGRST202: 'The bazaar database migration is required.', '22P02': 'Enter a valid value for each field.' };
    throw new Error(messages[error.code] || (error.message || 'The request could not be completed.'), { cause:error });
  }
  return data;
}

export async function rows(table, select = '*', order = 'created_at', { filter, signal } = {}) {
  const records = [];
  const size = 500;
  for (let offset = 0; ; offset += size) {
    const query = supabase.from(table).select(select);
    const filtered = filter ? filter(query) : query;
    const request = filtered.order(order, { ascending: false }).order('id').range(offset, offset + size - 1);
    const page = await result(signal ? request.abortSignal(signal) : request);
    records.push(...page);
    if (page.length < size) return records;
  }
}
export const fundsChanged = 'bazaar-funds-changed';
const fundsTables = new Set(['capital_contributions','expenses']);
const fundsRpcs = new Set([
  'create_bazaar_order','record_bazaar_payment','void_bazaar_order','void_bazaar_finance',
  'receive_bazaar_purchase','save_bazaar_catalog_product','save_bazaar_produced_product','void_bazaar_purchase_expense',
  'save_bazaar_product_with_purchase_funding',
  'set_bazaar_opening_funds','record_bazaar_funds_adjustment','record_bazaar_reimbursement',
  'record_bazaar_contributor_payment','adjust_bazaar_profit_share',
  'add_bazaar_available_funds','deposit_bazaar_net_profit','transition_bazaar',
  'add_bazaar_cash_funds','complete_date_bazaar','correct_bazaar_purchase_cost','set_bazaar_central_opening','delete_test_bazaar',
  'deposit_previous_bazaar_profit','delete_previous_bazaar','record_previous_bazaar_payment',
  'allocate_bazaar_budget','record_bazaar_funded_reimbursement',
  'review_gcash_payment',
  'record_customer_debt_payment','reverse_customer_debt_payment',
]);

export async function save(table, values, id) {
  const data = await result((id ? supabase.from(table).update(values).eq('id', id) : supabase.from(table).insert(values)).select().single());
  if (table === 'categories') invalidateSharedRead('categories');
  if (fundsTables.has(table)) window.dispatchEvent(new Event(fundsChanged));
  return data;
}

export async function rpc(name, args = {}, { signal } = {}) {
  const request = supabase.rpc(name,args);
  const data = await result(signal ? request.abortSignal(signal) : request);
  if (fundsRpcs.has(name)) window.dispatchEvent(new Event(fundsChanged));
  return data;
}

async function upload(bucket, file) {
  if (!file?.size) return undefined;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) throw new Error('Choose a JPG, PNG or WebP image under 5 MB.');
  const path = crypto.randomUUID() + '.' + file.type.split('/')[1];
  await result(supabase.storage.from(bucket).upload(path, file));
  return path;
}
export async function withImages(bucket, files, persist) {
  const paths = {};
  let persisting = false;
  try {
    for (const [key, file] of Object.entries(files)) {
      const path = await upload(bucket, file);
      if (path) paths[key] = path;
    }
    persisting = true;
    return await persist(paths);
  } catch (error) {
    // A network failure during the database write may still leave a committed record.
    const knownRejection = ['P0001','42501','23502','23503','23505','23514','22P02','22003','PGRST202','PGRST204','PGRST205'].includes(error.cause?.code);
    if ((!persisting || knownRejection) && Object.keys(paths).length) {
      await supabase.storage.from(bucket).remove(Object.values(paths)).catch(() => {});
    }
    throw error;
  }
}
const signedImages = new Map();
const sharedReads = new Map();

export function clearSignedImages() {
  signedImages.clear();
  sharedReads.clear();
}

export function invalidateSharedRead(key) {
  sharedReads.delete(key);
}

export function sharedRead(key, load, ttl = 0) {
  const cached = sharedReads.get(key);
  if (cached && cached.expires > Date.now()) return cached.promise;
  const entry = { expires:Infinity, promise:null };
  entry.promise = load().then((value) => {
    entry.expires = Date.now()+ttl;
    if (!ttl && sharedReads.get(key) === entry) sharedReads.delete(key);
    return value;
  },(error) => {
    if (sharedReads.get(key) === entry) sharedReads.delete(key);
    throw error;
  });
  sharedReads.set(key,entry);
  return entry.promise;
}
export async function signedImage(bucket, path) {
  if (!path) return null;
  const key = `${bucket}/${path}`;
  const current = signedImages.get(key);
  if (current && current.expires > Date.now()) return current.url;

  const url = result(supabase.storage.from(bucket).createSignedUrl(path, 3600)).then((data) => data.signedUrl);
  signedImages.delete(key);
  signedImages.set(key,{ url,expires:Date.now()+55*60*1000 });
  if (signedImages.size > 300) signedImages.delete(signedImages.keys().next().value);
  try { return await url; }
  catch (error) {
    if (signedImages.get(key)?.url === url) signedImages.delete(key);
    throw error;
  }
}
