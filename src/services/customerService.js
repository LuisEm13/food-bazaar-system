import { supabase } from '../lib/supabase';
import { result, rows, rpc, save } from './api';
export const listCustomers = () => rows('customers','id,name,notes,contact,created_at,updated_at,archived');
export const listOrderCustomers = (signal) => rows('customers','id,name,contact','created_at',{
  filter:(query) => query.eq('archived',false),signal,
});
export async function customerDirectory(active, signal) {
  try {
    const directory = await rpc('bazaar_customer_directory',{p_active:active ?? null},{ signal });
    return Array.isArray(directory?.rows) ? directory.rows : null;
  } catch (error) {
    if (error.cause?.code === 'PGRST202') return null;
    throw error;
  }
}
export async function saveCustomer(values, id, expectedUpdate) {
  if (!id || !expectedUpdate) return save('customers',values,id);
  const customer = await result(supabase.from('customers').update(values).eq('id',id)
    .eq('updated_at',expectedUpdate).select('id').maybeSingle());
  if (!customer) throw new Error('This record changed while you were editing. Review the latest information before saving.');
  return customer;
}
export const deleteCustomer = (id) => rpc('delete_bazaar_customer',{p_customer:id});
export const manageCustomers = (ids, action, archived) => rpc('manage_bazaar_customers',{
  p_ids:ids,p_action:action,p_archived:archived,
});
