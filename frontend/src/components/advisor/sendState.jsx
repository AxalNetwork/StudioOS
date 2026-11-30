/**
 * D9287 (#9287, #9397 review B) — what is drawn under the member's own line in Eadwyn's transcript, in a file a Node
 * test can import (it reaches neither `PersonalAdvisor.jsx` nor `router.js`).
 *
 * `SendState` says "Sending…" while the line is at the server; once it is unsent, the reason (the Worker's own
 * sentence when it sent one) and a Retry that names this line's own key, so each unsent line retries itself and
 * never the latest one. A line whose outcome the Worker cannot tell (`unsent_uncertain`, `answer_outcome_unknown`)
 * offers no Retry: the answer may already be saved, and Send makes the kept text a new message.
 */
import React from 'react';

export function SendState({ m, onRetry = null, busy = false }) {
  if (m?.sending) return <div className="mt-1 text-[11px] text-violet-100" data-testid="eadwyn-sending">Sending…</div>;
  if (!m?.unsent) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-violet-50" role="status" data-testid="eadwyn-unsent" data-key={m.client_key || ''}>
      <span>{m.unsent_reason || 'Not sent.'}</span>
      {onRetry && m.client_key && !m.unsent_uncertain && (
        <button
          type="button"
          onClick={() => onRetry(m.client_key)}
          disabled={busy}
          className="rounded-full bg-white/90 px-2 py-0.5 font-medium text-violet-700 hover:bg-white disabled:opacity-50"
          data-testid="eadwyn-retry"
          data-key={m.client_key}
        >
          Retry
        </button>
      )}
    </div>
  );
}

export default SendState;
