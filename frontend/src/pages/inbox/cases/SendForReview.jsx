/**
 * D10633 (#10633) — how a case starts, and what its sender's own page shows of it. Not drawn on the canvas: without it
 * no case could start (D10633 part 2). The sender sees exactly what is sent, names one person, and may set a due time.
 *
 * `SourceReview` is mounted by the study's Shortlist panel and by each open diligence request in the data room. The
 * review line comes from its own record, so it is there only once the decision took effect.
 */
import React, { useCallback, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { reviewCasesApi } from '../../../lib/api/reviewCases.js';
import Sheet from '../../../ui/Sheet.jsx';
import { blockWallInstant } from '../../../ui/sessionsBlockHandoff.js';
import { INPUT, MUTED, SECONDARY } from '../../research/study/StudyParts.jsx';
import { BODY, Chip, LINK, Notice, WholeList } from './CaseParts.jsx';
import { FieldError, LABEL, SheetFooter } from './CaseSheets.jsx';
import { requestId, useAlive, useLoad } from './caseHooks.js';
import { SOURCE_WORDS, caseHref, failureOf, reviewWords, sourceView, waitingLine, zoneOf } from './caseRead.js';

const FILE_CODES = ['file_not_found', 'file_already_matched', 'file_required'];
const FIELD_CODES = { due_invalid: 'due', due_in_past: 'due', reviewer_required: 'person', reviewer_not_allowed: 'person', file_required: 'file', file_not_found: 'file', file_already_matched: 'file' };
const STUCK = Object.keys(SOURCE_WORDS).filter((code) => !FILE_CODES.includes(code));

function SendSheet({ query, files, title, onClose, onSent }) {
  const id = useId();
  const shortlist = query.kind === 'shortlist';
  const [file, setFile] = useState('');
  const [read, load] = useLoad(useCallback(() => reviewCasesApi.reviewCaseSource(file ? { ...query, file } : query), [JSON.stringify(query), file]));
  const [person, setPerson] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [followUp, setFollowUp] = useState('');
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const alive = useAlive();
  const pending = useRef(null), sending = useRef(false);
  const refs = { file: useRef(null), person: useRef(null), due: useRef(null) };
  const shown = sourceView(read);
  const s = shown.state === 'value' ? shown.source : null;
  const zone = zoneOf(s?.time_zone);
  const chosen = person || (s?.reviewers.length === 1 ? String(s.reviewers[0].user_id) : '');
  const name = s?.reviewers.find((p) => String(p.user_id) === chosen)?.name;
  const next = (s?.case?.revision ?? 0) + 1;
  const blocked = s?.blocked && !(FILE_CODES.includes(s.blocked) && !file) ? s.blocked : null;
  const edit = (key, set) => (e) => { set(e.target.value); setErrors(({ [key]: _gone, ...rest }) => rest); setProblem(null); };

  const send = async () => {
    if (sending.current || !s || blocked) return;
    const wrong = {};
    if (!shortlist && !file) wrong.file = 'Choose the file you propose.';
    if (!chosen) wrong.person = 'Choose a reviewer.';
    let due = null;
    if (date || time) {
      if (!date || !time) wrong.due = 'Give both a date and a time, or leave both empty.';
      else try { due = blockWallInstant(date, time, zone).replace(/\.\d+Z$/, 'Z'); } catch (error) { wrong.due = error.message; }
    }
    setErrors(wrong);
    const first = ['file', 'person', 'due'].find((k) => wrong[k]);
    if (first) { refs[first].current?.focus?.(); return; }
    const body = { kind: query.kind, ...(shortlist ? { project: query.project } : { venture: query.venture, dd_request_id: Number(query.request), file_uid: file }),
      reviewer_user_id: Number(chosen), due_at: due, action_item_id: followUp ? Number(followUp) : null, expected_revision: s.case?.revision ?? 0, expected_assignment: s.case?.assignment_uid ?? null, expected_decision: s.case?.decision_uid ?? null };
    // The same words keep their request id until they are answered, so sending again never makes a second revision.
    const text = JSON.stringify(body);
    if (pending.current?.text !== text) pending.current = { text, body: { ...body, request_id: requestId() } };
    sending.current = true; setBusy(true); setProblem(null);
    try {
      const answer = await reviewCasesApi.sendReviewCase(pending.current.body);
      if (!alive.current) return;
      if (!answer?.case?.uid) throw Object.assign(new Error('unreadable answer'), { status: 502 });
      onSent({ uid: answer.case.uid, line: `Sent to ${name} as revision ${answer.case.revision}.` });
    } catch (error) {
      if (!alive.current) return;
      const failure = failureOf(error);
      if (failure.kind !== 'lost') pending.current = null;
      const field = FIELD_CODES[error?.code];
      if (field) { setErrors({ [field]: SOURCE_WORDS[error.code] ?? error.message }); refs[field].current?.focus?.(); return; }
      setProblem(failure.kind === 'lost' ? { title: 'Not sent, as far as we can tell.', words: 'No answer came back. Sending again uses the same reference, so it can never send twice.' }
        : error?.code === 'case_changed' ? { title: 'Not sent.', words: 'This case changed while you were here. What is below is current now. Check it, then send again.' } : { title: 'Not sent.', words: SOURCE_WORDS[error?.code] ?? error?.message ?? 'The request was refused.' });
      if (error?.code === 'case_changed') load();
    } finally { sending.current = false; if (alive.current) setBusy(false); }
  };

  const nobody = s && !blocked && !s.reviewers.length;
  const ready = Boolean(s) && !blocked && !nobody;
  return (
    <Sheet title={shortlist ? 'Send this shortlist for review' : 'Ask a co-founder first'} eyebrow={title} width={520} testId="send-review-sheet" onClose={busy ? () => {} : onClose}
      footer={ready ? <SheetFooter busy={busy} onClose={onClose} onSend={send} testid="send-review-go">{`Send revision ${next}${name ? ` to ${name}` : ''}`}</SheetFooter> : <div className="flex justify-end"><button type="button" className={SECONDARY} onClick={onClose}>Close</button></div>}>
      <div className="flex flex-col gap-4 px-5 py-4">
        <p className={MUTED}>{shortlist ? 'One person on the linked venture accepts it or returns it with a reason. Accepting changes no entry and contacts nobody.' : 'A co-founder decides if this file answers the request. If they accept, the file is matched to the request. Who can open it does not change.'}</p>
        {problem ? <Notice tone="bad" role="alert" title={problem.title} data-testid="send-review-problem">{problem.words}</Notice> : null}
        {!shortlist ? (
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-f`} className={LABEL}>File (required)</label>
            <select id={`${id}-f`} ref={refs.file} className={`${INPUT} min-h-[44px]`} value={file} onChange={edit('file', setFile)} aria-invalid={errors.file ? 'true' : undefined} aria-describedby={errors.file ? `${id}-fe` : undefined} data-testid="send-review-file">
              <option value="">Choose a file in the room</option>{files.map((f) => <option key={f.uid} value={f.uid}>{f.name}</option>)}
            </select>
            <FieldError id={`${id}-fe`}>{errors.file}</FieldError>
          </div>
        ) : null}
        {shown.state === 'loading' ? <p className={MUTED} aria-busy="true">Loading what would be sent…</p> : null}
        {shown.state === 'unavailable' ? <Notice tone="bad" role="alert" title="This could not be read." actions={<button type="button" className={SECONDARY} onClick={load}>Try again</button>}>Nothing was sent. That is not a sign that there is nothing to send.</Notice> : null}
        {shown.state === 'gone' ? <Notice title="You cannot send this.">Only its owner can send it for review.</Notice> : null}
        {blocked ? <Notice title="This cannot be sent now." data-testid="send-review-blocked">{SOURCE_WORDS[blocked] ?? 'The reason was not recorded.'}</Notice> : null}
        {nobody ? <Notice title="Nobody can review this yet." data-testid="send-review-nobody">{shortlist ? 'The linked venture has no other founder or accepted co-founder.' : 'This venture has no accepted co-founder.'}</Notice> : null}
        {ready ? (
          <>
            <section aria-labelledby={`${id}-w`} className="flex flex-col gap-1.5">
              <h3 id={`${id}-w`} className={LABEL}>What is sent · {s.items_total} {s.items_total === 1 ? 'item' : 'items'}</h3>
              <div className="max-h-[260px] overflow-y-auto rounded-lg border border-axal-hairline dark:border-gray-700" tabIndex={0} role="group" aria-label="What is sent"><WholeList items={s.items} empty={shortlist ? 'No entry is marked Shortlisted.' : 'Choose a file to see what is sent.'} /></div>
              <p className={MUTED}>{shortlist ? 'Only shortlisted entries and their rationale. Your private notes and next actions are never sent.' : 'The request’s title and the file’s name and type. The case never opens the file itself.'}</p>
              {s.case?.decided && s.review ? <p className={MUTED}>{reviewWords(s)}. <Link className={`${LINK} inline-flex min-h-[44px] items-center sm:min-h-0`} to={caseHref(s.case.uid)} data-testid="send-review-decision">Read the decision</Link></p> : null}
              {waitingLine(s) || s.case?.decided ? <p className={MUTED}>{waitingLine(s)} Sending again makes revision {next}.{s.changed_since_sent === false ? ' Nothing changed since then.' : ''}</p> : null}
            </section>
            <div className="flex flex-col gap-1">
              <label htmlFor={`${id}-p`} className={LABEL}>Reviewer (required)</label>
              <select id={`${id}-p`} ref={refs.person} className={`${INPUT} min-h-[44px]`} value={chosen} onChange={edit('person', setPerson)} aria-invalid={errors.person ? 'true' : undefined} aria-describedby={errors.person ? `${id}-pe` : undefined} data-testid="send-review-person">
                <option value="">Choose a person</option>{s.reviewers.map((p) => <option key={p.user_id} value={String(p.user_id)}>{p.name}</option>)}
              </select>
              <FieldError id={`${id}-pe`}>{errors.person}</FieldError>
            </div>
            <fieldset className="flex flex-col gap-1">
              <legend className={LABEL}>Due (optional)</legend>
              <div className="flex flex-wrap gap-2">
                <input ref={refs.due} type="date" aria-label="Due date" className={`${INPUT} min-h-[44px] !w-auto flex-1`} value={date} onChange={edit('due', setDate)} aria-invalid={errors.due ? 'true' : undefined} aria-describedby={`${id}-dn${errors.due ? ` ${id}-de` : ''}`} data-testid="send-review-date" />
                <input type="time" aria-label="Due time" className={`${INPUT} min-h-[44px] !w-auto flex-1`} value={time} onChange={edit('due', setTime)} aria-invalid={errors.due ? 'true' : undefined} aria-describedby={`${id}-dn${errors.due ? ` ${id}-de` : ''}`} data-testid="send-review-time" />
              </div>
              <p id={`${id}-dn`} className={MUTED}>In your timezone, {zone}. The reviewer sees it in theirs. With no due time, no reminder is sent.</p>
              <FieldError id={`${id}-de`}>{errors.due}</FieldError>
            </fieldset>
            {s.follow_ups.length ? (
              <div className="flex flex-col gap-1">
                <label htmlFor={`${id}-m`} className={LABEL}>From a meeting follow-up (optional)</label>
                <select id={`${id}-m`} className={`${INPUT} min-h-[44px]`} value={followUp} onChange={edit('follow', setFollowUp)} aria-describedby={`${id}-mn`} data-testid="send-review-follow-up">
                  <option value="">None</option>{s.follow_ups.map((f) => <option key={f.id} value={String(f.id)}>{f.text}{f.due ? ` · due ${f.due}` : ''}</option>)}
                </select>
                <p id={`${id}-mn`} className={MUTED}>That action item then links to the case. The reviewer sees only the meeting’s date.</p>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </Sheet>
  );
}

/**
 * The review line and the button. `query` is the source's own (`{ kind, project }` or `{ kind, venture, request }`).
 * Draws nothing for a person the Worker does not take as the sender.
 */
export default function SourceReview({ query, title, files = [], canSend = true }) {
  const [read, load] = useLoad(useCallback(() => reviewCasesApi.reviewCaseSource(query), [JSON.stringify(query)]));
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(null);
  const shown = sourceView(read);
  if (shown.state === 'loading' && !sent) return <p className={MUTED} aria-busy="true">Loading the review…</p>;
  if (shown.state === 'gone') return null;
  if (shown.state === 'unavailable') {
    return <div className="flex flex-wrap items-center gap-2" data-testid="source-review-unavailable"><Chip tone="bad" glyph="!" words="Unavailable" /><span className={MUTED}>The review could not be read.</span><button type="button" className={SECONDARY} onClick={load}>Try again</button></div>;
  }
  const s = shown.source ?? null;
  const verdict = s ? reviewWords(s) : null, waits = s ? waitingLine(s) : null;
  const stuck = s && STUCK.includes(s.blocked) ? s.blocked : null;
  const uid = s?.case?.uid ?? sent?.uid;
  return (
    <div className="flex flex-col items-start gap-2" data-testid="source-review">
      {sent ? <p role="status" className={BODY} data-testid="source-review-sent">{sent.line}</p> : null}
      {verdict ? <p className={`flex flex-wrap items-center gap-2 ${BODY}`}><Chip tone={s.review.outcome === 'accepted' ? 'ok' : 'pending'} glyph={s.review.outcome === 'accepted' ? '✓' : '↩'} words={verdict} />{s.changed_since_sent ? <Chip tone="change" glyph="Δ" words="Changed since" /> : null}</p> : null}
      {waits ? <p className={MUTED}>{waits}</p> : null}
      {stuck ? <p className={MUTED} data-testid="source-review-blocked">{SOURCE_WORDS[stuck]}</p> : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {canSend && !stuck ? <button type="button" className={SECONDARY} aria-haspopup="dialog" onClick={() => { setSent(null); setOpen(true); }} data-testid="source-review-send">{s?.case ? 'Send again' : query.kind === 'shortlist' ? 'Send for review' : 'Ask a co-founder first'}</button> : null}
        {uid ? <Link className={`${LINK} inline-flex min-h-[44px] items-center text-[12.5px] sm:min-h-[32px]`} to={caseHref(uid)} data-testid="source-review-open">Open the review case</Link> : null}
      </div>
      {open ? <SendSheet query={query} files={files} title={title} onClose={() => setOpen(false)} onSent={(done) => { setOpen(false); setSent(done); load(); }} /> : null}
    </div>
  );
}
