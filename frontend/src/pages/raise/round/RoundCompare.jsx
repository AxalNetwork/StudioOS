import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { BTN, BTN_GHOST, FIELD, LINK, MUTED, Skeleton, useRead } from '../useoffunds/UseOfFundsParts';
import { BOX, Chip, ErrorLine, INK, Missing, NUM, TD, TH, WhyButton } from './RoundParts.jsx';
import { useSend } from './RoundGapSheets.jsx';
import { ReviewerField, onlyReviewer, reviewerWhy } from './RoundVerdict.jsx';
import { compareRows, compareSides, keyKeeper, selectPlan, sentWords } from './roundReviewModel.js';

/**
 * D10647 part 4 (#10647): two of the round's revisions or saved cap-table scenarios beside today (RRV-03, RRV-P3), and
 * one of them sent for review. Every figure and difference is the Worker's; a side with a missing term has none.
 */
export function RoundPage({ title, sub, back, children, testId }) {
  const heading = useRef(null);
  useEffect(() => { heading.current?.focus?.(); }, []);
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid={testId}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0"><h2 ref={heading} tabIndex={-1} className={`m-0 text-[20px] font-extrabold tracking-tight outline-none ${INK}`}>{title}</h2><p className={`m-0 text-[12.5px] ${MUTED}`}>{sub}</p></div>
        <button type="button" className={BTN_GHOST} onClick={back} data-testid="rrv-back">Back to the war-room</button>
      </div>
      {children}
    </div>
  );
}

/** The two columns of figures the Worker compared, with today where it was asked for. Phone draws one block per side. */
export function CompareTable({ rows, heads, phone, caption, testId }) {
  if (phone) return (
    <div className="flex flex-col gap-3" data-testid={testId}>{heads.map((h, i) => (
      <section key={i} aria-label={h} className="rounded-lg border border-axal-hairline px-3 py-2 dark:border-gray-800"><h3 className={`m-0 pb-1 text-[13px] font-extrabold ${INK}`}>{h}</h3><dl className="m-0 flex flex-col">
        {rows.map((r) => <div key={r.key} className="flex justify-between gap-3 border-t border-axal-hairline py-1.5 text-[12.5px] dark:border-gray-800"><dt className={MUTED}>{r.label}</dt><dd className={`m-0 ${r.words ? 'min-w-0 text-right' : NUM} ${INK}`}>{r.cells[i] ?? <Missing />}</dd></div>)}</dl></section>
    ))}</div>
  );
  return (
    <div className="overflow-x-auto"><table className="w-full border-collapse" data-testid={testId}><caption className="sr-only">{caption}</caption>
      <thead><tr><th scope="col" className={TH}>Term or result</th>{heads.map((h, i) => <th key={i} scope="col" className={`${TH} text-right`}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r) => <tr key={r.key} data-testid={`${testId}-${r.key}`}><th scope="row" className={`${TD} text-left font-semibold`}>{r.label}</th>{r.cells.map((c, i) => <td key={i} className={`${TD} ${r.words ? 'text-right' : NUM}`}>{c ?? <Missing />}</td>)}</tr>)}</tbody></table></div>
  );
}

/** Why a side has no figure, and where each missing term is recorded. */
export function SideMissing({ side, name = side.name, query, onTerms }) {
  if (side.figures) return null;
  return (
    <div className="flex items-start gap-2.5 rounded-[10px] border border-amber-500 bg-amber-50 px-3 py-2.5 dark:bg-amber-500/10" data-testid={`rrv-missing-${side.ref}`}>
      <Chip chip={['≈', 'Not definitive', 'double']} />
      <div className={`min-w-0 text-[12.5px] ${INK}`}><p className="m-0"><b>{name}</b> has no dilution figure. {side.missing.length ? 'It waits for:' : side.reason}</p>
        {side.missing.length ? <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">{side.missing.map((m) => (
          <li key={`${m.instrument_uid} ${m.term} ${m.state}`}>{m.name ? <b>{m.name}: </b> : null}{m.sentence}{' '}
            {!m.instrument_uid ? null : onTerms ? <button type="button" className={`${LINK} min-h-[24px] border-0 bg-transparent p-0 max-md:min-h-[44px]`} onClick={() => onTerms(m.instrument_uid)}>Open its terms</button>
              : <Link className={LINK} to={`/raise/cap-table/instrument/${encodeURIComponent(m.instrument_uid)}${query}`}>Open {m.name || 'the instrument'}</Link>}</li>
        ))}</ul> : null}</div>
    </div>
  );
}

export function CompareView({ review, query, phone, onBack, onTerms, onHistory, first = null }) {
  const { view, latest: r } = review;
  const sides = compareSides(view);
  const [a, setA] = useState(first || `revision:${r.uid}`);
  const [b, setB] = useState(() => (first ? `revision:${r.uid}` : (sides.find((s) => s.kind === 'scenario') || sides.find((s) => s.ref !== `revision:${r.uid}`))?.ref || ''));
  const [pick, setPick] = useState(null);
  const read = useRead(async () => ({ a, b, r: r.uid, out: await review.client.compare(review.projectId, a, b) }), a && b && a !== b ? `rrv-compare:${review.projectId}:${r.uid}:${a}:${b}` : null);
  // An answer about another pair is never drawn under this one.
  const out = read.data && read.data.a === a && read.data.b === b && read.data.r === r.uid ? read.data.out : null;
  const off = view.viewer.owner ? null : view.viewer.reason;
  const choose = (label, value, set, testId) => (
    <label className={`flex min-w-0 flex-1 flex-col gap-1 text-[12.5px] font-bold ${INK}`}>{label}<select className={FIELD} value={value} onChange={(e) => { set(e.target.value); setPick(null); }} data-testid={testId}>
      {value ? null : <option value="">Choose one</option>}{sides.map((s) => <option key={s.ref} value={s.ref}>{s.label}</option>)}</select></label>
  );
  return (
    <RoundPage title="Compare two scenarios" sub="Both start from today’s cap table. Nothing changes until you send one for review." back={onBack} testId="rrv-compare">
      <section className={BOX} aria-label="What to compare">
        <div className="flex flex-wrap gap-3">{choose('First', a, setA, 'rrv-side-a')}{choose('Second', b, setB, 'rrv-side-b')}</div>
        {view.scenarios.state !== 'ok' ? <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="rrv-scenarios-unread">{view.scenarios.reason} Only this round’s revisions are listed.</p>
          : view.scenarios.items.length ? null : <p className={`m-0 text-[12.5px] ${MUTED}`}>No cap-table scenario is saved for this venture yet. <Link className={LINK} to={`/raise/cap-table/scenarios${query}`}>Make one</Link></p>}
        {view.scenarios.more ? <p className={`m-0 text-[12.5px] ${MUTED}`}>Only the 50 scenarios changed last are listed.</p> : null}
      </section>
      <section className={BOX} aria-label="The comparison" aria-busy={read.status === 'loading'}>
        {!b ? <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="rrv-compare-none">There is nothing to compare r{r.revision} with yet.</p> : a === b ? <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="rrv-compare-same">Choose two different ones.</p>
          : read.status === 'unreadable' ? <div role="alert" className="flex flex-wrap items-center gap-2" data-testid="rrv-compare-error"><span className={`text-[12.5px] ${INK}`}>The two could not be compared just now. This is not a claim about either one.</span><button type="button" className={BTN_GHOST} onClick={read.reload} data-testid="rrv-compare-retry">Try again</button></div>
            : !out ? <Skeleton lines={6} testId="rrv-compare-loading" /> : (
              <>
                <CompareTable rows={compareRows(out, view.round)} heads={['Today, on record', out.a.name, out.b.name, 'Difference']} phone={phone} caption={`Today, ${out.a.name}, ${out.b.name} and the difference`} testId="rrv-compare-table" />
                {out.today.figures ? null : <p className={`m-0 text-[12.5px] ${MUTED}`}>Today: {out.today.reason}</p>}
                {out.difference ? null : <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="rrv-no-difference">{out.difference_reason}</p>}
                <SideMissing side={out.a} query={query} onTerms={onTerms} /><SideMissing side={out.b} query={query} onTerms={onTerms} />
                <Select key={`${a} ${b}`} {...{ review, out, pick, setPick, off, onBack }} />
              </>
            )}
      </section>
      <div className="flex flex-wrap items-center gap-2"><button type="button" className={BTN_GHOST} onClick={onHistory} data-testid="rrv-open-history">Return to an earlier revision instead</button></div>
    </RoundPage>
  );
}

/** Pick one side and send it for review. A scenario or an earlier revision is saved as the next revision first. */
function Select({ review, out, pick, setPick, off, onBack }) {
  const { latest: r, view } = review;
  const send = useSend(), key = useRef(null), saved = useRef(null);
  key.current ??= keyKeeper();
  const side = pick === 'a' ? out.a : pick === 'b' ? out.b : null;
  const plan = side ? selectPlan(side, r, view, out.currency) : null;
  const [who, setWho] = useState(() => onlyReviewer(r.reviewers));
  const why = off || (!side ? 'Choose which one to send.' : plan.why || reviewerWhy(r.reviewers, who));
  const go = () => send.run(async () => {
    const s = saved.current ?? await plan.save(review.client, review.projectId, { expected_revision: r.revision, request_key: key.current([pick, side.ref, plan.body]) });
    // Kept, so a second press after a failed request asks for the review and does not save again.
    saved.current = s;
    const sent = await review.client.review(review.projectId, s.uid, { state: 'in_review', reviewer_user_id: who, expected_seq: s.uid === r.uid ? r.review.seq : 0 });
    return { ...s, told: sent.told };
  }, (s) => onBack(`${s.revision === r.revision ? '' : `r${s.revision} is saved from ${side.name}. `}${sentWords(s.revision, r.reviewers.items.find((p) => p.user_id === who), s.told, view)}`, true));
  return (
    <div className="flex flex-col gap-2 border-t border-axal-hairline pt-3 dark:border-gray-800">
      <fieldset className="m-0 flex flex-wrap gap-x-5 border-0 p-0" disabled={send.busy || !!saved.current}><legend className={`text-[12.5px] font-bold ${INK}`}>Select one for review</legend>
        {[['a', out.a], ['b', out.b]].map(([k, s]) => <label key={k} className={`flex min-h-[34px] items-center gap-2 text-[13px] max-md:min-h-[44px] ${INK}`}><input type="radio" name="rrv-pick" checked={pick === k} onChange={() => { setPick(k); send.setError(''); }} data-testid={`rrv-pick-${k}`} />{s.name}</label>)}</fieldset>
      {plan && !plan.why ? <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="rrv-pick-note">{plan.note}</p> : null}
      {plan?.differs ? <p className={`m-0 rounded-[10px] border border-amber-500 bg-amber-50 px-3 py-2.5 text-[12.5px] dark:bg-amber-500/10 ${INK}`} data-testid="rrv-pick-differs">{plan.differs}</p> : null}
      {side && !plan.why && !off ? <ReviewerField reviewers={r.reviewers} value={who} onChange={(id) => { setWho(id); send.setError(''); }} disabled={send.busy} /> : null}
      <div className="flex flex-wrap items-center gap-2"><WhyButton why={why} className={BTN} onClick={() => { if (!send.busy) go(); }} testId="rrv-send-pick">{send.busy ? 'Saving…' : plan?.cta || 'Send for review'}</WhyButton></div>
      <ErrorLine testId="rrv-send-pick-error">{send.error && saved.current ? `r${saved.current.revision} is saved, but it was not sent for review. ${send.error}` : send.error}</ErrorLine>
    </div>
  );
}
