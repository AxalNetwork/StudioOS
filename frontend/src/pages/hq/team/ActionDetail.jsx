/**
 * D8678 (#8678) — the detail surface every HQ Team action opens: what it needs, then what it does,
 * then its fields, at the row that opened it (canvas HTM03, HTM04, HTM05, HTM07B, HTM01C).
 *
 *   · Desktop: a region drawn under the initiating row, headed by an h3.
 *   · Phone (below 640px): the same content as a full-screen sheet (HTM10C, HTM10E, HTM10F,
 *     HTM10H), a modal dialog with a 44px close, a scrolling body and a sticky footer.
 *   · When it opens, focus goes to its heading, so the prerequisites are read first (HTM20).
 *     × , Cancel and Escape close it; Escape is ignored while a request is in flight. Closing
 *     without acting gives focus back to the button in the initiating row (`actionFocus.js`;
 *     on a phone the sheet's own modal focus does the same).
 *
 * `ReviewDialog` is the step between the fields and the step-up for Move and Unbind (HTM03B,
 * HTM05B): a summary of what will happen, opened on Back, the safe choice. Unbind's is an
 * alert dialog.
 */
import React, { useEffect, useId, useRef } from 'react';
import { CheckCircle2, Clock, Circle, AlertTriangle, X } from 'lucide-react';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth.js';
import { useLightboxFocus } from '../../../ui/Lightbox.jsx';
import { PRE_WORDS } from './actionCopy';

const PRE_LOOK = {
  met: [CheckCircle2, 'text-emerald-700 dark:text-emerald-300'],
  ask: [Clock, 'text-axal-violet-deep dark:text-violet-300'],
  todo: [Circle, 'text-axal-muted'],
  no: [AlertTriangle, 'text-rose-700 dark:text-rose-300'],
};

/** "Before you confirm": each prerequisite with a word and a glyph. */
export function Prereqs({ rows, id }) {
  return (
    <section aria-labelledby={id} className="min-w-0" data-testid="hq-team-prereqs">
      <h4 id={id} className="text-[11px] font-semibold uppercase tracking-[.06em] text-axal-muted">Before you confirm</h4>
      <ul className="mt-1 grid gap-0.5">
        {rows.map(([kind, text]) => {
          const [Icon, tone] = PRE_LOOK[kind] || PRE_LOOK.todo;
          return (
            <li key={text} className="grid grid-cols-[124px_minmax(0,1fr)] items-start gap-2 py-0.5 text-[12.5px] leading-snug" data-state={kind}>
              <span className={`inline-flex items-center gap-1 font-semibold ${tone}`}>
                <Icon size={13} aria-hidden="true" />{PRE_WORDS[kind] || kind}
              </span>
              <span className="text-gray-700 dark:text-gray-200">{text}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** "What it does": the consequences, numbered, the decisive part of each in bold. */
export function Consequences({ title, rows, tone, id }) {
  const neg = tone === 'neg';
  return (
    <section aria-labelledby={id} className="min-w-0" data-testid="hq-team-consequences">
      <h4 id={id} className={`text-[11px] font-semibold uppercase tracking-[.06em] ${neg ? 'text-rose-700 dark:text-rose-300' : 'text-axal-muted'}`}>{title}</h4>
      <ol className="mt-1">
        {rows.map((r, i) => (
          <li key={i} className="grid grid-cols-[22px_minmax(0,1fr)] gap-2 border-t border-axal-hairline py-1.5 text-[12.5px] leading-snug first:border-t-0">
            <span className={`font-mono text-[11.5px] font-semibold ${neg ? 'text-rose-700 dark:text-rose-300' : 'text-axal-violet-deep dark:text-violet-300'}`}>{i + 1}</span>
            <span className="text-gray-700 dark:text-gray-200">
              {r.strong ? <b className="text-axal-ink dark:text-white">{r.strong}</b> : null}{r.strong && r.rest ? ' ' : ''}{r.rest}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** The chip beside a detail's title: "Changes nothing on the account" or "Removes access". */
function Chip({ text, tone }) {
  return tone === 'neg' ? (
    <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-bold text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300">
      <AlertTriangle size={12} aria-hidden="true" />{text}
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
      <CheckCircle2 size={12} aria-hidden="true" />{text}
    </span>
  );
}

export default function ActionDetail({
  title, sub, back, chip, tone, prereqs, consTitle = 'What it does', cons, busy = false, onClose, children, testId,
}) {
  const phone = usePhoneWidth();
  const id = useId();
  const box = useRef(null);
  const heading = useRef(null);
  const close = () => { if (!busy) onClose?.(); };
  // Escape anywhere in the detail closes it (focus starts on the heading, outside the form). Never
  // while a request is in flight: its answer still has to be shown.
  const onEscape = (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  // The sheet is modal on a phone: focus in, Tab kept inside, focus back to the opener on close.
  const onTab = useLightboxFocus(box, { off: !phone, onClose: close, initialFocus: heading });
  // Desktop: the heading takes focus once, so the prerequisites are read before the fields.
  useEffect(() => { if (!phone) heading.current?.focus?.(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const neg = tone === 'neg';

  const head = (
    <div className="flex items-start gap-2.5">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id={`${id}-h`} ref={heading} tabIndex={-1} className="text-[15px] font-extrabold text-axal-ink outline-none focus-visible:ring-2 focus-visible:ring-axal-violet dark:text-white">{title}</h3>
          {chip ? <Chip text={chip.text} tone={chip.tone} /> : null}
        </div>
        {sub ? <p className="mt-0.5 text-[12.5px] text-axal-muted">{sub}</p> : null}
      </div>
      <button
        type="button"
        onClick={close}
        disabled={busy}
        aria-label={`Close, back to ${back}`}
        data-testid="hq-team-detail-close"
        className={`grid shrink-0 place-items-center rounded-lg border border-axal-hairline bg-white text-gray-700 hover:bg-axal-ground disabled:opacity-50 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800 ${phone ? 'h-11 w-11' : 'h-8 w-8'}`}
      >
        <X size={15} aria-hidden="true" />
      </button>
    </div>
  );
  const facts = (
    <div className={phone ? 'grid gap-4' : 'grid grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] gap-5'}>
      <Prereqs rows={prereqs} id={`${id}-pre`} />
      <Consequences title={consTitle} rows={cons} tone={tone} id={`${id}-con`} />
    </div>
  );

  if (phone) {
    return (
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-h`}
        onKeyDown={(e) => { onTab(e); onEscape(e); }}
        className="fixed inset-0 z-[80] flex flex-col overflow-hidden bg-white dark:bg-gray-950"
        data-testid={testId}
        data-surface="sheet"
      >
        <div className="border-b border-axal-hairline px-4 py-3">{head}</div>
        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
          {facts}
          {children}
        </div>
      </div>
    );
  }
  return (
    <div
      ref={box}
      role="region"
      aria-labelledby={`${id}-h`}
      onKeyDown={onEscape}
      className={`mt-2 grid gap-3 rounded-xl border p-3.5 ${neg ? 'border-rose-200 dark:border-rose-900' : 'border-axal-lavender-edge dark:border-violet-900'} bg-white dark:bg-gray-950`}
      data-testid={testId}
      data-surface="inline"
    >
      {head}
      {facts}
      {children}
    </div>
  );
}

/**
 * The Review step (HTM03B, HTM05B): what will happen, in a modal dialog that opens on Back.
 * Back returns to the detail with the form as it was; the confirm button sends, and the step-up
 * (`StepUpModal`, raised by `request()`) follows as shipped.
 */
export function ReviewDialog({ alert = false, title, rows, notes, confirmLabel, onBack, onConfirm, testId }) {
  const box = useRef(null);
  const backRef = useRef(null);
  const id = useId();
  const phone = usePhoneWidth();
  const onTab = useLightboxFocus(box, { onClose: onBack, initialFocus: backRef });
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/45 p-4" data-testid={`${testId}-scrim`}>
      <div
        ref={box}
        role={alert ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-labelledby={`${id}-h`}
        onKeyDown={(e) => {
          onTab(e);
          // Escape is Back here, and must not reach the detail behind it, which would close it.
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onBack?.(); }
        }}
        className="grid w-full max-w-[540px] gap-3 rounded-2xl border border-axal-hairline bg-white p-5 shadow-xl dark:border-gray-700 dark:bg-gray-900"
        data-testid={testId}
      >
        <div>
          <p className={`text-[10.5px] font-extrabold uppercase tracking-[.09em] ${alert ? 'text-rose-700 dark:text-rose-300' : 'text-axal-faint'}`}>Step 2 of 3 · Review</p>
          <h2 id={`${id}-h`} className="mt-1 text-[17px] font-extrabold text-axal-ink dark:text-white">{title}</h2>
        </div>
        <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-1 text-[12.5px]">
          {rows.map(([k, v]) => (
            <React.Fragment key={k}>
              <dt className="text-axal-muted">{k}</dt>
              <dd className="min-w-0 break-words text-axal-ink dark:text-gray-100">{v}</dd>
            </React.Fragment>
          ))}
        </dl>
        <ul className="list-disc space-y-0.5 pl-5 text-[12.5px] text-gray-700 dark:text-gray-200">
          {notes.map((n) => <li key={n}>{n}</li>)}
        </ul>
        <p className="text-[12px] text-axal-muted">Next you will be asked for your authenticator code.</p>
        <div className="flex gap-2">
          <button
            ref={backRef}
            type="button"
            onClick={onBack}
            data-testid={`${testId}-back`}
            className={`rounded-lg border border-axal-hairline bg-white px-3.5 text-[12.5px] font-bold text-axal-ink hover:bg-axal-ground dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800 ${phone ? 'min-h-[44px] flex-1' : 'py-1.5'}`}
          >
            Back
          </button>
          <button
            type="button"
            onClick={onConfirm}
            data-testid={`${testId}-confirm`}
            className={`rounded-lg px-3.5 text-[12.5px] font-bold text-white ${alert ? 'bg-rose-700 hover:bg-rose-800' : 'bg-axal-violet hover:bg-violet-700'} ${phone ? 'min-h-[44px] flex-1' : 'py-1.5'}`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
