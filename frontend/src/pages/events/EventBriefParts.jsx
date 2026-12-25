// D10645 part 3 (#10645): the pieces the event decision screens share. A state is a round chip and a note's kind a square
// tag, each with its own word and glyph, so colour is never the only signal (EVD-23).
import React, { useEffect, useId, useRef, useState } from 'react';
import { Lightbox, Unreadable, actionDanger, actionGhost, actionPrimary } from '../../ui';
import { kindOf } from './eventBriefModel';

export const INK = 'text-axal-ink dark:text-gray-100';
export const MUTED = 'text-axal-muted dark:text-gray-400';
export const EYEBROW = 'text-[10.5px] font-extrabold uppercase tracking-[.07em] text-axal-muted dark:text-gray-400';
export const LINK = 'font-semibold text-axal-violet hover:text-axal-violet-deep dark:text-violet-300 dark:hover:text-violet-200';
export const FIELD = 'w-full rounded-[8px] border border-axal-hairline bg-white px-3 py-2 text-[13px] text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100';
export const HELD = `${actionGhost} cursor-not-allowed border-dashed`;
const TONES = {
  good: 'border-emerald-700 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300',
  warn: 'border-amber-700 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-300',
  bad: 'border-dashed border-red-700 bg-red-50 text-red-800 dark:border-red-700 dark:bg-red-950/30 dark:text-red-300',
  sky: 'border-sky-700 bg-sky-50 text-sky-800 dark:border-sky-700 dark:bg-sky-950/30 dark:text-sky-300',
  violet: 'border-violet-200 bg-violet-50 text-violet-800 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-200',
  ink: 'border-axal-ink bg-white text-axal-ink dark:border-gray-400 dark:bg-gray-900 dark:text-gray-100',
  muted: 'border-axal-hairline bg-axal-ground text-axal-ink dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200',
  none: 'border-dashed border-gray-400 bg-transparent italic text-axal-muted dark:border-gray-600 dark:text-gray-400',
};
export function StateChip({ glyph, label, tone = 'muted', testId, square = false }) {
  return <span className={`inline-flex w-fit items-center gap-1.5 border px-2 py-0.5 text-[11.5px] font-bold ${square ? 'rounded-[5px]' : 'rounded-full'} ${TONES[tone] ?? TONES.muted}`} data-testid={testId}><span aria-hidden="true" className="not-italic">{glyph}</span>{label}</span>;
}
export const NotRecorded = () => <StateChip glyph="○" label="Not recorded" tone="none" />;
export const OnlyYou = ({ label = 'Only you' }) => <StateChip glyph="⚿" label={label} tone="violet" />;
export function KindTag({ kind }) { const k = kindOf(kind); return <StateChip square glyph={k.glyph} label={k.label} tone={k.tone} />; }

/** A failed read of the member's ventures, said where sharing would be, so it never looks like having none. */
export function VenturesUnread({ read }) {
  return read?.status === 'error' ? <div data-testid="event-ventures-unread"><Unreadable what="Your ventures" claim="Until they can, you cannot share another note with your team, and only you can own a new follow-up." onRetry={read.reload} /></div> : null;
}

/** A labelled control. `children` gets the id the label points at. */
export function Labelled({ label, hint = null, children }) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className={`text-[12.5px] font-bold ${INK}`}>{label}</label>
      {hint ? <span className={`text-[12px] ${MUTED}`}>{hint}</span> : null}
      {children(id)}
    </div>
  );
}

/** One read of its own: loading, ready or error, and `reload`. A re-read keeps what is shown until it answers. */
export function useOwn(read, key) {
  const [state, setState] = useState({ status: 'loading', data: null, error: null });
  const [n, setN] = useState(0);
  const last = useRef(key);
  useEffect(() => {
    let live = true;
    const fresh = last.current !== key; last.current = key;
    setState((s) => (s.data && !fresh ? s : { status: 'loading', data: null, error: null }));
    Promise.resolve().then(read).then((data) => { if (live) setState({ status: 'ready', data, error: null }); }, (error) => { if (live) setState({ status: 'error', data: null, error }); });
    return () => { live = false; };
  }, [key, n]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, reload: () => setN((x) => x + 1) };
}

/** A dialog that saves one thing. A refusal stays in it, in the Worker's words, and nothing is lost. */
export function SaveDialog({ title, sub, action, busyWord = 'Saving…', danger = false, hold = null, onSave, onClose, children, testId }) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState('');
  const holdId = useId();
  const go = async () => {
    if (hold || busy) return;
    setBusy(true); setRefusal('');
    try { await onSave(); } catch (e) { setRefusal(e?.message || 'This could not be saved. Nothing changed.'); setBusy(false); }
  };
  const close = () => { if (!busy) onClose(); };
  return (
    <Lightbox label={title} title={title} sub={sub} onClose={close} width={520} phone="sheet" testId={testId} footer={(
      <div className="flex flex-col gap-2">
        {refusal ? <p role="alert" className="m-0 text-[12.5px] text-red-700 dark:text-red-300" data-testid={`${testId}-refusal`}>{refusal}</p> : null}
        {hold ? <p id={holdId} className={`m-0 text-[12.5px] ${MUTED}`} data-testid={`${testId}-hold`}>{hold}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={actionGhost} onClick={close} disabled={busy}>Back</button>
          <button type="button" className={hold ? HELD : danger ? actionDanger : actionPrimary} onClick={go} disabled={busy} aria-disabled={hold ? 'true' : undefined} aria-describedby={hold ? holdId : undefined} data-testid={`${testId}-save`}>{busy ? busyWord : action}</button>
        </div>
      </div>
    )}>
      <div className="flex flex-col gap-3.5 px-5 py-4">{children}</div>
    </Lightbox>
  );
}
