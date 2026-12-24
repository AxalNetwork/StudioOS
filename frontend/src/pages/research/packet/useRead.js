/** D10613 (#10613) — the packet screens' read hook, in its own file so Eadwyn's Tasks tab can use it without loading the packet page. */
import { useCallback, useEffect, useRef, useState } from 'react';

/** One read with its own sequence, so an answer for an earlier choice is never drawn. */
export function useRead(fn) {
  const [read, setRead] = useState({ status: 'loading' });
  const seq = useRef(0);
  const run = useCallback(async () => {
    const id = ++seq.current;
    setRead({ status: 'loading' });
    let next;
    try { next = { status: 'ok', value: await fn() }; } catch (error) { next = { status: 'failed', error }; }
    if (seq.current === id) setRead(next);
  }, [fn]);
  useEffect(() => { run(); return () => { seq.current += 1; }; }, [run]);
  return [read, run, setRead];
}
