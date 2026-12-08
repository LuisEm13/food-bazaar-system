import { createContext, useContext, useState } from 'react';
export const BazaarContext = createContext(null);
export const useBazaar = () => useContext(BazaarContext);

// Reporting modes are local to the page and expire when the global event changes.
export function useBazaarScope(...localModes) {
  const { selected, selectEvent } = useBazaar();
  const id = selected?.id ?? null;
  const [override, setOverride] = useState(null);
  const scope = override?.id === id ? override.value : id;
  if (override && override.id !== id) setOverride(null);

  function setScope(value) {
    if (localModes.includes(value)) setOverride({ id, value });
    else {
      setOverride(null);
      selectEvent(value);
    }
  }
  return [scope, setScope];
}
