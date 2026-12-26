// D10636 (#10636): one read of a project's Work: loading, ready, off (Work is not switched on), denied or error.
import { useCallback, useEffect, useState } from 'react';

const refused = (e) => e?.status === 403 || (e?.status === 404 && (e.code || e.data?.error) === 'not_found');
/** One read on its own, so a failed one costs its own card and not the page. */
export function useWorkRead(call) {
  const [read, setRead] = useState({ status: 'loading' });
  const load = useCallback(async () => {
    try { const r = await call(); return r.available ? { status: 'ready', data: r.data } : { status: 'off' }; } catch (e) { return { status: refused(e) ? 'denied' : 'error' }; }
  }, [call]);
  useEffect(() => { let live = true; setRead({ status: 'loading' }); load().then((r) => { if (live) setRead(r); }); return () => { live = false; }; }, [load]);
  return [read, async () => { setRead({ status: 'loading' }); setRead(await load()); }];
}
