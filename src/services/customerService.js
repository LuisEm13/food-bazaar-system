import { rows, rpc, save } from './api';
export const listCustomers = () => rows('customers');
export const listOrderCustomers = (signal) => rows('customers','id,name,contact','created_at',{
  filter:(query) => query.eq('archived',false),signal,
});
export const saveCustomer = (values, id) => save('customers', values, id);
export const deleteCustomer = (id) => rpc('delete_bazaar_customer',{p_customer:id});
export const manageCustomers = (ids, action, archived) => rpc('manage_bazaar_customers',{
  p_ids:ids,p_action:action,p_archived:archived,
});
