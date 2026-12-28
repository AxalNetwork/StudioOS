/**
 * D7736 (#7736, canvas D7703-p4 RST-27B, D, E, F and H) — one frozen report version, as a named teammate may read it
 * today, and their verdict on it. Read and written only through `researchStudyReviews.js` (D7728).
 *
 * - The report is drawn by `StudyReportView.jsx`, the owner's own renderer (#7735), from the reviewer's read. Nothing
 *   on the page links into the owner's project, and there is no download.
 * - Every reason the Worker refuses is one page with one sentence, whether it refuses the read or a verdict sent after
 *   the owner removed the reader. It names no study, version or person. A failed read is Unavailable, never a refusal.
 * - A verdict adds a row and is never edited, so a write whose answer was lost is checked against a fresh read before
 *   the page says it was not recorded. When that read fails too, the page says it does not know.
 * - An archived study and a support session cannot record. Each says which it is; the report and the verdicts stay.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { researchStudyReviewsApi } from '../../../lib/api/researchStudyReviews.js';
import { activeSupportSession } from '../../../lib/supportSession.js';
import { DataState, StateChip } from '../../../ui/Honesty';
import { PhoneSheet } from '../../../ui/phone/PhoneSheet.jsx';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth.js';
import { CARD, FOCUS, H2, MUTED, NOTICE, PRIMARY } from './StudyParts.jsx';
import StudyReportView from './StudyReportView.jsx';
import { VerdictForm, YourVerdicts } from './StudyVerdicts.jsx';
import { NOTE_MAX, isRefused, noteLength, reviewView, sentVerdict } from './studyReviewRead.js';
import { verdictWords } from './studyReportRead.js';

const LOCKS = {
  support_read_only: 'Support sessions cannot record a verdict.',
  project_archived: 'This study is archived, so no verdict can be recorded on it.',
};
const NO_ERRORS = Object.freeze({});
const LIST = '/research/reviews';

function Crumb({ here }) {
  return (
    <nav aria-label="Breadcrumb" className={`${MUTED} break-words`}>
      <Link to={LIST} className="font-bold text-violet-700 hover:underline dark:text-violet-300">Asked to review</Link>
      {here ? <> / <b aria-current="page">{here}</b></> : null}
    </nav>
  );
}

function Review({ uid }) {
  const phone = usePhoneWidth();
  const [read, setRead] = useState({ status: 'loading' });
  const [lock, setLock] = useState(null);
  const [choice, setChoice] = useState(null);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState(NO_ERRORS);
  const [failed, setFailed] = useState(null);
  const [busy, setBusy] = useState(null);
  const [recorded, setRecorded] = useState(null);
  const [said, setSaid] = useState('');
  const [open, setOpen] = useState(false);
  const alive = useRef(true);
  const writing = useRef(false);
  const sent = useRef(null);
  const goTo = useRef(null);
  const opener = useRef(null);
  const head = useRef(null);
  const lockRef = useRef(null);
  const refs = { choice: useRef(null), note: useRef(null), record: useRef(null), again: useRef(null) };
  const phoneNow = useRef(phone);
  phoneNow.current = phone;

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // `again` is a reader's own Try again: focus goes to the heading of whatever the answer draws.
  const load = useCallback(async (again) => {
    setRead({ status: 'loading' });
    let next;
    try { next = { status: 'ok', value: await researchStudyReviewsApi.review(uid) }; } catch (error) { next = { status: 'failed', error }; }
    if (!alive.current) return;
    if (again) goTo.current = 'head';
    setRead(next);
  }, [uid]);
  useEffect(() => { load(); }, [load]);

  // Focus moves once what it moves to is drawn, so it never falls to the top of the page.
  useEffect(() => {
    const want = goTo.current;
    // A field is disabled until the write ends, and a disabled field takes no focus.
    if (!want || (busy && want === 'note')) return;
    goTo.current = null;
    ({ head, lock: lockRef, ...refs }[want].current ?? head.current)?.focus?.();
  });

  // Said after the sheet is gone: while it is open the rest of the page is hidden from a screen reader.
  useEffect(() => { setSaid(recorded ? `Verdict recorded: ${verdictWords(recorded)}` : ''); }, [recorded]);
  // A window widened past the phone has no sheet; the same form is on the page.
  useEffect(() => { if (!phone && open) { setOpen(false); goTo.current = 'record'; } }, [phone, open]);

  const v = reviewView(read);
  const locked = lock ?? (v.state === 'value' && !v.canRecord ? LOCKS[activeSupportSession() ? 'support_read_only' : 'project_archived'] : null);

  const refuse = (error) => { setRead({ status: 'failed', error }); setOpen(false); goTo.current = 'head'; };
  const done = (verdict, verdicts) => {
    setRead((r) => ({ status: 'ok', value: { ...r.value, verdicts } }));
    setRecorded(verdict); setFailed(null); setOpen(false);
    sent.current = null;
    // The sheet gives focus back to the button that opened it; the form it held is gone.
    goTo.current = phoneNow.current ? null : 'record';
  };
  /** A sheet closed while the write was running opens again, so what went wrong is never out of sight. */
  const fail = (kind) => {
    setFailed(kind); setOpen(phoneNow.current);
    goTo.current = kind === 'unknown' ? 'again' : 'record';
  };
  /**
   * Did the write land? The answer was lost or was an error, so the Worker's own list is asked. `lost` is a write with
   * no answer at all: it may still be on its way, so one read without it proves nothing and the reader checks again.
   */
  const settle = async (lost) => {
    const { verdict, text, before } = sent.current;
    let fresh;
    try { fresh = await researchStudyReviewsApi.review(uid); } catch (error) {
      if (!alive.current) return;
      if (isRefused(error)) refuse(error); else fail('unknown');
      return;
    }
    if (!alive.current) return;
    const next = { status: 'ok', value: fresh };
    if (reviewView(next).state !== 'value') { fail('unknown'); return; }
    setRead(next);
    if (sentVerdict(fresh.verdicts, before, verdict, text)) done(verdict, fresh.verdicts);
    else if (fresh.can_record !== true) { setFailed(null); setOpen(false); goTo.current = 'lock'; }
    else fail(lost ? 'unknown' : 'failed');
  };
  const during = async (what, work) => {
    if (writing.current) return;
    writing.current = true; setBusy(what); setFailed(null);
    try { await work(); } finally { writing.current = false; if (alive.current) setBusy(null); }
  };

  const record = () => {
    // An unsettled verdict is checked before another is sent, or one press could record it twice.
    if (writing.current || failed === 'unknown') return;
    const wrong = { ...(choice ? {} : { choice: true }), ...(noteLength(note) > NOTE_MAX ? { note: true } : {}) };
    setErrors(wrong); setRecorded(null);
    if (wrong.choice || wrong.note) { goTo.current = wrong.choice ? 'choice' : 'note'; return; }
    const text = note.trim() || null;
    sent.current = { verdict: choice, text, before: new Set(v.verdicts.map((r) => r.uid)) };
    goTo.current = 'record';
    during('send', async () => {
      try {
        const answer = await researchStudyReviewsApi.recordVerdict(uid, choice, text);
        if (!alive.current) return;
        if (Array.isArray(answer?.verdicts)) done(choice, answer.verdicts); else await settle(false);
      } catch (error) {
        if (!alive.current) return;
        if (isRefused(error)) refuse(error);
        else if (LOCKS[error?.code]) { setLock(LOCKS[error.code]); setFailed(null); setOpen(false); goTo.current = 'lock'; }
        else if (error?.code === 'note_too_long') { setErrors({ note: true }); setFailed(null); setOpen(phoneNow.current); goTo.current = 'note'; }
        else await settle(!Number.isFinite(error?.status));
      }
    });
  };
  const check = () => { goTo.current = 'record'; during('check', () => settle(false)); };
  const closeSheet = useCallback(() => setOpen(false), []);
  const edit = (set) => (value) => { set(value); setErrors(NO_ERRORS); setRecorded(null); };

  if (v.state === 'loading') {
    return <div className="flex flex-col gap-4" aria-busy="true" data-testid="study-review"><Crumb /><h1 ref={head} tabIndex={-1} className="sr-only">Report version</h1><section className={CARD}><DataState state="loading" size="block" /></section></div>;
  }
  if (v.state === 'refused') {
    return (
      <div className="flex flex-col gap-4" data-testid="study-review">
        <Crumb />
        <section className={`${CARD} max-w-[620px] items-start`} data-testid="review-refused">
          <h1 ref={head} tabIndex={-1} className={`text-[18px] font-extrabold text-axal-ink dark:text-white ${FOCUS}`}>No report version is shared with you here.</h1>
          <p className={MUTED}>Versions a teammate has named you on are listed under Asked to review.</p>
          <Link className={PRIMARY} to={LIST}>Go to Asked to review</Link>
        </section>
      </div>
    );
  }
  if (v.state === 'unavailable') {
    return (
      <div className="flex flex-col gap-4" data-testid="study-review">
        <Crumb /><h1 ref={head} tabIndex={-1} className="sr-only">Report version</h1>
        <DataState state="unavailable" size="block" what="This report version" claim="Nothing was changed. Try again in a moment." retryLabel="Try again"
          onRetry={() => { goTo.current = 'head'; load(true); }} data-testid="review-unavailable" />
      </div>
    );
  }

  const form = (extra) => (
    <>
      <p className={MUTED}>Your word on version {v.version} only. It is not a score, an approval of the venture, or advice. The owner sees it under Verdicts.</p>
      <VerdictForm choice={choice} note={note} onChoice={edit(setChoice)} onNote={edit(setNote)} onRecord={record} onCheck={check} busy={busy} errors={errors} failed={failed}
        recorded={recorded != null} refs={refs} {...extra} />
    </>
  );
  const lockNotice = locked ? (
    <div ref={lockRef} tabIndex={-1} className={`${NOTICE} ${FOCUS}`} data-testid="review-locked"><b>{locked}</b><span>The report and your verdicts stay readable.</span></div>
  ) : null;

  return (
    <div className="flex flex-col gap-4" data-testid="study-review">
      <Crumb here={`${v.title} · Version ${v.version}`} />
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h1 ref={head} tabIndex={-1} className={`break-words text-[22px] font-extrabold text-axal-ink dark:text-white ${FOCUS}`}>{v.title}</h1>
          <p className={MUTED}>Version {v.version} · {v.taken} · {v.named}</p>
        </div>
        <StateChip kind="not_applicable" label="Read only · no download" />
      </div>
      <p role="status" aria-live="polite" className="sr-only" data-testid="review-said">{said}</p>
      {v.later ? (
        <div role="note" tabIndex={0} className={`${NOTICE} ${FOCUS}`} data-testid="review-later">
          <b>A later version exists.</b><span>You are reviewing version {v.version}; the owner can name you on the later one.</span>
        </div>
      ) : null}
      {phone ? lockNotice : null}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section tabIndex={0} aria-labelledby="review-report-h" className={`flex min-w-0 flex-col gap-2 ${FOCUS}`} data-testid="review-report">
          <h2 id="review-report-h" className="sr-only">Report, version {v.version}</h2>
          <p className={MUTED}>Read as you may see it today. Nothing in it opens the owner’s project or Library.</p>
          <StudyReportView read={v.report} />
        </section>
        <div className="flex min-w-0 flex-col gap-4">
          {phone ? null : lockNotice ?? <section className={CARD} aria-labelledby="review-verdict-h" data-testid="review-panel"><h2 id="review-verdict-h" className={H2}>Record a verdict</h2>{form()}</section>}
          <YourVerdicts rows={v.verdicts} version={v.version} />
        </div>
      </div>
      {phone && !locked ? (
        <div className="sticky z-20 -mx-4 flex flex-col gap-1.5 border-t border-axal-hairline bg-white px-4 py-3 dark:border-gray-700 dark:bg-gray-950" style={{ bottom: 'var(--mobile-tabbar-h, 0px)' }} data-testid="review-bar">
          {recorded ? <span className="text-[12.5px] font-bold text-emerald-800 dark:text-emerald-300"><span aria-hidden="true">✓ </span>Verdict recorded</span> : null}
          <button type="button" ref={opener} className={`${PRIMARY} w-full`} aria-haspopup="dialog" onClick={() => setOpen(true)} data-testid="review-open-sheet">Record a verdict</button>
        </div>
      ) : null}
      {phone && open && !locked ? <PhoneSheet title="Record a verdict" onClose={closeSheet} opener={opener}><div className="flex flex-col gap-3">{form({ onCancel: closeSheet })}</div></PhoneSheet> : null}
    </div>
  );
}

/** Keyed by the share, so another version starts from its own read, choice and note. */
export default function StudyReviewPage() {
  const { uid } = useParams();
  return <Review key={uid} uid={uid} />;
}
