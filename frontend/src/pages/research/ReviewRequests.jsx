/**
 * D10614 part 4 (canvas RSC-02 and RSC-05): "Request review" under an Ask answer, and the state of what was asked. The
 * Worker says which cited sources may be asked about (`answer.reviews`). A request that did not send keeps the note.
 */
import React, { useEffect, useRef, useState } from 'react';
import { DataState } from '../../ui';
import Sheet from '../../ui/Sheet.jsx';
import { researchReviewRequestsApi } from '../../lib/api/researchReviewRequests.js';
import { NOTE_LIMIT, requestLine, subjectLine } from './reviewRequestWords.js';

const small = 'text-[11.5px] text-gray-700 dark:text-gray-300';

export default function ReviewRequests({ answer, onSent }) {
  const [open, setOpen] = useState(false);
  const status = useRef(null);
  const [sent, setSent] = useState(0);
  const reviews = answer?.reviews;
  const nothingLeft = !reviews?.offered?.length;
  // The button that opened the sheet is gone once nothing is left to ask about, so focus goes to what replaced it.
  useEffect(() => { if (sent && nothingLeft) status.current?.focus(); }, [sent, nothingLeft]);
  if (!reviews || reviews.state === 'not_offered') return null;
  if (reviews.state !== 'ready') {
    return <div className={`mt-2 ${small}`} data-testid={`ask-reviews-${answer.uid}`}><DataState state="unavailable" what="Review requests" claim="This is not a claim that you asked for none." announce="after-action" /></div>;
  }
  const { offered = [], items = [] } = reviews;
  if (!offered.length && !items.length) return null;
  return (
    <div className="mt-2 space-y-1" data-testid={`ask-reviews-${answer.uid}`}>
      <div ref={status} tabIndex={-1} role="status" aria-live="polite" className="space-y-1">
        {items.map((item) => <p key={item.uid} className={small}><span aria-hidden="true">{item.reviewed_at ? '✓' : '◷'} </span>{requestLine(item)}</p>)}
      </div>
      {offered.length ? (
        <button type="button" onClick={() => setOpen(true)} data-testid={`ask-review-open-${answer.uid}`}
          className="min-h-[44px] rounded-[10px] border border-axal-hairline px-3 text-[12px] font-bold text-axal-ink dark:border-gray-700 dark:text-gray-100 lg:min-h-0 lg:py-1.5">
          Request review
        </button>
      ) : null}
      {open ? <RequestReview answer={answer} offered={offered} onClose={() => setOpen(false)} onSent={(next) => { setOpen(false); onSent(next); setSent((k) => k + 1); }} /> : null}
    </div>
  );
}

export function RequestReview({ answer, offered, onClose, onSent }) {
  const [n, setN] = useState(offered[0]?.n ?? null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const chosen = offered.find((o) => o.n === n);
  const send = async (event) => {
    event.preventDefault();
    if (busy || !chosen) return;
    setBusy(true); setError('');
    try {
      const sent = await researchReviewRequestsApi.send({ answer_uid: answer.uid, n: chosen.n, note });
      onSent(sent.reviews);
    } catch (e) {
      // A refusal carries our own sentence. With no answer it is not known whether the request arrived; a second send
      // cannot store a second one.
      setError(e?.status ? (e.message || 'Not sent.') : 'We could not confirm that this was sent.');
      setBusy(false);
    }
  };
  return (
    <Sheet title="Request review" label="Request review" onClose={onClose} phone="sheet" width={480} testId="request-review-sheet">
      <form onSubmit={send} className="space-y-3 p-4 sm:px-6">
        <p className="text-[12.5px] text-gray-700 dark:text-gray-300">Ask a reviewer to look at a source of this answer. You will not see withheld text, and the reviewer will not send it to you.</p>
        <fieldset className="space-y-1" disabled={busy}>
          <legend className="text-[12px] font-bold text-axal-ink dark:text-gray-100">What should be reviewed?</legend>
          {offered.map((o) => (
            <label key={o.n} className="flex min-h-[44px] items-center gap-2 text-[13px] text-axal-ink dark:text-gray-100">
              <input type="radio" name="review-subject" value={o.n} checked={o.n === n} onChange={() => setN(o.n)} />
              {subjectLine(o)}
            </label>
          ))}
        </fieldset>
        <label className="block text-[12px] font-bold text-axal-ink dark:text-gray-100">Note for the reviewer (optional)
          <textarea rows={4} maxLength={NOTE_LIMIT} value={note} disabled={busy} onChange={(e) => setNote(e.target.value)}
            className="mt-1 w-full rounded-[10px] border border-axal-hairline bg-white p-2 text-[13px] font-normal text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100" />
        </label>
        <p className="text-[11.5px] text-gray-600 dark:text-gray-400">Sent with it: your name, your note and the source reference. Not the document’s title, its text, your question or the answer. No message goes out: the request waits in the reviewer’s list, and its state shows under this answer.</p>
        {error ? (
          <p role="alert" className="rounded-[8px] border border-amber-200 bg-amber-50/60 px-2 py-1.5 text-[12px] text-gray-800 dark:border-amber-900 dark:bg-amber-950/25 dark:text-gray-200" data-testid="request-review-error">
            <span aria-hidden="true">! </span>{error} Your note is kept.
          </p>
        ) : null}
        <button type="submit" disabled={busy || !chosen} className="min-h-[44px] w-full rounded-[10px] bg-axal-violet px-3 text-[13px] font-bold text-white hover:bg-axal-violet-deep disabled:opacity-60 dark:bg-violet-600 dark:hover:bg-violet-500">
          {busy ? 'Sending…' : error ? 'Try again' : 'Send request'}
        </button>
      </form>
    </Sheet>
  );
}
