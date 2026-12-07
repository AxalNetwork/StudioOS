/**
 * D5044 (#5044) — what an HQ Team action's form says after Send: refused, in the server's words, or
 * unknown, which is never drawn as done or as refused (`governedAction.js`).
 *
 * D8678 (HTM06, HTM06B, HTM20): a refusal ends with what did not happen (`after`, "Nothing was
 * moved."), and either message takes focus when it appears, so a keyboard user lands on it; the
 * detail surface stays open around it.
 */
import React, { useEffect, useRef } from 'react';

export default function ActionNotice({ action, prefix, after = 'Nothing was changed.' }) {
  const ref = useRef(null);
  useEffect(() => {
    if (action.state === 'refused' || action.state === 'unknown') ref.current?.focus?.();
  }, [action.state]);
  if (action.state === 'refused') {
    return (
      <p ref={ref} tabIndex={-1} className="text-[12px] text-rose-700 outline-none dark:text-rose-300" role="alert" data-testid={`${prefix}-refused`} data-state="refused">
        {action.error}{after ? ` ${after}` : ''}
      </p>
    );
  }
  if (action.state === 'unknown') {
    return (
      <p ref={ref} tabIndex={-1} className="text-[12px] text-amber-800 outline-none dark:text-amber-300" role="status" data-testid={`${prefix}-unknown`} data-state="unknown">
        <b>Outcome unknown.</b> {action.error}
      </p>
    );
  }
  return null;
}
