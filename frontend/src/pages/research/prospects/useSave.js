/** D7857 (#7857) — one write of a prospect at a time, shared by the detail's sheets and its links. */
import { useEffect, useRef, useState } from 'react';
import { saveFailure, staleCopy } from './prospectsRead.js';

/** One save at a time, its failure in words and the newer copy a stale save carries. */
export function useSave(options) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  const [newer, setNewer] = useState(null);
  const sending = useRef(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const save = async (work) => {
    if (sending.current) return null;
    sending.current = true;
    setBusy(true);
    setFailure(null);
    setNewer(null);
    try {
      const answer = await work();
      return live.current ? answer.prospect : null;
    } catch (err) {
      if (live.current) { setNewer(staleCopy(err)); setFailure(saveFailure(err, options)); }
      return null;
    } finally {
      sending.current = false;
      if (live.current) setBusy(false);
    }
  };
  return { busy, failure, newer, save, sending, clear: () => { setFailure(null); setNewer(null); } };
}
