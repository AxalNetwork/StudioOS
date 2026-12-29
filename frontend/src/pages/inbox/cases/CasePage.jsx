/**
 * D10633 (#10633, canvas NRD-02, NRD-03 and NRD-05) — one review case, opened from a notification or from the list.
 *
 * - The page always shows the current case. A link to an earlier revision adds what changed since; it never acts on it.
 * - A decision is sent with its own request id, kept until it is answered, so Send again can never count twice.
 * - Opening the case records the read. If that fails, the case and its actions stay as they were.
 * - A newer revision found while reading turns the actions off until its changes are shown. A typed reason is kept.
 * - A check that finds the case decided or moved settles a write whose answer was lost: the page never says both.
 * - Escape, and every way back, returns to the same row of the list.
 */
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { reviewCasesApi } from '../../../lib/api/reviewCases.js';
import Sheet from '../../../ui/Sheet.jsx';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth.js';
import { CARD, FOCUS, H2, MUTED, PRIMARY, SECONDARY } from '../../research/study/StudyParts.jsx';
import { ActionButton, BODY, Changes, Chip, EYEBROW, FiveRecords, LINK, Loading, Notice, PRESSED, WholeList } from './CaseParts.jsx';
import { ReassignSheet, ReturnSheet } from './CaseSheets.jsx';
import { requestId, useAlive, useCheck, useLoad } from './caseHooks.js';
import { CHANGE_WORDS, CLOSED_WORDS, KIND_WORDS, NOUN, blockOf, blockedWords, caseCode, caseHref, caseView, changeHow, confirmedWhen, dayWords, decisionWords, dueOf, effectSentence, failureOf, zonedClock, listHref, movedOn, movedWords, recordChips, reminderWords, settled, waitingWords, waitsOn, when, zoneOf } from './caseRead.js';

const H1 = `break-words text-[22px] font-extrabold tracking-tight text-axal-ink dark:text-white ${FOCUS}`;
const SMALL = '(max-width: 639px)';

function Crumb({ back, c }) {
  return (
    <nav aria-label="Breadcrumb" className={`${MUTED} flex flex-wrap items-center gap-x-1.5 break-words`}>
      <Link to={back} className={`${LINK} inline-flex min-h-[44px] min-w-[44px] items-center sm:min-h-0 sm:min-w-0`}>Inbox</Link>
      {c ? <><span aria-hidden="true">›</span><span>{c.venture.name || 'Unnamed venture'}</span><span aria-hidden="true">›</span><b aria-current="page" className="min-w-0 break-words">{KIND_WORDS[c.kind]} · {c.title}</b></> : null}
    </nav>
  );
}

/** One heading, one sentence and the way back. Access that ended names nothing about the case. */
function Stopped({ headRef, title, children, back, testid }) {
  return (
    <section className={`${CARD} max-w-[620px] items-start`} data-testid={testid}>
      <Chip tone="gone" glyph="⊘" words="No access" />
      <h1 ref={headRef} tabIndex={-1} className={`text-[18px] font-extrabold text-axal-ink dark:text-white ${FOCUS}`}>{title}</h1>
      <p className={BODY}>{children}</p>
      <Link className={PRIMARY} to={back}>Back to the inbox</Link>
    </section>
  );
}

const Line = ({ name, children }) => <><dt className={MUTED}>{name}</dt><dd className="min-w-0 break-words text-[12.5px] font-semibold text-axal-ink dark:text-gray-100">{children}</dd></>;
/** Who holds the case, and what comes next. */
function Responsibility({ c, zone }) {
  const done = settled(c), due = when(c.due_at, zone);
  const on = waitsOn(c), waits = on ? (on.you ? 'You' : on.name || 'Not recorded') : null;
  return (
    <section className={CARD} aria-labelledby="case-who-h" data-testid="case-responsibility">
      <h2 id="case-who-h" className={H2}>{done ? 'What happens next' : 'Responsibility'}</h2>
      <dl className="grid grid-cols-[118px_minmax(0,1fr)] gap-x-2.5 gap-y-1.5">
        <Line name="Assigned to">{c.records.assigned.you && c.as === 'reviewer' ? 'You' : c.reviewer_name || c.records.assigned.name || 'Not recorded'}{when(c.records.assigned.at, zone) ? `, ${zonedClock(c.records.assigned.at, zone).day}` : ''}</Line>
        <Line name="Sent by">{c.as === 'sender' ? 'You' : c.sender_name || 'Not recorded'}</Line>
        <Line name="Waiting next">{done ? (c.records.effect.state === 'failed' ? waitingWords(c, zone).who : waits ? `${waits}, now` : c.records.effect.state === 'confirmed' ? 'Nobody' : c.waiting_next || 'Nobody') : c.waiting_next || 'Nobody'}</Line>
        <Line name="Due">{due ?? 'Not recorded'}</Line>
        <Line name={c.as === 'reviewer' ? 'Reminders to you' : 'Reminders'}>{reminderWords(c, zone)}</Line>
        {c.correlation_id ? <Line name="Correlation ID"><span className="break-all font-mono text-[12px]">{c.correlation_id}</span></Line> : null}
      </dl>
      {done && c.records.effect.state !== 'confirmed' ? <p className={MUTED}>If the result is not confirmed, the case shows it here and in the inbox, with Retry.</p> : null}
    </section>
  );
}

/** NRD-05 section 3: read, decision and result as three questions. */
function ThreeQuestions({ c, zone }) {
  const chips = recordChips(c, zone, { at: true }), you = c.as === 'reviewer';
  const result = c.records.effect.state;
  const line = (name, chip) => <div className="flex flex-wrap items-center justify-between gap-2"><dt className={BODY}>{name}</dt><dd><Chip {...chip} /></dd></div>;
  const part = (title, body, note) => <div className="flex flex-col gap-2 border-t border-axal-hairline pt-3 first:border-t-0 first:pt-0 dark:border-gray-700"><h2 className="text-[13px] font-extrabold text-axal-ink dark:text-white">{title}</h2><dl className="flex flex-col gap-2">{body}</dl>{note ? <p className={MUTED}>{note}</p> : null}</div>;
  return (
    <section className={CARD} aria-label="Read, decision and result" data-testid="case-records">
      {part(you ? 'Did you see it?' : 'Did they see it?', <>{line('Delivered', chips.delivered)}{line('Read', chips.read)}{line('Assigned', chips.assigned)}</>)}
      {part(you ? 'What did you decide?' : 'What did they decide?', line('Decision', { ...chips.decided, words: `${c.decision.kind === 'accept' ? 'Accepted' : 'Returned'} r${c.decision.revision}${when(c.decision.at, zone) ? ` · ${when(c.decision.at, zone)}` : ''}` }))}
      {part('Did it take effect?', line('Result', chips.effect), result === 'confirmed' ? null : `${confirmedWhen(c)} The decision stays recorded either way.`)}
      <p className={MUTED}>Each line is its own record. Read does not mean decided, and decided does not mean it took effect.</p>
    </section>
  );
}

function Case({ c, rev, back, headRef, put, state, startWhole, drafts }) {
  const id = useId();
  const navigate = useNavigate();
  const small = usePhoneWidth(SMALL);
  const phone = usePhoneWidth();
  const zone = zoneOf(c.time_zone);
  const [whole, setWhole] = useState(startWhole || !c.change);
  const [sheet, setSheet] = useState(null);
  const [busy, setBusy] = useState(null);
  const [problem, setProblem] = useState(null);
  const [note, setNote] = useState(null);
  const [newer, setNewer] = useState(false);
  const [unread, setUnread] = useState(false);
  const [said, setSaid] = useState('');
  const [how] = useState(() => changeHow(c, { rev, state, readBefore: c.records.read.revision }));
  const [now, setNow] = useState(() => Date.now());
  const alive = useAlive();
  const pending = useRef(null), writing = useRef(false), writes = useRef(0), marked = useRef(null), goTo = useRef(null);
  const alert = useRef(null), outcome = useRef(null);
  // A check answers after the page has drawn again, so it asks what is on screen then.
  const drawn = useRef({});
  drawn.current = { sheet, problem };
  const reviewer = c.as === 'reviewer', former = c.as === 'former', done = settled(c) && !former;
  const due = dueOf(c, now, zone);

  useEffect(() => {
    const node = { alert, outcome, head: headRef }[goTo.current]?.current;
    if (node) { goTo.current = null; node.focus?.(); }
  });

  // Said once the live region is on the page: on a phone it is inside the case's sheet, the only part that is read out.
  useEffect(() => { if (c.change && c.as !== 'former') setSaid(`This case changed since revision ${c.change.from}. You are seeing revision ${c.revision}.`); }, []);

  /** What a check found settles a write whose answer was lost, and closes a sheet that has nothing left to do. */
  const settle = (v) => {
    if (!((settled(v) && !settled(c)) || v.as !== c.as || v.assignment_uid !== c.assignment_uid || v.records.effect.state !== c.records.effect.state)) return;
    const sent = pending.current?.body ?? null, d = v.decision;
    pending.current = null;
    const own = Boolean(d?.by_you) && (!sent || (d.kind === sent.kind && (d.reason ?? null) === (sent.reason ?? null)));
    if (own) delete drafts.current[c.uid];
    // Its notice or sheet goes away, so its focus moves to what replaced it.
    if (drawn.current.sheet || ['lost', 'recorded', 'refused'].includes(drawn.current.problem?.kind)) goTo.current = settled(v) && v.as !== 'former' ? 'outcome' : 'head';
    setProblem((p) => (p?.kind === 'raced' ? p : p?.kind === 'lost' && p.write === 'decision' && v.as !== 'former' && settled(v) && !own ? { kind: 'raced', write: p.write, decision: d } : null));
    setSheet(null);
  };
  /** The current case again, without clearing the page. A write that started meanwhile wins. */
  const check = async ({ force = false } = {}) => {
    if (writing.current) return;
    const at = writes.current;
    let next;
    try { next = { status: 'ok', value: await reviewCasesApi.openReviewCase(c.uid, rev) }; } catch (error) { next = { status: 'failed', error }; }
    if (!alive.current || at !== writes.current) return;
    const view = caseView(next);
    setNow(Date.now());
    if (view.state === 'unavailable') { if (force) put(next); return; }
    if (view.state === 'value' && view.value.revision > c.revision && view.value.as !== 'former') { setNewer(true); return; }
    if (view.state === 'value') settle(view.value);
    put(next);
  };
  useCheck(check, c.records.effect.state === 'pending' ? 10_000 : 60_000, true);

  // What changed under the reader is said once, in words.
  const before = useRef({ effect: c.records.effect.state, as: c.as });
  useEffect(() => {
    const was = before.current;
    before.current = { effect: c.records.effect.state, as: c.as };
    if (was.effect === 'pending' && ['confirmed', 'failed'].includes(c.records.effect.state)) setSaid(effectSentence(c));
    if (was.as === 'reviewer' && c.as === 'former') { setSheet(null); setSaid('This case was reassigned. You are no longer the reviewer.'); }
  }, [c]);

  // Opening a revision records the read, once. It never changes the case.
  useEffect(() => {
    if (!reviewer || marked.current === c.revision || c.records.read.revision === c.revision) return;
    marked.current = c.revision;
    reviewCasesApi.readReviewCase(c.uid, { revision: c.revision }).then((answer) => {
      if (!alive.current) return;
      if (!answer?.read) { setUnread(true); return; }
      put((r) => (r.status === 'ok' && r.value.case.uid === c.uid ? { ...r, value: { ...r.value, case: { ...r.value.case, records: { ...r.value.case.records, read: { state: 'done', at: answer.read.at, revision: answer.read.revision } } } } } : r));
    }).catch((error) => { if (!alive.current) return; if (failureOf(error).kind === 'reload') check({ force: true }); else setUnread(true); });
  }, [c.uid, c.revision, reviewer]);

  /** One write at a time. `take` draws the answer; `fail` says what a refusal means here. */
  const write = async (kind, call, take, words) => {
    if (writing.current) return;
    writing.current = true; writes.current += 1; setBusy(kind); setProblem(null); setNote(null);
    try {
      const answer = await call();
      if (!alive.current) return;
      // Recorded, and the Worker could not read the case back. It is never sent again; the case is asked for instead.
      if (answer?.recorded === true) {
        pending.current = null; if (words?.reason) delete drafts.current[c.uid];
        setSheet(null); setProblem({ kind: 'recorded', write: kind }); goTo.current = 'alert';
        writing.current = false; check(); return;
      }
      if (caseView({ status: 'ok', value: answer }).state !== 'value') throw Object.assign(new Error('unreadable answer'), { status: 502 });
      put({ status: 'ok', value: { case: answer.case } });
      setSheet(null); take(answer.case);
    } catch (error) {
      if (!alive.current) return;
      const failure = failureOf(error);
      if (failure.kind !== 'lost') pending.current = null;
      if (failure.kind === 'reload') { setSheet(null); goTo.current = 'head'; writing.current = false; await check({ force: true }); return; }
      if (failure.kind !== 'refused' && failure.kind !== 'lost') setSheet(null);
      if (failure.kind === 'stale') setNewer(true);
      if (error?.code === 'case_changed') { writing.current = false; check(); }
      setProblem({ ...failure, write: kind, words });
      goTo.current = 'alert';
    } finally { writing.current = false; if (alive.current) setBusy(null); }
  };
  const decide = (words) => {
    // The same words keep their request id until they are answered; other words are another request.
    const body = { revision: c.revision, reason: null, ...words }, text = JSON.stringify(body);
    if (pending.current?.text !== text) pending.current = { text, body: { ...body, request_id: requestId() } };
    write('decision', () => reviewCasesApi.decideReviewCase(c.uid, pending.current.body), (next) => {
      pending.current = null; delete drafts.current[c.uid]; goTo.current = 'outcome';
      setSaid(`Decision recorded. ${effectSentence(next)}`);
    }, words);
  };
  const reassign = (person) => write('reassign', () => reviewCasesApi.reassignReviewCase(c.uid, { reviewer_user_id: person.user_id, expected_assignment: c.assignment_uid }), () => {
    goTo.current = 'outcome'; setNote(`Reassigned to ${person.name}.`); setSaid(`Reassigned to ${person.name}.`);
  });
  const retry = () => write('effect', () => reviewCasesApi.retryReviewCaseEffect(c.uid, { decision: c.decision.uid }), (next) => { goTo.current = 'outcome'; setSaid(effectSentence(next)); });
  const discard = () => { pending.current = null; setProblem(null); setSheet(null); goTo.current = 'head'; check(); };
  const showNew = () => navigate(caseHref(c.uid, c.revision), { replace: true, state: { ...state, fresh: true } });
  const goBack = () => navigate(back);

  useEffect(() => {
    if (typeof document === 'undefined' || (small && reviewer && !done)) return undefined; // the sheet has its own Escape
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.target?.closest?.('input,textarea,select,[role="dialog"],[role="menu"]')) return;
      if (typeof document.querySelector === 'function' && document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault(); goBack();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const d = c.decision;
  const failure = problem ? (
    <Notice ref={alert} tabIndex={-1} tone={['raced', 'recorded'].includes(problem.kind) ? 'change' : 'bad'} glyph="!" role="alert" data-testid={`case-${problem.kind}`}
      {...(problem.kind === 'lost' ? { title: 'Not sent, as far as we can tell.', actions: problem.write === 'decision' && !sheet ? <><button type="button" className={PRIMARY} onClick={() => decide(problem.words)} data-testid="case-send-again">Send again</button><button type="button" className={SECONDARY} onClick={discard}>Discard</button></> : null }
        : problem.kind === 'recorded' ? { title: problem.write === 'decision' ? 'Your decision is recorded.' : 'The change is recorded.', actions: newer ? null : <button type="button" className={SECONDARY} onClick={() => check({ force: true })}>Show the case again</button> }
        : problem.kind === 'raced' ? { title: `${problem.decision?.by_you ? 'You' : problem.decision?.by_name || 'Someone else'} decided first${when(problem.decision?.at, zone) ? `, at ${zonedClock(problem.decision.at, zone).time}` : ''}.`, actions: done ? null : <button type="button" className={SECONDARY} onClick={() => { setProblem(null); goTo.current = 'outcome'; check({ force: true }); }}>{problem.decision?.by_you ? 'See your decision' : 'See their decision'}</button> }
          : problem.kind === 'stale' ? { title: 'Not applied.', actions: <button type="button" className={SECONDARY} onClick={showNew}>Show the new changes</button> } : { title: problem.write === 'effect' ? 'Still not applied.' : 'Not recorded.' })}>
      {problem.kind === 'lost' ? (problem.write === 'decision' && sheet ? 'No record of your decision came back. Your words are still here. Send them from here again. One decision is kept for each revision, so it can never count twice.' : problem.write === 'decision' ? 'No record of your decision came back, and the case still shows as waiting on you. Sending again uses the same reference, so it can never count twice.' : 'No answer came back. Nothing on this page has changed. You can try again.')
        : problem.kind === 'recorded' ? 'This page could not show it yet. Nothing has to be sent again.'
        : problem.kind === 'raced' ? `${problem.decision ? `The decision, ${problem.decision.kind === 'return' ? 'Return' : 'Accept'}, was accepted. ` : ''}This one was not applied, so nothing changed twice.`
          : problem.kind === 'stale' ? `Revision ${problem.latest ?? 'a newer one'} was sent before your decision arrived. Nothing was recorded on it.` : problem.message}
    </Notice>
  ) : null;

  const block = (action) => (problem?.kind === 'recorded' ? 'recorded_unseen' : null) ?? blockOf(action, problem?.kind === 'raced' ? { ...c, actions: { accept: 'already_decided', return: 'already_decided', reassign: 'already_decided' }, decision: problem.decision ?? c.decision } : c, newer);
  const reasons = [];
  const action = (key, words, onClick, primary = false) => {
    const code = block(key), text = code ? blockedWords(code, problem?.kind === 'raced' ? { ...c, decision: problem.decision ?? c.decision } : c) : null;
    if (text && !reasons.some((r) => r.text === text)) reasons.push({ text, id: `${id}-w${reasons.length}` });
    return <ActionButton key={key} primary={primary} block={text} describedBy={reasons.find((r) => r.text === text)?.id} busy={Boolean(busy)} onClick={onClick} data-testid={`case-${key}`} className={small ? `flex-1 ${primary ? 'basis-full' : ''}` : ''}>{words}</ActionButton>;
  };
  const open = (which) => () => { setProblem(null); setSheet(which); };
  const buttons = [
    ...(reviewer || former ? [action('accept', busy === 'decision' && !sheet ? 'Sending…' : former ? 'Decide' : `Decide · accept ${small ? 'r' : 'revision '}${c.revision}`, () => decide({ kind: 'accept' }), true), action('return', 'Return', open('return'))] : []),
    ...(former ? [] : [action('reassign', 'Reassign', open('reassign'))]),
  ];
  const actions = (
    <div className="flex flex-col gap-2.5" data-testid="case-actions">
      <div className="flex flex-wrap items-center gap-2">{buttons}</div>
      {reasons.map((r) => <p key={r.id} id={r.id} className={MUTED}>{r.text}</p>)}
      {reviewer && !done && !(block('accept') && block('return')) ? <p className={MUTED}>Your decision is bound to revision {c.revision}. If it changes again before you send, nothing is applied and you see the new changes.</p> : null}
    </div>
  );

  const list = c.change && !whole ? <Changes c={c} phone={phone} /> : <WholeList items={c.items} />;
  const heading = c.change && !whole ? `What changed · r${c.change.from} to r${c.change.to}` : `${done ? 'What was reviewed' : c.as === 'sender' ? 'What you sent' : 'What you are reviewing'} · r${c.revision}`;
  const toggle = c.change ? <button type="button" className={`${SECONDARY} ${PRESSED}`} aria-pressed={whole} onClick={() => setWhole((w) => !w)} data-testid="case-whole">Show the whole {NOUN[c.kind]}</button> : null;
  const count = c.change ? c.change.added.length + c.change.removed.length + c.change.changed.length : 0;

  const notices = (
    <>
      {newer && problem?.kind !== 'stale' ? <Notice tone="change" role="status" title={done ? 'A newer revision was sent.' : 'A newer revision was sent while you were reading.'} data-testid="case-newer" actions={<button type="button" className={SECONDARY} onClick={showNew}>Show the new changes</button>}>{done ? `This page still shows revision ${c.revision}, which is decided.` : 'The actions are off until you have seen what changed.'}</Notice> : null}
      {c.change && !done && !small ? <Notice tone="change" role="status" title={how === 'notified' ? 'This changed after the notification was sent.' : `This changed since revision ${c.change.from}.`} data-testid="case-changed">{how === 'notified' ? `The notification pointed at revision ${c.change.from}. ` : ''}You are {reviewer ? 'reviewing' : 'seeing'} the current revision, {c.revision}.{whole ? '' : ` ${count === 1 ? 'The one change is' : `The ${count} changes are`} shown first below.`}</Notice> : null}
      {c.closed && !done ? <Notice title="This case is closed." data-testid="case-closed">{CLOSED_WORDS[c.closed] ?? ''} No decision can be recorded on it.</Notice> : null}
      {!done && c.records.delivered.state === 'failed' ? <Notice tone="bad" title="Delivery failed." data-testid="case-undelivered">The case has not moved. Only a decision moves it.</Notice> : null}
      {unread ? <Notice role="status" title="Not recorded as read." data-testid="case-unread">The case has not changed.</Notice> : null}
      {note && !done ? <Notice ref={outcome} tabIndex={-1} tone="good" role="status" title={note} data-testid="case-note">{c.as === 'former' ? 'You can no longer act on it.' : ''}</Notice> : null}
      {done ? (
        <Notice ref={outcome} tabIndex={-1} tone={c.records.effect.state === 'failed' ? 'bad' : 'good'} role={c.records.effect.state === 'failed' ? 'alert' : 'status'} data-testid="case-outcome"
          title={`${d.by_you ? `Decision recorded: ${decisionWords(d)}` : `${d.by_name || 'The reviewer'} ${decisionWords(d)}`}.`}
          actions={c.records.effect.state === 'failed' ? <ActionButton block={c.actions.retry_effect ? blockedWords(c.actions.retry_effect, c) : null} describedBy={`${id}-retry`} busy={Boolean(busy)} onClick={retry} data-testid="case-retry">{busy === 'effect' ? 'Trying…' : 'Retry'}</ActionButton> : null}>
          {when(d.at, zone) ? `${when(d.at, zone)}. ` : ''}{effectSentence(c)}{c.actions.retry_effect && c.records.effect.state === 'failed' ? <span id={`${id}-retry`}> {blockedWords(c.actions.retry_effect, c)}</span> : null}
        </Notice>
      ) : null}
      {sheet ? null : failure}
    </>
  );
  const reason = d?.reason ? (
    <section className={CARD} aria-labelledby="case-reason-h" data-testid="case-decision-reason">
      <h2 id="case-reason-h" className={H2}>{d.by_you ? 'Your reason' : `${d.by_name || 'The reviewer'}’s reason`} · r{d.revision}</h2>
      <p className={`whitespace-pre-wrap break-words ${BODY}`}>{d.reason}</p>
      {c.as === 'sender' && d.kind === 'return' ? <p className={MUTED}>{c.kind === 'shortlist' ? 'Correct the shortlist on the study’s Overview, then send it for review again.' : 'Choose another file on the data room’s Requests tab, then ask again.'}</p> : null}
    </section>
  ) : null;
  const intro = former ? `This case was reassigned${c.reassigned?.name ? ` to ${c.reassigned.name}` : ''}${zonedClock(c.reassigned?.at, zone) ? ` on ${zonedClock(c.reassigned.at, zone).day}` : ''}. Your old notification no longer acts on it.`
    : done ? (d.by_you ? `You decided once. ${c.records.effect.state === 'confirmed' ? `The ${NOUN[c.kind]} is back with ${c.sender_name || 'the sender'}.` : c.records.effect.state === 'failed' ? `It has not reached ${c.sender_name || 'the sender'}.` : `The ${NOUN[c.kind]} is on its way back to ${c.sender_name || 'the sender'}.`}` : `The ${NOUN[c.kind]} was decided once for this revision.`)
      : reviewer ? `Sent by ${c.sender_name || 'the sender'} for your review. You decide once; the ${NOUN[c.kind]} then goes back to ${c.sender_name || 'the sender'}.` : `You sent it to ${c.reviewer_name || 'a reviewer'} for review.`;
  const sheets = (
    <>
      {sheet === 'return' ? <ReturnSheet c={c} busy={busy === 'decision'} failed={failure} draft={drafts.current[c.uid] ?? ''} onDraft={(text) => { drafts.current[c.uid] = text; }} onSend={(text) => decide({ kind: 'return', reason: text })} onClose={() => { setSheet(null); setProblem(null); }} /> : null}
      {sheet === 'reassign' ? <ReassignSheet c={c} busy={busy === 'reassign'} failed={failure} onSend={reassign} onClose={() => { setSheet(null); setProblem(null); }} /> : null}
    </>
  );
  const live = <p role="status" aria-live="polite" className="sr-only" data-testid="case-said">{said}</p>;
  const dueChip = done ? <Chip tone="ok" glyph="✓" words={`Decided${when(d.at, zone) ? ` · ${when(d.at, zone)}` : ''}`} />
    : former ? <Chip tone="gone" glyph="⊘" words={`Reassigned${c.reassigned?.name ? ` to ${c.reassigned.name}` : ''}`} />
      : due.bucket === 'none' ? <Chip tone="unrecorded" glyph="–" words="Due time not recorded" /> : <Chip tone={due.bucket === 'overdue' ? 'bad' : due.bucket === 'today' ? 'pending' : 'none'} glyph={due.bucket === 'overdue' ? '!' : '◷'} words={due.bucket === 'overdue' || due.bucket === 'today' ? `${due.label} · due ${due.at}` : `Due ${due.at}`} />;
  const origin = c.from_follow_up_on ? <p className={MUTED}>From a meeting follow-up on {dayWords(c.from_follow_up_on)}.</p> : null;

  // NRD-05 section 2: on a phone, a case still to decide is one full-height sheet with its actions at the foot.
  if (small && reviewer && !done) {
    return (
      <>
        <h1 ref={headRef} tabIndex={-1} className={H1}>{c.title}</h1>
        <Sheet label={`${KIND_WORDS[c.kind]} · ${c.title}`} onClose={goBack} testId="case-sheet" footer={actions}>
          {live}
          <header className="sticky top-0 z-10 flex min-h-[52px] items-center gap-1 border-b border-axal-hairline bg-white px-1 dark:border-gray-800 dark:bg-gray-950">
            <button type="button" onClick={goBack} aria-label="Back to the inbox" className={`inline-flex h-11 w-11 shrink-0 items-center justify-center text-[20px] font-extrabold text-axal-ink dark:text-gray-100 ${FOCUS}`}>‹</button>
            <h2 className={`min-w-0 break-words ${H2}`}>{heading}</h2>
          </header>
          <div className="flex flex-col gap-2.5 px-4 py-3.5">
            <p className={BODY}><b>{c.title}</b><span className={`block ${MUTED}`}>{KIND_WORDS[c.kind]} · {c.venture.name || 'Unnamed venture'} · from {c.sender_name || 'the sender'}</span></p>
            <span>{dueChip}</span>
            {notices}
            {c.change ? <p className={MUTED}>{CHANGE_WORDS[how]} r{c.change.from}. You are reviewing the current r{c.revision}.</p> : null}
            {origin}{list}{toggle ? <div>{toggle}</div> : null}
            <Responsibility c={c} zone={zone} />
            <FiveRecords c={c} />
            {reason}
          </div>
        </Sheet>
        {sheets}
      </>
    );
  }
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-5 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1"><span className={EYEBROW}>Review case · {caseCode(c.uid)}</span><h1 ref={headRef} tabIndex={-1} className={H1}>{c.title}</h1><p className={MUTED}>{intro}</p>{origin}</div>
        {dueChip}
      </div>
      {live}
      {notices}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          {former ? (
            <section className={CARD} aria-label="Your part in this case" data-testid="case-former">
              <span className="flex flex-wrap gap-1.5">{['assigned', 'read', 'decided'].map((k) => <Chip key={k} {...recordChips(c, zone)[k]} />)}</span>
              {actions}
              <Link className={`${SECONDARY} self-start`} to={back}>Back to the inbox</Link>
            </section>
          ) : null}
          {done ? (small ? <ThreeQuestions c={c} zone={zone} /> : (
            <FiveRecords c={c} strip>
              <p className={MUTED}>{c.records.effect.state === 'confirmed' ? 'Deciding and taking effect are two records. Both are done.' : c.records.effect.state === 'failed' ? 'Deciding and taking effect are two records. Retry applies the same decision again.' : `${confirmedWhen(c)} If it fails, it reads Not applied, with Retry. The decision stays recorded.`}</p>
              <div className="flex flex-col gap-2.5 border-t border-axal-hairline pt-3 dark:border-gray-700"><Link className={`${PRIMARY} self-start`} to={back}>Back to the inbox, same place</Link>{reviewer ? actions : null}</div>
            </FiveRecords>
          )) : null}
          {reason}
          {former ? null : (
            <section className="overflow-hidden rounded-xl border border-axal-hairline bg-white dark:border-gray-700 dark:bg-gray-900" aria-labelledby="case-what-h" data-testid="case-what">
              <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"><h2 id="case-what-h" className={H2}>{heading}</h2>{toggle}</header>
              <div className={phone && c.change && !whole ? 'px-4 pb-4' : ''}>{list}</div>
              {done ? null : <footer className="border-t border-axal-hairline px-4 py-3.5 dark:border-gray-700">{actions}</footer>}
            </section>
          )}
        </div>
        {former ? null : (
          <div className="flex min-w-0 flex-col gap-4">
            <Responsibility c={c} zone={zone} />
            {done ? null : <FiveRecords c={c} />}
            {reviewer && !done ? <Notice>Return sends the case back to {c.sender_name || 'the sender'} with a reason, and keeps everything else. Reassign hands it to another reviewer who may see it. Your notification then stops offering actions.</Notice> : null}
          </div>
        )}
      </div>
      {small && done ? <Link className={`${SECONDARY} w-full`} to={back}>Back to the inbox, same place</Link> : null}
      {sheets}
    </>
  );
}

/** `drafts` holds each case's typed reason. The inbox passes its own, so one outlives a move to the next revision. */
export default function CasePage({ uid, rev, drafts }) {
  const own = useRef({});
  const { state, key } = useLocation();
  const [read, load, put] = useLoad(useCallback(() => reviewCasesApi.openReviewCase(uid, rev), [uid, rev]));
  const back = listHref(state?.from ?? 'mine', uid, state?.show ?? []);
  const head = useRef(null);
  const last = useRef(null), again = useRef(false);
  const [through, setThrough] = useState(state?.from || state?.fresh ? 'changes' : null);
  const shown = caseView(read);
  // Decided once, from the first answer: a case that moves on while it is open stays open.
  const moved = useRef(null);
  if (shown.state === 'value' && moved.current === null) moved.current = !through && movedOn(shown.value, rev);
  const stopped = moved.current === true && !through && shown.state === 'value';
  const at = shown.state === 'value' ? (stopped ? 'moved' : 'case') : shown.state;
  // Each page of this address starts at its heading: the case, a refusal, and Try again. A page the browser itself
  // just loaded already starts at the top, so its first draw moves no focus.
  useEffect(() => { if (at !== 'loading' && last.current !== at) { const first = last.current === null && key === 'default' && !again.current; last.current = at; if (!first && !(typeof document !== 'undefined' && typeof document.querySelector === 'function' && document.querySelector('[data-testid="case-sheet"]'))) head.current?.focus?.(); } });

  let body;
  if (shown.state === 'loading') body = <><h1 className="sr-only">Review case</h1><Loading testid="case-loading">Loading the case…</Loading></>;
  else if (shown.state === 'ended') body = <Stopped headRef={head} back={listHref('mine')} testid="case-ended" title="You no longer have access to this case.">Its notification offers no actions. Ask the person who sent it if you should still review it.</Stopped>;
  else if (shown.state === 'gone') body = <Stopped headRef={head} back={listHref('mine')} testid="case-gone" title="No case is shared with you here.">Cases that name you are listed in your inbox.</Stopped>;
  else if (shown.state === 'unavailable') {
    body = <><h1 ref={head} tabIndex={-1} className={H1}>Review case</h1><Notice tone="bad" role="alert" title="This case could not be read." data-testid="case-unavailable" actions={<button type="button" className={SECONDARY} onClick={() => { again.current = true; last.current = null; load(); }}><span aria-hidden="true">↻&nbsp;</span>Try again</button>}>That is not a sign that it is closed or decided.</Notice></>;
  } else if (stopped) {
    const c = shown.value;
    body = (
      <section className={`${CARD} max-w-[720px]`} data-testid="case-moved">
        <h1 ref={head} tabIndex={-1} className={`break-words text-[17px] font-extrabold text-axal-ink dark:text-white ${FOCUS}`}>{KIND_WORDS[c.kind]} · {c.title}</h1>
        <Notice tone="change" role="status" title="The case has moved on since this link was made.">{movedWords(c, rev)}</Notice>
        <div className="flex flex-wrap gap-2"><button type="button" className={PRIMARY} onClick={() => setThrough('whole')}>Open the current case</button>{c.change ? <button type="button" className={SECONDARY} onClick={() => setThrough('changes')}>What changed since r{c.change.from}</button> : null}</div>
      </section>
    );
  } else body = <Case key={shown.value.revision} c={shown.value} rev={rev} back={back} headRef={head} put={put} state={state} startWhole={through === 'whole'} drafts={drafts ?? own} />;
  return <div className="mx-auto flex w-full max-w-[1240px] flex-col gap-3.5 pb-4" data-testid="case-page"><Crumb back={back} c={shown.state === 'value' ? shown.value : null} />{body}</div>;
}
