import { useEffect } from 'react';
import { fundsChanged } from '../services/api';

export function useFundsRefresh(reload, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    window.addEventListener(fundsChanged,reload);
    window.addEventListener('focus',reload);
    return () => {
      window.removeEventListener(fundsChanged,reload);
      window.removeEventListener('focus',reload);
    };
  },[enabled,reload]);
}
