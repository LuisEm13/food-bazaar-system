import { useCallback, useEffect, useRef, useState } from 'react';
import { useRealtimeRefresh } from './useRealtime';

const initial = { scope:null, loader:null, data:null, error:'', loading:true };
export function useData(loader, domains, { abortable = false, scope = loader } = {}) {
  const [state, setState] = useState(initial);
  const request = useRef(null);
  const reload = useCallback(() => request.current?.(),[]);
  useEffect(() => {
    let live = true;
    let running = false;
    let pending = false;
    const controller = abortable ? new AbortController() : null;
    const run = async () => {
      if (!live) return;
      pending = false;
      setState((old) => ({ scope, loader, data:old.scope === scope ? old.data : null, error:'', loading:true }));
      try {
        const data = await (controller ? loader(controller.signal) : loader());
        if (live) setState({ scope, loader, data, error:'', loading:false });
      } catch (error) {
        if (live) setState((old) => ({ ...old, scope, error:error.message, loading:false }));
      } finally {
        running = false;
        if (live && pending) refresh();
      }
    };
    function refresh() {
      if (running) { pending = true; return; }
      running = true;
      void Promise.resolve().then(run);
    }
    request.current = refresh;
    refresh();
    return () => { live = false; controller?.abort(); request.current = null; };
  },[loader,abortable,scope]);
  useRealtimeRefresh(domains,reload);
  const current = state.scope === scope ? state : initial;
  const { data, error } = current;
  const loading = current.loading || current.loader !== loader;
  return { data, error, loading, refreshing:loading && data != null, reload };
}
