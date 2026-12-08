import { supabase } from '../lib/supabase';
import { result, rows, rpc, save } from './api';
import { bazaarDate } from '../utils/formatDate';
export async function listEvents(signal) {
  const events = await rows('bazaar_events', '*', 'event_date', { signal });
  const counts = new Map();
  for (const event of events) counts.set(event.event_date, (counts.get(event.event_date) || 0) + 1);
  return events.map((event) => ({
    ...event,
    legacy_name: event.name,
    name: 'Bazaar — ' + bazaarDate(event.event_date) + (counts.get(event.event_date) > 1 ? ' (' + event.name + ')' : ''),
  }));
}
export const saveEvent = (values, id) => save('bazaar_events', values, id);
export const createEvent = (id, date, lineup) => rpc('create_date_bazaar', { p_id:id, p_date:date, p_products:lineup });
export const completeEvent = (id, review) => rpc('complete_date_bazaar', { p_event:id, p_review:review });
export const deleteEvent = (id) => rpc('delete_test_bazaar', { p_event:id });
export async function previousLineup(events, date, sourceId) {
  for (const event of events.filter((item) => item.event_date < date && item.status === 'completed' && (!sourceId || sourceId === item.id))) {
    const products = await rpc('bazaar_reusable_lineup', { p_event:event.id });
    if (products.length) return { event, products };
  }
  return null;
}
export const setEventStatus = (id, status) => rpc('transition_bazaar', { p_id: id, p_status: status });
export const listPreviousBazaars = ({ includeDeposits = false } = {}) => rows('previous_bazaar_summaries',
  includeDeposits ? '*,profit_deposits:bazaar_available_funds_ledger(amount,payment_method,movement_date)' : '*', 'event_date');
export const savePreviousBazaar = (values) => result(supabase.from('previous_bazaar_summaries').upsert(values).select().single());
export const deletePreviousBazaar = (id) => rpc('delete_previous_bazaar', { p_previous:id });
