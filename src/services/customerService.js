import { rows, save } from './api';
export const listCustomers = () => rows('customers');
export const saveCustomer = (values, id) => save('customers', values, id);
