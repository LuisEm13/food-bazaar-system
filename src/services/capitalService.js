import { rows, rpc, save } from './api';
export const listCapital = (options) => rows('capital_contributions', '*', 'record_date', options);
export const saveCapital = (values, id) => save('capital_contributions', values, id);
export const voidCapital = (id, reason) => rpc('void_bazaar_finance', { p_table: 'capital_contributions', p_id: id, p_reason: reason });
