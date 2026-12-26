/**
 * D10654 part 3 (#10654): the pieces the comparison screens share: the card, the verdict chip and one labelled figure.
 */
import React, { useId } from 'react';
import { Pill } from '../kit';
import { verdictOf } from './qualifyModel';

export const EYEBROW = 'text-[11px] font-bold uppercase tracking-[.07em] text-gray-600 dark:text-gray-400';
export const MUTED = 'text-[13px] text-gray-600 dark:text-gray-400';
export const TH = `${EYEBROW} px-3 py-2 text-left align-bottom`;
export const TD = 'border-t border-axal-hairline px-3 py-2.5 align-middle dark:border-gray-800';

/** `headingRef` is for a card that takes the focus when the control that opened it is gone. */
export function QCard({ title, headingRef, aside, children, className = '', ...rest }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={`min-w-0 space-y-3 rounded-xl border border-axal-hairline bg-white p-4 text-axal-ink dark:border-gray-800 dark:bg-gray-900 dark:text-gray-100 ${className}`} {...rest}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={id} ref={headingRef} tabIndex={headingRef ? -1 : undefined} className="text-[15px] font-extrabold outline-none">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** The verdict: a mark, the words and, when there is one, the range. A recommendation withheld has a double border. */
export function VerdictChip({ result, currency, testId = 'qualify-verdict' }) {
  const v = verdictOf(result, currency);
  return (
    <Pill tone={v.tone} data-testid={testId} className={`!whitespace-normal text-[12px] ${v.word === 'No recommendation' ? 'border-2 border-gray-500' : ''}`}>
      <span aria-hidden="true">{v.mark}</span>{v.word}{v.detail ? ` · ${v.detail}` : ''}
    </Pill>
  );
}

export function Figure({ label, value, note, strong = false }) {
  return (
    <div className={`rounded-lg border px-3 py-2.5 ${strong ? 'border-gray-400 bg-gray-50 dark:border-gray-600 dark:bg-gray-800/60' : 'border-axal-hairline dark:border-gray-800'}`}>
      <span className={EYEBROW}>{label}</span>
      <b className="block text-[20px] tabular-nums">{value}</b>
      {note && <span className={MUTED}>{note}</span>}
    </div>
  );
}

/** Rows of a label and a figure, in place of a table on a phone. */
export function Lines({ rows }) {
  return (
    <dl>
      {rows.map(([label, value, note, strong]) => (
        <div key={label} className="flex items-baseline justify-between gap-3 border-t border-axal-hairline py-2 text-[13px] first:border-t-0 dark:border-gray-800">
          <dt className={strong ? 'font-extrabold' : ''}>{label}{note && <span className={`block ${MUTED}`}>{note}</span>}</dt>
          <dd className={`text-right tabular-nums ${strong ? 'font-extrabold' : 'font-semibold'}`}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Notice({ tone = 'neutral', children, ...rest }) {
  const look = { ok: 'border-emerald-300 bg-emerald-50 dark:border-emerald-500/40 dark:bg-emerald-500/10', warn: 'border-amber-400 bg-amber-50 dark:border-amber-500/40 dark:bg-amber-500/10',
    strong: 'border-2 border-gray-800 bg-white dark:border-gray-300 dark:bg-gray-900', neutral: 'border-axal-hairline bg-gray-50 dark:border-gray-700 dark:bg-gray-800/60' }[tone];
  return <div className={`rounded-xl border px-4 py-3 text-[13px] text-axal-ink dark:text-gray-100 ${look}`} {...rest}>{children}</div>;
}
