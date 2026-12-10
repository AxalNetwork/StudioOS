/**
 * D7735 (#7735, canvas D7703-p3 RST-28) — Needs review: what changed in the evidence the study relies on, what depends
 * on it, acknowledging with a note, removing a reference that is gone or refused, and the history of acknowledgements.
 * Read and written only through `researchStudyStatus.js` (D7726) and, to remove, `researchStudyRefs.js`.
 *
 * Nothing in the study changes by itself: an acknowledgement is the owner's, with a required note, and the earlier pin
 * stays readable in the history. A reference the Worker says cannot be acknowledged (gone, refused) can only be
 * removed. A refused one shows nothing its source holds. "Needs review" is never mixed with a reviewer's verdict.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { researchStudyStatusApi } from '../../../lib/api/researchStudyStatus.js';
import { researchStudyRefsApi } from '../../../lib/api/researchStudyRefs.js';
import { DataState, StateChip } from '../../../ui/Honesty';
import { CARD, DT, H2, INPUT, MUTED, PRIMARY, SECONDARY } from './StudyParts.jsx';
import { REVIEW_NOTE_MAX, historyView, needsReviewView } from './studyReportRead.js';

function useRead(fn) {
  const [read, setRead] = useState({ status: 'loading' });
  const seq = useRef(0);
  const run = useCallback(async () => {
    const id = ++seq.current;
    setRead((r) => (r.status === 'ok' ? r : { status: 'loading' }));
    try {
      const value = await fn();
      if (seq.current === id) setRead({ status: 'ok', value });
    } catch (error) {
      if (seq.current === id) setRead({ status: 'failed', error });
    }
  }, [fn]);
  useEffect(() => () => { seq.current += 1; }, []);
  return [read, run];
}

function Depends({ r }) {
  if (!r.questions.length && !r.decisions.length) return <p className={MUTED}>Nothing in the study is linked to it.</p>;
  return (
    <div className="flex flex-col gap-1">
      <span className={DT}>What depends on it</span>
      <ul className="flex flex-col gap-1 text-[13px] text-axal-ink dark:text-gray-100">
        {r.questions.map((q) => <li key={q.uid}><b>Question</b> · {q.text} · {q.topic} · {q.direction}</li>)}
        {r.decisions.map((d) => <li key={d.uid}><b>Decision</b> · {d.outcome} · {d.direction}</li>)}
      </ul>
    </div>
  );
}

function RefEntry({ r, projectUid, archived, onDone }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const trimmed = note.trim();
  const acknowledge = async () => {
    setBusy('ack'); setError(null);
    try { await researchStudyStatusApi.acknowledge(projectUid, r.uid, trimmed); await onDone(`Acknowledged: ${r.label ?? r.kind}`); }
    catch (e) { setError(e?.message || 'The acknowledgement was not saved.'); setBusy(null); }
  };
  const remove = async () => {
    setBusy('remove'); setError(null);
    try { await researchStudyRefsApi.remove(projectUid, r.uid); await onDone(`Removed: ${r.label ?? r.kind}`); }
    catch (e) { setError(e?.message || 'The reference was not removed.'); setBusy(null); setConfirm(false); }
  };
  return (
    <article className={CARD} data-testid={`review-ref-${r.uid}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-[13.5px] font-bold text-axal-ink dark:text-white">
            {r.kind}{r.label ? ` · ${r.label}` : ''}
          </p>
          {r.label == null ? <span className={MUTED}>Its source allows nothing more to be shown.</span> : null}
          {r.versions ? <span className={MUTED}>{r.versions}</span> : null}
        </div>
        <span className="flex flex-wrap gap-1.5">
          {r.reasons.map((w) => <StateChip key={w} kind="not_applicable" label={w} />)}
        </span>
      </div>
      {r.inputs.length ? (
        <ul className="text-[12.5px] text-axal-ink dark:text-gray-200" data-testid={`review-inputs-${r.uid}`}>
          {r.inputs.map((i) => <li key={i}>Input {i}</li>)}
        </ul>
      ) : null}
      <Depends r={r} />
      {archived ? null : r.canAck ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-[240px] flex-1 flex-col gap-1">
            <span className="text-[12px] font-bold text-axal-ink dark:text-gray-100">Note · required to acknowledge</span>
            <textarea className={INPUT} rows={2} maxLength={REVIEW_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)}
              placeholder="Why the decision still holds, or what you will change" data-testid={`review-note-${r.uid}`} />
          </label>
          <button type="button" className={PRIMARY} disabled={!trimmed || busy != null} onClick={acknowledge} data-testid={`review-ack-${r.uid}`}>
            {busy === 'ack' ? 'Acknowledging…' : 'Acknowledge'}
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className={MUTED}>It can be removed from the study, not acknowledged.</span>
          {r.canRemove ? (confirm ? (
            <>
              <button type="button" className={SECONDARY} disabled={busy != null} onClick={remove} data-testid={`review-remove-confirm-${r.uid}`}>Remove it</button>
              <button type="button" className={SECONDARY} disabled={busy != null} onClick={() => setConfirm(false)}>Keep it</button>
            </>
          ) : <button type="button" className={SECONDARY} onClick={() => setConfirm(true)} data-testid={`review-remove-${r.uid}`}>Remove reference…</button>) : null}
        </div>
      )}
      {error ? <p role="alert" className="text-[12.5px] text-red-700 dark:text-red-300" data-testid={`review-error-${r.uid}`}>{error}</p> : null}
    </article>
  );
}

export default function StudyNeedsReview({ projectUid, archived, onCount }) {
  const readReview = useCallback(() => researchStudyStatusApi.needsReview(projectUid), [projectUid]);
  const readHistory = useCallback(() => researchStudyStatusApi.reviewHistory(projectUid), [projectUid]);
  const [reviewRead, runReview] = useRead(readReview);
  const [historyRead, runHistory] = useRead(readHistory);
  const [done, setDone] = useState(null);
  useEffect(() => { runReview(); runHistory(); }, [runReview, runHistory]);
  const view = needsReviewView(reviewRead);
  const history = historyView(historyRead);
  useEffect(() => { onCount?.(view.state === 'value' ? view.count : null); }, [onCount, view.state, view.count]);
  const after = async (words) => { setDone(words); await Promise.all([runReview(), runHistory()]); };

  return (
    <div className="flex flex-col gap-3" data-testid="study-needs-review">
      <p className={MUTED}>What changed in the evidence this study relies on, and what depends on it. Nothing in the study changes by itself.</p>
      {done ? <p role="status" className={MUTED} data-testid="review-done">{done}</p> : null}
      {view.state === 'loading' ? <DataState state="loading" size="block" /> : null}
      {view.state === 'unavailable' ? <DataState state="unavailable" size="block" what="Needs review" onRetry={runReview} /> : null}
      {view.state === 'none' ? <DataState state="none" size="block">This project has no study, so nothing needs review.</DataState> : null}
      {view.state === 'value' && view.count === 0 ? <DataState state="none" size="block" data-testid="review-nothing">Nothing needs review: every reference is on its current version.</DataState> : null}
      {view.state === 'value' ? view.refs.map((r) => <RefEntry key={r.uid} r={r} projectUid={projectUid} archived={archived} onDone={after} />) : null}
      {view.state === 'value' && view.findings.length ? (
        <section className={CARD} aria-labelledby="review-findings-h" data-testid="review-findings">
          <h3 id="review-findings-h" className={H2}>A linked finding whose question changed <span className="text-[12px] font-medium text-axal-muted dark:text-gray-400">listed apart from references</span></h3>
          <ul className="flex flex-col gap-2 text-[13px] text-axal-ink dark:text-gray-100">
            {view.findings.map((f) => (
              <li key={f.uid} data-testid={`review-finding-${f.uid}`}>
                Finding{f.removed ? ' (removed)' : ''} · {f.direction} · question now reads “{f.question}” · {f.topic}
              </li>
            ))}
          </ul>
          <span className={MUTED}>To clear it, remove this link under Scope and questions, then link the finding again if it still holds. Linking again without removing it leaves this entry.</span>
        </section>
      ) : null}
      <section className={CARD} aria-labelledby="review-history-h" data-testid="review-history">
        <h3 id="review-history-h" className={H2}>History</h3>
        {history.state === 'loading' ? <DataState state="loading" size="block" /> : null}
        {history.state === 'unavailable' ? <DataState state="unavailable" size="block" what="The review history" onRetry={runHistory} /> : null}
        {history.state === 'none' ? <DataState state="none" size="block">Nothing acknowledged yet.</DataState> : null}
        {history.state === 'value' ? (
          <ul className="flex flex-col gap-1.5 text-[12.5px] text-axal-ink dark:text-gray-200">
            {history.rows.map((h) => (
              <li key={h.uid} data-testid={`review-history-${h.uid}`}>
                <b>{h.date ?? 'Date not recorded'}</b> · {h.kind}{h.earlier ? ` · ${h.earlier}` : ` · earlier pin ${h.earlierState}`}: {h.change}
                {h.removed ? ' · since removed' : ''}{h.note ? <> · note “{h.note}”</> : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}
