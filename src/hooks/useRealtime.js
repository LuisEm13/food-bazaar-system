import { createContext, useContext, useEffect } from 'react';

export const RealtimeContext = createContext(null);
export const useRealtimeStatus = () => useContext(RealtimeContext)?.status;

export function useRealtimeRefresh(domains, reload) {
  const subscribe = useContext(RealtimeContext)?.subscribe;
  useEffect(() => {
    if (domains && subscribe) return subscribe(domains,reload);
  },[domains,reload,subscribe]);
}
