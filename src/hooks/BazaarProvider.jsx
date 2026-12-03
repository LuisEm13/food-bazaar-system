import { BazaarContext } from './useBazaar';
import { useData } from './useData';
import { listEvents } from '../services/bazaarService';
import { getSettings } from '../services/settingsService';

export default function BazaarProvider({ children }) {
  const eventsQuery = useData(listEvents,'events');
  const settingsQuery = useData(getSettings);
  const events = eventsQuery.data || [];
  return <BazaarContext.Provider value={{ eventsQuery, settingsQuery, events, settings: settingsQuery.data, active: events.find((event) => event.status === 'active') }}>{children}</BazaarContext.Provider>;
}
