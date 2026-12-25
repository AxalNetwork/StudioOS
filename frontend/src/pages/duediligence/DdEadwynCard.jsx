/**
 * D6885 (#6885): the card every one of Eadwyn's diligence proposals is drawn in: its name, its state in a word, why
 * there is nothing, and the run. Apart from `DdEadwyn.jsx` and `DdUi.jsx`, which reach the `ui` barrel and its rail:
 * the subject's own page draws this card and no rail.
 */
import React from 'react';
import { Link } from 'react-router-dom';
import { madeAt } from './ddEadwynModel.js';

const CARD = 'flex flex-col gap-2.5 rounded-xl border border-violet-200 bg-violet-50/50 p-4 text-gray-900 dark:border-violet-900 dark:bg-violet-950/20 dark:text-gray-100';
export const EYE = 'text-[10.5px] font-extrabold uppercase tracking-[.08em] text-violet-800 dark:text-violet-200';
export const LINK = 'font-semibold text-violet-700 underline dark:text-violet-300';
const CHIP = 'rounded border px-1.5 py-0.5 text-[10.5px] font-bold';
const muted = 'text-axal-muted dark:text-gray-400';
const btnCls = 'inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-axal-hairline bg-white px-3 text-[13px] font-semibold text-gray-800 hover:bg-gray-50 md:min-h-9 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800';

/** The card every proposal is drawn in: its name, its state in a word, what was said, and the run. */
export function EadwynCard({ title, ead, testId, run, again = 'Refresh', empty, reads, children, foot, canRun = true }) {
  const { state, at, busy, note } = ead;
  return (
    <section className={CARD} aria-label={`Eadwyn: ${title}`} data-testid={testId} data-state={state}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className={`m-0 ${EYE}`}><span aria-hidden="true">✦ </span>Eadwyn · {title}</h3>
        {state === 'open' ? <span className={`${CHIP} border-violet-300 text-violet-800 dark:border-violet-700 dark:text-violet-200`} data-testid={`${testId}-chip`}>Proposal · not saved</span> : null}
        {state === 'kept' ? <span className={`${CHIP} border-gray-300 text-gray-700 dark:border-gray-600 dark:text-gray-200`} data-testid={`${testId}-chip`}>Kept · only you see it</span> : null}
      </div>
      {state === 'loading' ? <p role="status" className={`m-0 text-[13px] ${muted}`}>Reading…</p> : null}
      {state === 'unreadable' ? (
        <p role="alert" className="m-0 text-[13px]" data-testid={`${testId}-unreadable`}>Unavailable: your earlier proposals could not be read. That is not a claim that there are none.{' '}
          <button type="button" className={`${LINK} min-h-11 md:min-h-0`} onClick={ead.reload}>Try again</button></p>
      ) : null}
      {state === 'empty' ? <Nothing testId={testId} /> : null}
      {state === 'none' ? <p className={`m-0 text-[13px] ${muted}`}>{empty}</p> : null}
      {children}
      {note ? (
        <p role="alert" className="m-0 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[12.5px] text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200" data-testid={`${testId}-note`}>
          {note.text}{note.link ? <> <Link to={note.link.href} className="font-semibold underline">{note.link.label}</Link></> : null}
        </p>
      ) : null}
      {canRun && state !== 'loading' && state !== 'empty' ? (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={btnCls} aria-busy={busy === 'run' || undefined} onClick={() => ead.run()} data-testid={`${testId}-run`}>{busy === 'run' ? 'Eadwyn is reading…' : state === 'open' || state === 'kept' ? again : run}</button>
          {at && madeAt(at) ? <span className={`text-[12px] ${muted}`}>{state === 'kept' ? 'Kept' : 'Made'} <span className="font-mono">{madeAt(at)}</span></span> : null}
        </div>
      ) : null}
      <p className={`m-0 text-[12px] ${muted}`}>{reads}{foot ? ` ${foot}` : ''}</p>
    </section>
  );
}

/** An untouched case: nothing to summarise, and a risk that is Not recorded, never Green (DDL25). */
function Nothing({ testId }) {
  return (
    <div role="status" className="text-[13px]" data-testid={`${testId}-nothing`}>
      <b className="block">Nothing to summarise yet</b>
      <span className={muted}>No item, flag, request or verdict is recorded. Risk: Not recorded.</span>
    </div>
  );
}
