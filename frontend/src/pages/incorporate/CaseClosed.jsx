import React from 'react';
import { Pill } from './RequestSheet.jsx';

/**
 * D6709 (#6709, INC22) — the card that replaces the top line for a case that
 * is closed, held or reopened, each with its own word and glyph. A held case
 * shows only "We are checking your details" (#6682 Q18 A), never why. A
 * rejection quotes the reason only when the read records one. "We cannot take
 * this case" shows no reason. The actions here are links back into the flow
 * the page owner supplies; a state without one draws none.
 */
export default function CaseClosed({ state, onAction = null, actionLabel = null }) {
  return (
    <section aria-label="Case state" className="flex flex-col gap-2 rounded-axal-lg border border-axal-hairline bg-white px-[18px] py-4 dark:border-gray-700 dark:bg-gray-900" data-testid="case-state" data-state={state.key}>
      <Pill tone={state.tone} glyph={state.glyph}>{state.pill}</Pill>
      <h2 className="m-0 text-[18px] font-extrabold text-axal-ink dark:text-gray-100" data-testid="case-state-head">{state.head}</h2>
      {state.key === 'rejected' ? (
        <p className="m-0 text-[13px] text-axal-ink dark:text-gray-100" data-testid="case-state-reason">
          {state.reason ? `Reason as recorded: “${state.reason}”.` : <>Reason: <Pill tone="nr" glyph="○">Not recorded</Pill></>}
        </p>
      ) : null}
      <p className="m-0 text-[13px] text-axal-muted dark:text-gray-400" data-testid="case-state-text">{state.text}</p>
      {onAction && actionLabel ? (
        <button type="button" className="w-fit text-[13px] font-semibold text-axal-violet-deep hover:underline dark:text-violet-300" onClick={onAction} data-testid="case-state-action">{actionLabel}</button>
      ) : null}
    </section>
  );
}
