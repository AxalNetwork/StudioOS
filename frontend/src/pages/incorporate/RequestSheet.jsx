import React, { useEffect, useRef, useState } from 'react';
import { BTN_PRIMARY, BTN_SECONDARY, BTN_TEXT, FIELD } from '../team/teamUi.jsx';
import { askerName, daysLeft, day, longDay } from './caseTrackerModel.js';

/**
 * D6709 (#6709, INC20A, INC20C, INC24E) — a request asked of the founder, as
 * a side sheet on a desktop and a bottom sheet on a phone. What, by whom,
 * why, when it is due, and the answer: a short text, or a document already
 * uploaded to the venture (the Worker takes no file here, D6695). No chat.
 * An identity check is never opened here: it shows its state only.
 */

const TONES = {
  pr: 'border-violet-200 bg-axal-lavender text-violet-700 dark:border-violet-800 dark:bg-violet-900/20 dark:text-violet-300',
  at: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-300',
  ok: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-300',
  ur: 'border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300',
  ro: 'border-gray-300 bg-gray-50 text-gray-600 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-300',
  nr: 'border-dashed border-gray-300 bg-transparent italic text-axal-muted dark:border-gray-600 dark:text-gray-400',
  ne: 'border-transparent bg-transparent text-axal-muted dark:text-gray-400',
};

/** A state pill: a word and a glyph, never colour alone (INC26). */
export function Pill({ tone = 'nr', glyph = '○', children, testId }) {
  return (
    <span className={`inline-flex w-fit shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-bold ${TONES[tone] || TONES.nr}`} data-testid={testId}>
      <span aria-hidden="true">{glyph}</span>{children}
    </span>
  );
}

/**
 * The sheet: focus moves to its title, Esc closes it and focus returns to
 * the trigger. A side sheet from the right on a desktop; a bottom sheet with
 * a grab handle on a phone, where Tab stays inside it.
 */
export function TrackerSheet({ phone = false, eyebrow, title, meta, onClose, footer, children, testId, width = 560 }) {
  const titleRef = useRef(null);
  const boxRef = useRef(null);
  useEffect(() => {
    const trigger = globalThis.document?.activeElement || null;
    titleRef.current?.focus?.();
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault?.(); onClose(); return; }
      if (phone && e.key === 'Tab' && boxRef.current) {
        const items = [...boxRef.current.querySelectorAll('button, textarea, select, input, a[href]')].filter((n) => !n.disabled);
        if (!items.length) return;
        const first = items[0]; const last = items[items.length - 1];
        if (e.shiftKey && globalThis.document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && globalThis.document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    globalThis.document?.addEventListener?.('keydown', onKey);
    return () => { globalThis.document?.removeEventListener?.('keydown', onKey); trigger?.focus?.(); };
  }, [onClose, phone]);
  const frame = phone
    ? 'fixed inset-x-0 bottom-0 max-h-[85vh] rounded-t-2xl'
    : 'fixed inset-y-0 right-0 w-full rounded-l-2xl';
  return (
    <div className="fixed inset-0 z-40" data-testid={testId}>
      <div aria-hidden="true" className={`absolute inset-0 ${phone ? 'bg-gray-950/65' : 'bg-gray-950/45'}`} onClick={onClose} />
      <section ref={boxRef} role="dialog" aria-modal="true" aria-labelledby={`${testId}-title`}
        className={`${frame} flex flex-col overflow-hidden border border-axal-hairline bg-white shadow-xl dark:border-gray-700 dark:bg-gray-900`}
        style={phone ? undefined : { maxWidth: width }}>
        {phone ? <span aria-hidden="true" className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-gray-300 dark:bg-gray-600" /> : null}
        <header className="flex flex-col gap-1.5 border-b border-axal-hairline px-5 py-4 dark:border-gray-800">
          <span className="flex items-center justify-between gap-3">
            <span className="font-mono text-[10.5px] font-medium uppercase tracking-[.11em] text-axal-muted dark:text-gray-400">{eyebrow}</span>
            {phone ? null : <button type="button" className={`${BTN_TEXT} min-h-[32px]`} onClick={onClose} aria-label="Close">✕</button>}
          </span>
          <h2 ref={titleRef} tabIndex={-1} id={`${testId}-title`} className="m-0 text-[21px] font-extrabold text-axal-ink outline-none dark:text-gray-100">{title}</h2>
          {meta ? <span className="flex flex-wrap items-center gap-2 font-mono text-[11.5px] text-axal-muted dark:text-gray-400">{meta}</span> : null}
        </header>
        <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">{children}</div>
        {footer ? <footer className={`flex gap-2 border-t border-axal-hairline px-5 py-3 dark:border-gray-800 ${phone ? 'flex-col-reverse' : 'justify-end'}`}>{footer}</footer> : null}
      </section>
    </div>
  );
}

const H3 = 'm-0 font-mono text-[10px] font-medium uppercase tracking-[.11em] text-axal-muted dark:text-gray-400';
const DOCUMENT_KINDS = new Set(['document', 'signature']);

export default function RequestSheet({ request, phone = false, documents = { read: 'idle' }, onSend, onClose, now = new Date() }) {
  const [text, setText] = useState('');
  const [documentId, setDocumentId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const by = askerName(request.asked_by);
  const needsDocument = DOCUMENT_KINDS.has(request.kind);
  const canSend = needsDocument ? !!documentId : text.trim().length > 0;
  const left = request.due_on ? daysLeft(request.due_on, now) : null;
  const send = async () => {
    setBusy(true); setError('');
    try {
      await onSend(request, needsDocument ? { document_id: Number(documentId), ...(text.trim() ? { text: text.trim() } : {}) } : { text: text.trim() });
    } catch (e) {
      setError(e?.message || 'Your answer could not be sent. Try again.');
    } finally { setBusy(false); }
  };
  return (
    <TrackerSheet phone={phone} testId="request-sheet" eyebrow={`Request from ${by}`} title={request.title} onClose={onClose}
      meta={<><Pill tone="at" glyph="▲">{request.state === 'returned' ? 'Sent back to you' : 'Waiting for you'}</Pill>{request.due_on ? <span>{`due ${longDay(request.due_on)}${left ? ` · ${left}` : ''}`}</span> : null}</>}
      footer={<>
        <button type="button" className={`${BTN_SECONDARY} ${phone ? 'h-12' : ''}`} onClick={onClose} data-testid="request-cancel">Cancel</button>
        <button type="button" className={`${BTN_PRIMARY} ${phone ? 'h-12' : ''}`} onClick={send} disabled={!canSend || busy} data-testid="request-send">{busy ? 'Sending…' : 'Send'}</button>
      </>}>
      <dl className="m-0 grid grid-cols-[110px_1fr] gap-x-3 gap-y-2 text-[13px]">
        <dt className="text-axal-muted dark:text-gray-400">Asked by</dt><dd className="m-0 text-axal-ink dark:text-gray-100">{by[0].toUpperCase() + by.slice(1)}</dd>
        <dt className="text-axal-muted dark:text-gray-400">Asked on</dt><dd className="m-0 text-axal-ink dark:text-gray-100">{longDay(request.created_at) || day(request.created_at) || '—'}</dd>
        {request.body ? <><dt className="text-axal-muted dark:text-gray-400">Why</dt><dd className="m-0 whitespace-pre-line text-axal-ink dark:text-gray-100" data-testid="request-why">{request.body}</dd></> : null}
        <dt className="text-axal-muted dark:text-gray-400">Due</dt><dd className="m-0 text-axal-ink dark:text-gray-100">{request.due_on ? longDay(request.due_on) : 'No due date recorded'}</dd>
      </dl>
      {request.state === 'returned' && request.return_reason ? (
        <p className="m-0 rounded-axal-md border border-amber-300 bg-amber-50 px-3 py-2 text-[13px] text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200" data-testid="request-returned">
          <b>Sent back:</b> {request.return_reason}
        </p>
      ) : null}
      {needsDocument ? (
        <div className="flex flex-col gap-2">
          <h3 className={H3}>Choose a document</h3>
          <p className="m-0 text-[12.5px] text-axal-muted dark:text-gray-400">Upload the document to your company first, then choose it here. Files are not sent from this sheet.</p>
          {documents.read === 'ready' && documents.value.length ? (
            <select aria-label="Document" className={`${FIELD} ${phone ? 'min-h-[44px]' : ''}`} value={documentId} onChange={(e) => setDocumentId(e.target.value)} data-testid="request-document">
              <option value="">Choose a document…</option>
              {documents.value.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
            </select>
          ) : documents.read === 'unread'
            ? <p role="alert" className="m-0 text-[12.5px] text-axal-muted dark:text-gray-400" data-testid="request-documents-unread">Your documents could not be read. Close this and try again.</p>
            : documents.read === 'ready'
              ? <p className="m-0 text-[12.5px] text-axal-muted dark:text-gray-400" data-testid="request-documents-none">No document is uploaded to this venture yet.</p>
              : <p className="m-0 text-[12.5px] text-axal-muted dark:text-gray-400">Reading your documents…</p>}
        </div>
      ) : null}
      <label className="flex flex-col gap-1.5">
        <span className={H3}>Answer {needsDocument ? <i className="normal-case">optional</i> : null}</span>
        <textarea className={`${FIELD} !h-24 py-2`} value={text} onChange={(e) => setText(e.target.value)} placeholder={`Add a short note for ${by}`} maxLength={4000} data-testid="request-text" />
      </label>
      <p className="m-0 text-[12.5px] text-axal-muted dark:text-gray-400">No chat. Your answer goes to {by}{needsDocument ? ' with the document' : ''}.</p>
      {error ? <p role="alert" className="m-0 text-[12.5px] text-axal-destructive dark:text-red-300" data-testid="request-error">{error}</p> : null}
    </TrackerSheet>
  );
}
