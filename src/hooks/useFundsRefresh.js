import { useEffect } from 'react';
import { fundsChanged } from '../services/api';
import { useRealtimeStatus } from './useRealtime';

export function useFundsRefresh(reload, enabled = true) {
  const status = useRealtimeStatus();
  useEffect(() => {
    if (!enabled || status === 'Live') return;
    window.addEventListener(fundsChanged,reload);
    window.addEventListener('focus',reload);
    return () => {
      window.removeEventListener(fundsChanged,reload);
      window.removeEventListener('focus',reload);
    };
  },[enabled,reload,status]);
}
