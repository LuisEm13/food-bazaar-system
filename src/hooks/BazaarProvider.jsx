import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { BazaarContext } from './useBazaar';
import { useAuth } from './useAuth';
import { useData } from './useData';
import { listEvents } from '../services/bazaarService';
import { getSettings } from '../services/settingsService';
import { day } from '../utils/formatDate';

const emptyEvents = [];
const linkedPages = new Set(['/products', '/reports', '/finance', '/payments']);

export default function BazaarProvider({ children }) {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const key = 'kkc-selected-bazaar:' + user.id;
  const previousEvents = useRef([]);
  const [eventRevision,setEventRevision] = useState(0);
  const eventLoader = useCallback(async (signal) => {
    const events = await listEvents(signal);
    if (signal.aborted) return events;
    if (JSON.stringify(events) !== JSON.stringify(previousEvents.current)) previousEvents.current = events;
    return previousEvents.current;
  // Creating an event cancels any read that started before the write.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[eventRevision]);
  const [selectedId, setSelectedId] = useState(() => {
    try { return localStorage.getItem(key); }
    catch { return null; }
  });
  const [handledLink, setHandledLink] = useState(null);
  const eventsQuery = useData(eventLoader,'events',{ abortable:true,scope:user.id });
  const settingsQuery = useData(getSettings);
  const events = eventsQuery.data ?? emptyEvents;
  const selectableEvents = events.filter((event) => ['active','upcoming','completed'].includes(event.status));
  const active = events.find((event) => event.status === 'active');
  const upcomingEvents = events.filter((event) => event.status === 'upcoming');
  const today = day();
  // listEvents returns the most recent dates first.
  const upcoming = upcomingEvents.filter((event) => event.event_date >= today).at(-1) ?? upcomingEvents[0];
  const previous = events.find((event) => event.status === 'completed');
  const linkId = linkedPages.has(location.pathname) ? new URLSearchParams(location.search).get('event') : null;
  const linked = linkId && handledLink !== location.key ? selectableEvents.find((event) => event.id === linkId) : null;
  const selected = linked ?? selectableEvents.find((event) => event.id === selectedId) ?? active ?? upcoming ?? previous;
  const validatedId = selected?.id ?? null;

  if (eventsQuery.data && !eventsQuery.error) {
    if (linkId && handledLink !== location.key) setHandledLink(location.key);
    if (selectedId !== validatedId && !eventsQuery.refreshing) setSelectedId(validatedId);
  }
  useEffect(() => {
    if (!eventsQuery.data || eventsQuery.error || eventsQuery.refreshing) return;
    try {
      if (validatedId) localStorage.setItem(key, validatedId);
      else localStorage.removeItem(key);
    } catch { /* The selection still works in memory. */ }
  }, [key, validatedId, eventsQuery.data, eventsQuery.error, eventsQuery.refreshing]);

  function selectEvent(id) {
    if (!selectableEvents.some((event) => event.id === id)) return;
    setSelectedId(id);
    if (linkId && linkId !== id) {
      const params = new URLSearchParams(location.search);
      params.delete('event');
      navigate({ pathname:location.pathname,search:params.toString(),hash:location.hash },{ replace:true,state:location.state });
    }
  }

  function selectCreatedEvent(id) {
    setSelectedId(id);
    try { localStorage.setItem(key,id); }
    catch { /* The selection still works in memory. */ }
    // Start a fresh read after the creation RPC, even if an older list request is still running.
    setEventRevision((revision) => revision+1);
  }

  return <BazaarContext.Provider value={{ eventsQuery, settingsQuery, events, selectableEvents, settings:settingsQuery.data,
    active, selected, selectEvent, selectCreatedEvent }}>{children}</BazaarContext.Provider>;
}
