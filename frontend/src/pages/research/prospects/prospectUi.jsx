/**
 * D7857 (#7857) — what the three prospect screens draw the same way: the class strings, the Partnership
 * state and status chips, "Only you see this", the due words, the save alert, the objective fields and one
 * read with its own retry. The words come from `prospectsRead.js`.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StateChip } from '../../../ui/Honesty';
import { LENGTHS, dueWords, standing } from './prospectsRead.js';

export const CARD = 'flex min-w-0 flex-col gap-3 rounded-xl border border-axal-hairline bg-white p-4 dark:border-gray-700 dark:bg-gray-900';
export const BTN = 'inline-flex min-h-[44px] items-center justify-center rounded-lg border border-axal-hairline bg-white px-3 text-[12.5px] font-bold text-axal-ink hover:bg-axal-ground disabled:opacity-50 lg:min-h-[34px] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';
export const PRIMARY = 'inline-flex min-h-[48px] items-center justify-center rounded-lg bg-violet-700 px-4 text-[13px] font-bold text-white hover:bg-violet-800 disabled:opacity-50 lg:min-h-[36px] dark:bg-violet-600 dark:hover:bg-violet-700';
export const INPUT = 'w-full rounded-lg border border-axal-hairline bg-white px-2.5 py-2 text-[13px] text-axal-ink max-lg:min-h-[44px] disabled:opacity-70 dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100';
export const H2 = 'm-0 text-[15px] font-extrabold text-axal-ink dark:text-white';
export const MUTED = 'text-[12.5px] leading-normal text-axal-muted dark:text-gray-400';
export const SMALL = 'text-[11.5px] leading-normal text-axal-muted dark:text-gray-400';
export const LABEL = 'text-[12px] font-bold text-axal-ink dark:text-white';
export const LINK = 'font-bold text-violet-700 underline hover:text-violet-900 dark:text-violet-300 dark:hover:text-violet-200';
export const EYEBROW = 'text-[10.5px] font-extrabold uppercase tracking-[.08em] text-axal-muted dark:text-gray-400';

const PILL = 'inline-flex max-w-full items-center gap-1.5 whitespace-nowrap border px-2 py-0.5 text-[11.5px] font-bold';
const STATE = {
  proposed: ['◌', 'rounded-lg border-dashed border-gray-400 bg-white text-axal-ink dark:border-gray-500 dark:bg-gray-900 dark:text-gray-100'],
  publicly_reported: ['◉', 'rounded-lg border-violet-600 bg-violet-50 text-violet-800 dark:border-violet-400 dark:bg-violet-950/50 dark:text-violet-200'],
  privately_confirmed: ['◆', 'rounded-lg border-zinc-900 bg-zinc-900 text-white dark:border-gray-100 dark:bg-gray-100 dark:text-gray-900'],
};
/** The partnership state in its glyph and word. A state these screens do not know is Unavailable, never guessed. */
export function StateBadge({ value, label }) {
  const s = STATE[value];
  if (!s) return <StateChip kind="unavailable" />;
  return <span className={`${PILL} ${s[1]}`} data-partnership-state={value}><i aria-hidden="true" className="not-italic">{s[0]}</i>{label}</span>;
}
export function StatusBadge({ prospect }) {
  const open = prospect.status !== 'closed';
  return (
    <span data-status={prospect.status} className={`${PILL} rounded-full ${open
      ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
      : 'border-gray-300 bg-gray-50 text-gray-700 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-300'}`}>
      <i aria-hidden="true" className="not-italic">{open ? '▸' : '✓'}</i>{prospect.status_label}
    </span>
  );
}
export const OnlyYou = () => (
  <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-[11px] font-bold text-violet-800 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-200">
    <i aria-hidden="true" className="not-italic">⊙</i>Only you see this
  </span>
);
const TONE = {
  hold: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/50 dark:bg-amber-500/10 dark:text-amber-300',
  gone: 'border-gray-300 bg-gray-50 text-gray-700 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-300',
};
export function Standing({ company }) {
  const s = standing(company);
  if (!s) return null;
  return (
    <span className="flex flex-wrap items-center gap-1.5" data-testid="prospect-company-standing" data-company-state={company?.state || 'unreadable'}>
      {s.tone === 'un' ? <StateChip kind="unavailable" /> : <span className={`${PILL} rounded-full ${TONE[s.tone]}`}>{s.label}</span>}
      <span className={SMALL}>{s.why}</span>
    </span>
  );
}
export function Due({ prospect }) {
  const w = dueWords(prospect);
  return (
    <span className="inline-flex flex-col gap-0.5 text-[12.5px]" data-testid="prospect-due" data-due={w.kind}>
      <span className={`inline-flex items-center gap-1.5 font-bold ${w.kind === 'overdue' ? 'text-red-700 dark:text-red-400' : ['due', 'today'].includes(w.kind) ? 'text-axal-ink dark:text-gray-100' : 'text-axal-muted dark:text-gray-400'}`}>
        <i aria-hidden="true" className="not-italic">{w.glyph}</i>{w.label}
      </span>
      {w.sub ? <span className={SMALL}>{w.sub}</span> : null}
    </span>
  );
}

/** A save that was refused or did not finish. It takes focus, so a keyboard reader meets it and then Try again. */
export function SaveAlert({ failure, children, testId = 'prospect-save-failure' }) {
  const ref = useRef(null);
  useEffect(() => { if (failure) ref.current?.focus?.(); }, [failure]);
  if (!failure) return null;
  const failed = failure.kind === 'failed';
  return (
    <div ref={ref} role="alert" tabIndex={-1} data-testid={testId} data-kind={failure.kind}
      className="flex flex-col items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-[12.5px] leading-normal text-axal-ink outline-none focus-visible:ring-2 focus-visible:ring-violet-500 dark:border-red-900 dark:bg-red-950/30 dark:text-gray-100">
      <StateChip kind={failed ? 'unavailable' : 'refused'} label={failed ? 'Not saved' : 'Refused'} />
      <span>{failure.message}</span>
      {children}
    </div>
  );
}

const OPTION = 'flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-axal-hairline bg-white px-3 text-[13px] text-axal-ink has-[:checked]:border-violet-600 has-[:checked]:bg-violet-50 has-[:checked]:font-bold has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-violet-600 lg:min-h-[36px] dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100 dark:has-[:checked]:border-violet-400 dark:has-[:checked]:bg-violet-500/15';
export function Option({ name, value, checked, onChange, children, testId }) {
  return (
    <label className={OPTION}>
      <input type="radio" className="h-4 w-4 flex-none accent-violet-700" name={name} value={value} checked={checked} onChange={onChange} data-testid={testId} />
      <span className="min-w-0">{children}</span>
    </label>
  );
}

export function Field({ id, label, note = null, hint = null, children }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="flex flex-wrap items-center gap-1.5">
        <label className={LABEL} htmlFor={id}>{label}</label>
        {note}
      </span>
      {children}
      {hint ? <span className={SMALL}>{hint}</span> : null}
    </div>
  );
}

/** The Worker's eight objectives, and the description Other needs. `set(key)` is a change handler. */
export function ObjectiveFields({ id, objectives, draft, set, problem }) {
  return (
    <>
      <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0" aria-describedby={problem?.field === 'objective' ? `${id}-problem` : undefined}>
        <legend className={`${LABEL} mb-1 p-0`}>Objective</legend>
        <div className="grid grid-cols-1 gap-2 min-[400px]:grid-cols-2">
          {objectives.map((o) => (
            <Option key={o.key} name={`${id}-objective`} value={o.key} checked={draft.objective === o.key} onChange={set('objective')} testId={`prospect-objective-${o.key}`}>{o.label}</Option>
          ))}
        </div>
        <span className={SMALL}>Other needs a description.</span>
        {problem?.field === 'objective' ? <span id={`${id}-problem`} role="alert" className="text-[12.5px] font-bold text-red-700 dark:text-red-400" data-testid="prospect-problem">{problem.message}</span> : null}
      </fieldset>
      {draft.objective === 'other' ? (
        <Field id={`${id}-other`} label="Describe the objective" note={<span className={SMALL}>required</span>}>
          <input id={`${id}-other`} className={INPUT} maxLength={LENGTHS.objective_other} value={draft.objective_other} onChange={set('objective_other')} aria-required="true"
            aria-invalid={problem?.field === 'objective_other' || undefined} aria-describedby={`${id}-other-say`} data-testid="prospect-objective-other-text" />
          <span id={`${id}-other-say`} role={problem?.field === 'objective_other' ? 'alert' : undefined} data-testid={problem?.field === 'objective_other' ? 'prospect-problem' : undefined}
            className={problem?.field === 'objective_other' ? 'text-[12.5px] font-bold text-red-700 dark:text-red-400' : SMALL}>Say what the partnership would be for.</span>
        </Field>
      ) : null}
    </>
  );
}

/** One read: loading, ok, refused, not_found or failed, with its own retry. An answer for an earlier key is dropped. */
export function useRead(fetcher, key, enabled = true) {
  const ref = useRef(fetcher);
  ref.current = fetcher;
  const [read, setRead] = useState({ status: 'loading', value: null });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    setRead({ status: 'loading', value: null });
    ref.current().then(
      (value) => { if (live) setRead({ status: 'ok', value, at: new Date() }); },
      (e) => { if (live) setRead({ status: { 403: 'refused', 404: 'not_found' }[e?.status] || 'failed', value: null, message: e?.message }); },
    );
    return () => { live = false; };
  }, [key, enabled, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return [read, retry];
}

export const DISCARD = 'Close without saving? What you typed will be lost.';
/** Closing a sheet that holds unsaved text asks first. */
export const mayDiscard = (dirty) => !dirty || typeof window === 'undefined' || typeof window.confirm !== 'function' || window.confirm(DISCARD);
