import { useCallback, useEffect, useRef, useState } from 'react';
import { useRealtimeRefresh } from './useRealtime';

const initial = { loader: null, data: null, error: '', loading: true };
export function useData(loader, domains, { abortable = false } = {}) {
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
      setState((old) => ({ loader, data: old.loader === loader ? old.data : null, error: '', loading: true }));
      try {
        const data = await (controller ? loader(controller.signal) : loader());
        if (live) setState({ loader, data, error: '', loading: false });
      } catch (error) {
        if (live) setState((old) => ({ ...old, loader, error: error.message, loading: false }));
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
  },[loader,abortable]);
  useRealtimeRefresh(domains,reload);
  const { data, error, loading } = state.loader === loader ? state : initial;
  return { data, error, loading, reload };
}
