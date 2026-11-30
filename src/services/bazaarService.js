import { rows, rpc, save } from './api';
export const listEvents = () => rows('bazaar_events', '*', 'event_date');
export const saveEvent = (values, id) => save('bazaar_events', values, id);
export const setEventStatus = (id, status) => rpc('transition_bazaar', { p_id: id, p_status: status });
