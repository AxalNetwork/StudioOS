import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/** Serialize operations and retire their replies when the actor, scope or draft unmounts. */
export default function useDraftFlight() {
  const scope = useRef(null);
  const flight = useRef(null);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    scope.current = Symbol();
    return () => { scope.current = null; };
  }, []);

  const run = useCallback(async (operation) => {
    if (!scope.current || flight.current) return;
    const token = scope.current;
    const current = () => scope.current === token;
    flight.current = token;
    setBusy(true);
    try {
      await operation(current);
    } finally {
      if (flight.current === token) flight.current = null;
      if (current()) setBusy(false);
    }
  }, []);
  return { busy, run };
}
