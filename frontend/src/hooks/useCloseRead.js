import { useCallback, useEffect, useRef, useState } from 'react';

/** D10653: one read of the period close. A reload keeps what is on screen until the answer comes; a failed one says so and shows no old figure as new. */
export function useCloseRead(load, key) {
  const [state, setState] = useState({ key, loading: true, data: null, error: null });
  const attempt = useRef(0);
  const latest = useRef(load);
  latest.current = load;
  const reload = useCallback(async () => {
    const own = ++attempt.current;
    setState((old) => ({ key, loading: true, error: null, data: old.key === key ? old.data : null }));
    try {
      const data = await latest.current();
      if (own === attempt.current) setState({ key, loading: false, data, error: null });
      return data;
    } catch (error) {
      if (own === attempt.current) setState({ key, loading: false, data: null, error });
      return null;
    }
  }, [key]);
  useEffect(() => { reload(); return () => { attempt.current += 1; }; }, [reload]);
  return state.key === key ? { ...state, reload } : { key, loading: true, data: null, error: null, reload };
}
