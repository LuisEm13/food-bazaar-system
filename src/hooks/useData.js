import { useEffect, useState } from 'react';

const initial = { loader: null, data: null, error: '', loading: true };
export function useData(loader) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState(initial);
  useEffect(() => {
    let live = true;
    const run = async () => {
      if (live) setState((old) => ({ loader, data: old.loader === loader ? old.data : null, error: '', loading: true }));
      try {
        const data = await loader();
        if (live) setState({ loader, data, error: '', loading: false });
      } catch (error) {
        if (live) setState((old) => ({ ...old, loader, error: error.message, loading: false }));
      }
    };
    void Promise.resolve().then(() => { if (live) return run(); });
    return () => { live = false; };
  }, [loader, attempt]);
  const { data, error, loading } = state.loader === loader ? state : initial;
  return { data, error, loading, reload: () => setAttempt((value) => value + 1) };
}
