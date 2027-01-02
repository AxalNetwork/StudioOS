/** D6712 (#6712): the pieces every Formation screen draws: its buttons, chips, cards, reads and states. */
import React, { useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card, Unrecorded } from '../../../ui';
import { readState } from './formationWorkModel';

const FOCUS = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-600 focus-visible:ring-offset-2 dark:focus-visible:ring-violet-400 dark:focus-visible:ring-offset-gray-950';
export const BTN = `inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-axal-hairline bg-white px-3 text-[13px] font-semibold text-axal-ink hover:bg-axal-ground disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800 ${FOCUS}`;
export const PRIMARY = `inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-violet-700 px-4 text-[13px] font-bold text-white hover:bg-violet-800 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-violet-600 dark:hover:bg-violet-700 ${FOCUS}`;
export const MUTED = 'text-[12.5px] leading-relaxed text-axal-muted dark:text-gray-400';
export const INPUT = `w-full min-h-[44px] rounded-lg border border-axal-hairline bg-white px-3 py-2 text-[14px] text-axal-ink dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100 ${FOCUS}`;
export const LINK = `text-[13px] font-semibold text-violet-700 underline-offset-2 hover:underline dark:text-violet-300 ${FOCUS}`;

const TONE = {
  ok: 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200',
  warn: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200',
  bad: 'border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200',
  muted: 'border-gray-300 bg-gray-50 text-gray-700 dark:border-gray-700 dark:bg-gray-800/60 dark:text-gray-300',
};
/** A word with its glyph: never colour alone. */
export function Chip({ tone = 'muted', glyph, children }) {
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11.5px] font-bold ${TONE[tone]}`}>{glyph && <span aria-hidden="true">{glyph}</span>}{children}</span>;
}
export const orNot = (v, reason) => (v == null || v === '' ? <Unrecorded reason={reason} /> : v);

export function Notice({ tone = 'muted', title, children, action, role = 'status', testid }) {
  return (
    <div role={role} data-testid={testid} className={`flex flex-wrap items-start gap-3 rounded-lg border px-3 py-2.5 text-[13px] ${TONE[tone]}`}>
      <div className="min-w-0 flex-1"><b className="block">{title}</b>{children && <div className="mt-0.5">{children}</div>}</div>
      {action}
    </div>
  );
}

export function Section({ title, count, aside, foot, children, testid }) {
  const id = useId();
  return (
    <Card as="section" padding="none" className="flex min-w-0 flex-col gap-3 px-4 py-4" aria-labelledby={id} data-testid={testid}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={id} className="text-[15px] font-extrabold text-axal-ink dark:text-gray-100">{title}{count != null && <span className="ml-1.5 font-mono text-[13px] font-semibold text-axal-muted dark:text-gray-400">{count}</span>}</h2>
        {aside}
      </div>
      {children}
      {foot && <p className={MUTED}>{foot}</p>}
    </Card>
  );
}

/** Facts as label and value rows: one column on a phone, so nothing scrolls sideways. */
export function Facts({ rows }) {
  return (
    <dl className="grid gap-x-4 gap-y-1.5 text-[13px] sm:grid-cols-[10rem_minmax(0,1fr)]">
      {rows.filter(Boolean).map(([k, v]) => (
        <React.Fragment key={k}><dt className="text-axal-muted dark:text-gray-400">{k}</dt><dd className="min-w-0 break-words text-axal-ink dark:text-gray-100">{v}</dd></React.Fragment>
      ))}
    </dl>
  );
}

export function Field({ label, hint, required, children }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-[13px] font-semibold text-axal-ink dark:text-gray-100">{label}{required && <span className="font-normal text-axal-muted dark:text-gray-400"> (required)</span>}</label>
      {React.cloneElement(children, { id, className: INPUT, ...(hint ? { 'aria-describedby': `${id}-h` } : {}) })}
      {hint && <p id={`${id}-h`} className={`mt-1 ${MUTED}`}>{hint}</p>}
    </div>
  );
}

/** One read on its own. What was read stays on screen while it is read again. */
export function useRead(fn, key) {
  const [s, set] = useState({ key, status: 'loading', data: null, err: null });
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    set((p) => (p.key === key && p.data ? { ...p, again: true } : { key, status: 'loading', data: null, err: null }));
    Promise.resolve().then(fn).then(
      (data) => { if (live) set({ key, status: 'ready', data, err: null }); },
      (err) => { if (live) set({ key, status: readState(err), data: null, err }); },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `fn` is rebuilt on every render; `key` is its identity.
  }, [key, n]);
  const mine = s.key === key ? s : { key, status: 'loading', data: null, err: null };
  return { ...mine, reload: useCallback(() => setN((x) => x + 1), []) };
}

export const Refused = () => <Notice title="Formation is for members of a formation partner" testid="fpw-refused">Ask Axal to add you.</Notice>;

/** Everything a read can be but ready. `what` names it, so a failed read never looks like an empty list. */
export function ReadGate({ read, what, children }) {
  if (read.status === 'ready') return children(read.data);
  if (read.status === 'loading') {
    return <div role="status" aria-label={`Reading ${what}`} className="flex flex-col gap-2">{[1, 2, 3].map((i) => <span key={i} className="h-14 animate-pulse rounded-lg bg-gray-100 dark:bg-gray-800" />)}</div>;
  }
  if (read.status === 'off') return <Notice title="Formation is not open to partners yet" testid="fpw-off">Axal opens this workspace to your firm. Nothing is waiting on you here.</Notice>;
  if (read.status === 'not_member' || read.status === 'refused') return <Refused />;
  if (read.status === 'not_ours') return <Notice title="This case is not open to your firm" testid="fpw-not-ours" action={<Link className={BTN} to="/partner/formation/cases">My cases</Link>}>It may not be assigned to your firm, or your firm may be suspended. Nothing about it is shown.</Notice>;
  return <Notice tone="bad" role="alert" testid="fpw-unreadable" title={`Unavailable · ${what} could not be read`} action={<button type="button" className={BTN} onClick={read.reload}>Try again</button>}>That is not the same as none.</Notice>;
}
