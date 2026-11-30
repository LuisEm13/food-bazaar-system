import { supabase } from '../lib/supabase';
import { result, rows, rpc, save } from './api';
export const listEvents = () => rows('bazaar_events', '*', 'event_date');
export const saveEvent = (values, id) => save('bazaar_events', values, id);
export const setEventStatus = (id, status) => rpc('transition_bazaar', { p_id: id, p_status: status });
export const listPreviousBazaars = () => rows('previous_bazaar_summaries', '*', 'event_date');
export const savePreviousBazaar = (values) => result(supabase.from('previous_bazaar_summaries').upsert(values).select().single());
