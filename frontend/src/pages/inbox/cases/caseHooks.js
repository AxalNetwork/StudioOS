/**
 * D10633 (#10633) — a read that keeps what is drawn, and a quiet check for something newer. The packet's `useRead`
 * (#10613) clears the page on every run; a list or a case being read must stay where it is.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

/** `[read, load, put]`. `load()` starts again from loading. An answer to an earlier run is never drawn. */
export function useLoad(fn) {
  const [read, setRead] = useState({ status: 'loading' });
  const seq = useRef(0);
  const load = useCallback(async () => {
    const id = ++seq.current;
    setRead({ status: 'loading' });
    let next;
    try { next = { status: 'ok', value: await fn() }; } catch (error) { next = { status: 'failed', error }; }
    if (seq.current === id) setRead(next);
  }, [fn]);
  const put = useCallback((next) => { seq.current += 1; setRead(next); }, []);
  useEffect(() => { load(); return () => { seq.current += 1; }; }, [load]);
  return [read, load, put];
}

/** Runs `check` when the window comes back into view and every `ms`. Nothing runs while the page is hidden. */
export function useCheck(check, ms, on) {
  const latest = useRef(check);
  latest.current = check;
  useEffect(() => {
    if (!on || typeof window === 'undefined') return undefined;
    const run = () => { if (document.visibilityState !== 'hidden') latest.current(); };
    const timer = setInterval(run, ms);
    window.addEventListener('focus', run);
    return () => { clearInterval(timer); window.removeEventListener('focus', run); };
  }, [ms, on]);
}

/** Whether the component is still on screen, for an answer that comes back later. */
export function useAlive() {
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  return alive;
}

export const requestId = () => crypto.randomUUID().replace(/-/g, '');
