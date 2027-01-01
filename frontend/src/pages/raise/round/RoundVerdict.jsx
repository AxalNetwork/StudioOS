import { useId, useRef, useState } from 'react';
import Sheet from '../../../ui/Sheet.jsx';
import { BTN, BTN_GHOST, FIELD, MUTED } from '../useoffunds/UseOfFundsParts';
import { BOX, BlockNote, Chip, ErrorLine, H2, INK, Missing, WhyButton } from './RoundParts.jsx';
import { Footer, useSend } from './RoundGapSheets.jsx';
import { REVISION_CHIP, dayText, issuedWords, keyKeeper, packetNote, personName, replaceWhy, sentWords, verdictWords, viewRows } from './roundReviewModel.js';

/**
 * D10647 part 5 (#10647): sending a revision to a named reviewer, the reviewer's decision, and the investor view
 * (RRV-06, RRV-P6). The figures shown are the ones frozen when the revision was sent, not today's: a decision is about
 * those. The investor view keeps its own until the owner replaces it with a later accepted revision.
 */
const P = `m-0 text-[12.5px] ${INK}`, NOTE = `m-0 text-[12.5px] ${MUTED}`;

/** Who reviews it. One possible person is chosen already; nobody at all says why. */
export function ReviewerField({ reviewers, value, onChange, disabled = false }) {
  if (reviewers.state === 'unreadable') return <BlockNote block={reviewers} testId="rrv-reviewers-unread" />;
  if (!reviewers.items.length) return <p className={NOTE} data-testid="rrv-no-reviewer">{reviewers.reason}</p>;
  return (
    <label className={`flex max-w-[420px] flex-col gap-1 text-[12.5px] font-bold ${INK}`}>Reviewer
      <select className={FIELD} value={value ?? ''} disabled={disabled} onChange={(e) => onChange(Number(e.target.value) || null)} data-testid="rrv-reviewer">
        <option value="">Choose who reviews it</option>{reviewers.items.map((p) => <option key={p.user_id} value={p.user_id}>{personName(p)}</option>)}</select></label>
  );
}
export const onlyReviewer = (reviewers) => (reviewers.items?.length === 1 ? reviewers.items[0].user_id : null);
/** Why nothing can be sent yet, or null. */
export const reviewerWhy = (reviewers, who) => (reviewers.state === 'unreadable' || !reviewers.items.length ? reviewers.reason : who ? null : 'Choose who reviews it.');

export function SendSheet({ review, onClose, onSent }) {
  const [{ latest: r, view }] = useState(() => ({ latest: review.latest, view: review.view }));
  const [who, setWho] = useState(() => onlyReviewer(r.reviewers));
  const send = useSend(), person = r.reviewers.items?.find((p) => p.user_id === who);
  const go = () => send.run(() => review.client.review(review.projectId, r.uid, { state: 'in_review', reviewer_user_id: who, expected_seq: r.review.seq }), (out) => onSent(sentWords(r.revision, person, out.told, view)));
  return (
    <Sheet title={`Send r${r.revision} for review`} sub={`The reviewer accepts, returns or declines exactly this version. ${issuedWords(view)}`} onClose={onClose} width={520} phone="full" testId="rrv-send-sheet"
      footer={<Footer send={send} onClose={onClose} onGo={go} why={reviewerWhy(r.reviewers, who)} cta={person ? `Send r${r.revision} to ${personName(person)}` : `Send r${r.revision}`} testId="rrv-send-go" />}>
      <div className="flex flex-col gap-3 px-5 py-4">
        <ReviewerField reviewers={r.reviewers} value={who} onChange={(id) => { setWho(id); send.setError(''); }} disabled={send.busy} />
        <p className={P} data-testid="rrv-send-packet">{packetNote({ after: r.ownership.after?.figures ?? null, missing: r.ownership.after?.missing ?? [], gaps: { open: (r.gaps.items ?? []).filter((g) => g.state !== 'done') } }) || 'Its figures are definitive and no readiness gap is open.'}</p>
        <p className={NOTE}>The figures are copied as they are now. If the cap table or the plan changes before the reviewer accepts, it has to be sent again. The reviewer is told in StudioOS. Nothing is sent to an investor.</p>
      </div>
    </Sheet>
  );
}

/** One version's figures. With `was`, a figure that differs reads "a → b", and says so to a screen reader. */
function ViewFacts({ packet, was, testId }) {
  return (
    <dl className="m-0 flex flex-col" data-testid={testId}>{viewRows(packet, was).map((x) => (
      <div key={x.key} className="flex flex-wrap justify-between gap-x-3 border-t border-axal-hairline py-1.5 text-[12.5px] first:border-0 dark:border-gray-800">
        <dt className={MUTED}>{x.label}</dt>
        <dd className={`m-0 text-right font-mono tabular-nums ${INK} ${x.changed ? 'font-bold' : ''}`}>{x.changed ? <><span className="sr-only">Changed from </span><span className={`font-normal ${MUTED}`}>{x.from ?? 'Not recorded'}</span><span aria-hidden="true"> → </span><span className="sr-only"> to </span></> : null}{x.value ?? <Missing />}</dd>
      </div>))}</dl>
  );
}

/** RRV-06: the investor view, the revision with its reviewer, and what is blocked meanwhile. */
export function ReviewCards({ review, off, onSaid, onEdit }) {
  const { view, latest: r } = review, issued = view.issued, sent = !!r.review.uid && ['in_review', 'accepted', 'returned', 'declined'].includes(r.state);
  if (issued.state === 'none' && !sent) return null;
  const has = issued.state === 'issued', current = has && issued.uid === r.uid;
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="rrv-verdict">
      <div className={`grid min-w-0 grid-cols-1 items-stretch gap-4 ${sent && issued.state !== 'none' ? 'xl:grid-cols-2' : ''}`}>
        {issued.state === 'none' ? null : (
          <section className={BOX} aria-labelledby="rrv-issued-h" data-testid="rrv-investor-view">
            <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="rrv-issued-h" className={H2}>The investor view{has ? ` · r${issued.revision}` : ''}</h2>{has ? <Chip chip={['●', `Issued ${dayText(issued.issued_at)}`, 'green']} /> : null}</div>
            {!has ? <BlockNote block={issued} testId="rrv-issued-unread" /> : issued.packet ? <ViewFacts packet={issued.packet} testId="rrv-issued-facts" /> : <BlockNote block={{ state: 'unreadable', reason: issued.packet_reason }} />}
            {has ? <p className={NOTE}>Accepted by {personName(issued.review.reviewer)} on {dayText(issued.review.verdict?.at)}. It stays exactly as issued until a later revision is accepted and replaces it.</p> : null}
          </section>
        )}
        {sent ? <SentCard review={review} was={has ? issued.packet : null} onSaid={onSaid} /> : null}
      </div>
      {current ? null : <Actions review={review} off={off} onSaid={onSaid} onEdit={onEdit} />}
    </div>
  );
}

const TITLE = { in_review: 'Waiting for review', accepted: 'Accepted', returned: 'Returned', declined: 'Declined' };
function SentCard({ review, was, onSaid }) {
  const r = review.latest, q = r.review;
  return (
    <section className={BOX} aria-labelledby="rrv-sent-h" data-testid="rrv-sent">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="rrv-sent-h" className={H2}>{q.mine ? 'Your review' : TITLE[r.state]} · r{r.revision}</h2><Chip chip={REVISION_CHIP[r.state]} /></div>
      {q.packet ? <ViewFacts packet={q.packet} was={was} testId="rrv-sent-facts" /> : <BlockNote block={{ state: 'unreadable', reason: 'What the reviewer was sent could not be read.' }} testId="rrv-packet-unread" />}
      {q.packet && packetNote(q.packet) ? <p className={P} data-testid="rrv-packet-note"><span aria-hidden="true">≈ </span>{packetNote(q.packet)}</p> : null}
      {q.packet?.gaps.open.length ? <ul className={`m-0 flex list-disc flex-col gap-0.5 pl-5 text-[12.5px] ${INK}`} aria-label="Readiness gaps open when it was sent" data-testid="rrv-packet-gaps">{q.packet.gaps.open.map((g, i) => <li key={i}>{g.label}<span className={MUTED}> · holds up {g.holds_up}</span></li>)}</ul> : null}
      {q.verdict ? <p className={P} data-testid="rrv-verdict-said"><b>{verdictWords(q)}</b> on {dayText(q.verdict.at)}{q.verdict.reason ? <>: <span className="whitespace-pre-wrap break-words">{q.verdict.reason}</span></> : '.'}</p>
        : q.mine ? null : <p className={NOTE} data-testid="rrv-waiting">Sent to {personName(q.reviewer)} on {dayText(q.at)}. They accept, return or decline exactly this version.</p>}
      {q.moved ? <p className="m-0 rounded-[10px] border border-amber-500 bg-amber-50 px-3 py-2.5 text-[12.5px] text-axal-ink dark:bg-amber-500/10 dark:text-gray-100" data-testid="rrv-moved">The cap table or the plan changed since r{r.revision} was sent, so the figures above are not today’s. It cannot be {r.state === 'accepted' ? 'issued' : 'accepted'} on them. Send it for review again.</p> : null}
      {q.mine ? <Decide review={review} onSaid={onSaid} /> : null}
    </section>
  );
}

const CHOICES = [['accepted', 'Accept'], ['returned', 'Return for changes'], ['declined', 'Decline']];
/** The verdict no longer applies to what is on the page, so the page is read again and says so. */
const OVER = ['revision_superseded', 'request_withdrawn', 'verdict_given', 'packet_changed'];
function Decide({ review, onSaid }) {
  const [{ latest: r }] = useState(() => ({ latest: review.latest }));
  const [verdict, setVerdict] = useState(null), [reason, setReason] = useState('');
  const send = useSend(), key = useRef(null), hint = useId();
  key.current ??= keyKeeper();
  const needs = verdict === 'returned' || verdict === 'declined', body = { verdict, ...(reason.trim() ? { reason: reason.trim() } : {}) };
  const why = !verdict ? 'Choose one first.' : verdict === 'accepted' && review.latest.review.moved ? 'The figures changed since it was sent. Return it, so it can be sent again.' : needs && !reason.trim() ? 'Say why first.' : null;
  const go = () => send.run(async () => {
    try { return await review.client.verdict(review.projectId, r.review.uid, { ...body, request_key: key.current(body) }); } catch (e) { if (OVER.includes(e?.code)) return { over: e.message }; throw e; }
  }, (out) => { onSaid(out.over ?? `You ${verdict} r${r.revision}.${verdict === 'accepted' ? ' The owner can now make it the investor view.' : ''}`, !!out.over); review.reload(); });
  return (
    <div className="flex flex-col gap-2 border-t border-axal-hairline pt-3 dark:border-gray-800" data-testid="rrv-decide">
      <fieldset className="m-0 flex flex-wrap gap-x-5 border-0 p-0" disabled={send.busy}><legend className={`text-[12.5px] font-bold ${INK}`}>Your decision on r{r.revision}</legend>
        {CHOICES.map(([k, label]) => <label key={k} className={`flex min-h-[34px] items-center gap-2 text-[13px] max-md:min-h-[44px] ${INK}`}><input type="radio" name="rrv-verdict" checked={verdict === k} onChange={() => { setVerdict(k); send.setError(''); }} data-testid={`rrv-say-${k}`} />{label}</label>)}</fieldset>
      <label className={`flex flex-col gap-1 text-[12.5px] font-bold ${INK}`}>{needs ? 'Reason' : 'Note, if any'}<textarea className={FIELD} rows={3} maxLength={1000} value={reason} required={needs} disabled={send.busy} aria-describedby={hint} onChange={(e) => setReason(e.target.value)} data-testid="rrv-reason" /></label>
      <p id={hint} className={NOTE}>It is kept with r{r.revision}, and it is not changed later. Everyone who can open this round reads it.</p>
      <div className="flex flex-wrap items-center gap-2"><WhyButton why={why} className={BTN} onClick={() => { if (!send.busy) go(); }} testId="rrv-decide-go">{send.busy ? 'Saving…' : verdict ? `${{ accepted: 'Accept', returned: 'Return', declined: 'Decline' }[verdict]} r${r.revision}` : 'Save the decision'}</WhyButton></div>
      <ErrorLine testId="rrv-decide-error">{send.error}</ErrorLine>
    </div>
  );
}

/** Replacing the investor view, which only an accepted revision can do, and changing the terms, which withdraws a request. */
function Actions({ review, off, onSaid, onEdit }) {
  const { view, latest: r } = review, send = useSend(), has = view.issued.state === 'issued', blocked = replaceWhy(view);
  const go = () => send.run(() => review.client.issue(review.projectId, r.uid, { review_uid: r.review.uid }),
    () => { onSaid(`r${r.revision} is the investor view now${has ? `, in place of r${view.issued.revision}` : ''}. Nobody was sent anything.`); review.reload(); });
  return (
    <section className={BOX} aria-labelledby="rrv-act-h" data-testid="rrv-actions">
      <h2 id="rrv-act-h" className={H2}>{blocked ? `What waits for r${r.revision} to be accepted` : `r${r.revision} is accepted`}</h2>
      <div className="flex flex-wrap items-center gap-2"><WhyButton why={off || blocked} className={BTN} onClick={() => { if (!send.busy) go(); }} testId="rrv-replace">{send.busy ? 'Saving…' : has ? `Replace the investor view with r${r.revision}` : `Make r${r.revision} the investor view`}</WhyButton></div>
      <ErrorLine testId="rrv-replace-error">{send.error}</ErrorLine>
      <div className="flex flex-wrap items-center gap-2 border-t border-axal-hairline pt-2.5 dark:border-gray-800"><WhyButton why={off} showWhy={false} className={BTN_GHOST} onClick={onEdit} testId="rrv-change-sent">Change r{r.revision}’s terms</WhyButton>
        <span className={NOTE}>It makes r{r.revision + 1}{r.state === 'in_review' ? ` and withdraws this request: ${personName(r.review.reviewer)}’s decision can only be about the version they saw` : r.state === 'accepted' ? `, and r${r.revision} can no longer be issued` : ''}.</span></div>
    </section>
  );
}
