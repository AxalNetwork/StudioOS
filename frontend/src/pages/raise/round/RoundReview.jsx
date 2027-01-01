import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../../lib/api';
import { roundRevisionsApi } from '../../../lib/api/roundRevisions.js';
import { formatMicro } from '../../../lib/money.js';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth.js';
import { StateChip } from '../../../ui/Honesty.jsx';
import { BTN, BTN_GHOST, EYEBROW, LINK, MONO, MUTED, Skeleton, useRead } from '../useoffunds/UseOfFundsParts';
import { BOX, BlockNote, Chip, ErrorLine, H2, INK, Missing, NUM, TD, TH, WhyButton } from './RoundParts.jsx';
import { GoalSheet } from './RoundGoalSheet.jsx';
import { ReadinessList } from './RoundReadiness.jsx';
import { CompareView } from './RoundCompare.jsx';
import { HistoryView } from './RoundHistory.jsx';
import { TermsSheet } from './RoundTermsSheet.jsx';
import { useSend } from './RoundGapSheets.jsx';
import { ReviewCards, SendSheet } from './RoundVerdict.jsx';
import { GAP_CHIP, REVISION_CHIP, amount, changedWords, count, dayText, gapState, openOf, ownerWords, ownershipRows, percent, periodText, personName, plural, roundName, sendBlock, useRows, verdictWords } from './roundReviewModel.js';

/**
 * D10647 part 3 (#10647): the round review on the Raise war-room (RRV-01, RRV-P1) and its readiness checklist
 * (RRV-02, RRV-P2). Part 4 adds the pages beside it: compare, history and an instrument's terms. Part 5 adds the reviewer's decision and the investor view (`RoundVerdict.jsx`). All of it is over `/api/round-revisions`. A price, pool or any other term changes by saving the next revision;
 * nothing here edits one. Each card carries its own state, so one failed read leaves the others standing.
 */
export function useRoundReview(projectId, client = roundRevisionsApi) {
  const read = useRead(async () => ({ projectId, view: await client.overview(projectId) }), projectId ? `round:${projectId}` : null);
  // The answer to another venture's question is never drawn under this one.
  const view = read.data && read.data.projectId === projectId && Array.isArray(read.data.view?.revisions) && read.data.view.viewer ? read.data.view : null;
  return { projectId, client, view, status: read.status === 'ready' && !view ? 'unreadable' : read.status, code: read.code, reload: read.reload, latest: view?.latest || null };
}
const REFUSED = ['project_not_found', 'founders_only', 'support_session_refused'];

export function RoundReview({ review, query = '', page = null, onPage, settings = null, rounds = api }) {
  const phone = usePhoneWidth();
  const [goal, setGoal] = useState(false);
  const [said, setSaid] = useState(null);
  const [terms, setTerms] = useState(null);
  const [first, setFirst] = useState(null);
  const [sending, setSending] = useState(false);
  const { view, status, latest } = review;
  if (!view) return <Whole review={review} status={status} />;
  const saved = (text) => { setGoal(false); setSaid({ text }); review.reload(); };
  const off = view.viewer.owner ? null : view.viewer.reason;
  const sheet = goal ? <GoalSheet review={review} rounds={rounds} settings={settings} onClose={() => setGoal(false)} onSaved={saved} /> : null;
  const status_ = <p role="status" className={`m-0 text-[12.5px] font-semibold empty:hidden ${said?.refused ? 'text-red-700 dark:text-red-300' : 'text-emerald-700 dark:text-emerald-300'}`} data-testid="rrv-said">{said?.text || ''}</p>;
  if (!latest) {
    return (
      <section className={BOX} data-testid="rrv-empty" aria-label="Round review">
        <h2 className={H2}>{view.round ? `${roundName(view.round)}: no revision yet` : 'No round recorded yet'}</h2>
        <p className={`m-0 text-[12.5px] ${MUTED}`}>Set a target, period and currency to start r1. Nothing here is shown to an investor.</p>
        <div className="flex flex-wrap items-center gap-2"><WhyButton why={off} className={BTN} onClick={() => setGoal(true)} testId="rrv-start">Set a funding goal</WhyButton></div>
        {status_}{sheet}
      </section>
    );
  }
  const go = (to) => { setFirst(null); setSaid(null); onPage(to); };
  // A page that saved something goes back to the war-room, which says what was saved and reads the round again.
  const back = (text, reread = false) => { onPage(null); setSaid(typeof text === 'string' ? { text } : null); if (reread === true) review.reload(); };
  const termsSheet = terms ? <TermsSheet key={terms} review={review} uid={terms} query={query} onClose={() => setTerms(null)} onSaved={(text) => { setTerms(null); setSaid({ text }); review.reload(); }} /> : null;
  if (page === 'readiness') return <ReadinessList review={review} query={query} phone={phone} onBack={() => back()} />;
  if (page === 'history') return <HistoryView review={review} phone={phone} onBack={back} onCompare={(ref) => { setFirst(ref); onPage('compare'); }} />;
  if (page === 'compare') return <>{status_}<CompareView review={review} query={query} phone={phone} first={first} onBack={back} onTerms={setTerms} onHistory={() => go('history')} />{termsSheet}</>;
  const onReadiness = () => go('readiness');
  const p = { r: latest, view, query, off, phone };
  const say = (text, refused = false) => setSaid({ text, refused });
  const send = <SendForReview r={latest} review={review} off={off} onSaid={say} onSend={() => setSending(true)} />;
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="rrv-review">
      <RevisionBar {...p} onPage={go} send={phone ? null : send} />
      {status_}
      <ReviewCards key={latest.review.uid || latest.uid} review={review} off={off} onSaid={say} onEdit={() => setGoal(true)} />
      <Goal {...p} onEdit={() => setGoal(true)} onReadiness={onReadiness} />
      <div className="grid min-w-0 grid-cols-1 items-stretch gap-4 xl:grid-cols-2"><Cash {...p} /><Ownership {...p} onTerms={setTerms} /></div>
      <MoneyIn {...p} />
      <ReadinessCard {...p} onReadiness={onReadiness} />
      {phone ? <div className="sticky bottom-2 z-10 flex flex-col gap-1.5 rounded-xl border border-axal-hairline bg-white p-2.5 shadow-md dark:border-gray-700 dark:bg-gray-950" data-testid="rrv-foot">{send}</div> : null}
      {sheet}{termsSheet}{sending ? <SendSheet review={review} onClose={() => setSending(false)} onSent={(text) => { setSending(false); say(text); review.reload(); }} /> : null}
    </div>
  );
}

/** Loading keeps the shape, a refusal says so, and a failed read is never "no round". */
function Whole({ review, status }) {
  if (status === 'loading' && !review.code) return <div role="status" aria-label="Loading the round"><Skeleton lines={5} testId="rrv-loading" /></div>;
  const refused = REFUSED.includes(review.code);
  return (
    <section className={BOX} role="alert" data-testid={refused ? 'rrv-refused' : 'rrv-unavailable'}>
      <StateChip kind={refused ? 'refused' : 'unavailable'} className="w-fit" />
      <p className={`m-0 text-[12.5px] ${INK}`}>{refused ? 'You don’t have access to this venture’s round. The read was refused. That is not a claim that nothing is recorded.'
        : 'The round’s revisions could not be read just now. This is not a claim that there are none.'}</p>
      {refused ? null : <button type="button" className={`${BTN_GHOST} w-fit`} onClick={review.reload} disabled={status === 'loading'} data-testid="rrv-retry">{status === 'loading' ? 'Reading again…' : 'Retry'}</button>}
    </section>
  );
}

/** Send the latest revision to a reviewer, or withdraw that request: one button, in the bar or at the phone's foot. */
function SendForReview({ r, review, off, onSaid, onSend }) {
  const send = useSend(), asked = r.state === 'in_review';
  const withdraw = () => send.run(() => review.client.review(review.projectId, r.uid, { state: 'withdrawn', expected_seq: r.review.seq }), () => { onSaid(`The review request for r${r.revision} is withdrawn.`); review.reload(); });
  // A round with nobody else on it says so here, beside the button, before anything is opened.
  const why = asked ? null : sendBlock(r) || (r.reviewers.state === 'ok' && r.reviewers.items.length ? null : r.reviewers.reason);
  return (
    <>
      <WhyButton why={off || why} showWhy={!off} className={asked ? BTN_GHOST : BTN} onClick={() => { if (!send.busy) (asked ? withdraw : onSend)(); }} testId="rrv-send">{send.busy ? 'Saving…' : asked ? 'Withdraw the request' : `Send r${r.revision} for review`}</WhyButton>
      <ErrorLine testId="rrv-send-error">{send.error}</ErrorLine>
    </>
  );
}

function RevisionBar({ r, view, onPage, off, send }) {
  const why = changedWords(r, view.revisions[1]), q = r.review;
  const sentTo = r.state === 'in_review' ? ` · sent to ${personName(q.reviewer)} for review on ${dayText(q.at)}` : ['accepted', 'returned', 'declined'].includes(r.state) ? ` · ${verdictWords(q)} on ${dayText(q.verdict.at)}` : '';
  return (
    <section aria-label="Round revision" className="flex flex-col gap-2 rounded-xl border border-violet-200 bg-violet-50 px-4 py-3 dark:border-violet-800 dark:bg-violet-950/40" data-testid="rrv-bar">
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
        <Chip chip={REVISION_CHIP[r.state] || REVISION_CHIP.draft} testId="rrv-state" />
        <p className={`m-0 min-w-[220px] flex-1 text-[13px] ${INK}`}><b>{roundName(view.round)} · revision r{r.revision}</b> <span className={MUTED}>· made {dayText(r.made_at)} by {personName(r.made_by)}{why ? ` ${why}` : ''}{sentTo}</span></p>
        <button type="button" className={BTN_GHOST} onClick={() => onPage('history')} data-testid="rrv-history-open">History</button>
        <button type="button" className={BTN_GHOST} onClick={() => onPage('compare')} data-testid="rrv-compare-open">Compare scenarios</button>
        {send}
      </div>
      <p className={`m-0 text-[12px] ${MUTED}`} data-testid="rrv-issued">{view.issued.reason}{off ? ` ${off}` : ''}</p>
    </section>
  );
}

function Fact({ label, value, note, testId, big = true }) {
  return (
    <div className="flex min-w-0 flex-col gap-[3px]" data-testid={testId}>
      <dt className={EYEBROW}>{label}</dt>
      <dd className={`m-0 ${INK} ${MONO} font-bold ${big ? 'text-[22px] max-md:text-[17px]' : 'text-[15px] leading-[1.9] max-md:text-[13px]'}`}>{value ?? <Missing />}</dd>
      {note ? <dd className={`m-0 text-[12px] ${MUTED}`}>{note}</dd> : null}
    </div>
  );
}

function Goal({ r, off, onEdit, onReadiness }) {
  const t = r.terms;
  if (!t) return <section className={BOX} data-testid="rrv-goal"><h2 className={H2}>Funding goal · r{r.revision}</h2><BlockNote block={{ state: 'unreadable', reason: r.terms_reason }} /></section>;
  const months = r.uses.horizon_months;
  return (
    <section className={BOX} aria-labelledby="rrv-goal-h" data-testid="rrv-goal">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="rrv-goal-h" className={H2}>Funding goal · r{r.revision}</h2>
        <WhyButton why={off} showWhy={false} onClick={onEdit} testId="rrv-edit">Change the terms</WhyButton>
      </div>
      <dl className="m-0 grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <Fact label="Target" value={amount(t.target_minor, t.currency)} note={`${t.currency} · one currency per round`} testId="rrv-target" />
        <Fact label="Raise period" big={false} value={periodText(t)} note={t.close_on ? `Close by ${dayText(t.close_on)}` : 'Close date not recorded'} testId="rrv-period" />
        <Fact label="Cash horizon" value={r.uses.state === 'unreadable' ? <StateChip kind="unavailable" /> : months ? plural(months, 'month') : null} note="From the Use of funds plan" testId="rrv-horizon" />
        <Fact label="Readiness" value={r.gaps.state !== 'ok' ? <StateChip kind="unavailable" /> : r.gaps.items.length ? openOf(r.gaps.items) : <Missing>No gap listed</Missing>}
          note={<button type="button" className={`${LINK} min-h-[24px] border-0 bg-transparent p-0 max-md:min-h-[44px]`} onClick={onReadiness} data-testid="rrv-open-readiness">Open the checklist</button>} testId="rrv-readiness-count" />
      </dl>
      <dl className="m-0 flex flex-wrap gap-x-6 gap-y-1 text-[12.5px]" data-testid="rrv-price">
        <div className="flex items-center gap-1.5"><dt className={MUTED}>Price per share</dt><dd className={`m-0 font-bold ${INK}`}>{t.price_per_share_micros === null ? <Missing /> : formatMicro(t.price_per_share_micros, t.currency)}</dd></div>
        <div className="flex items-center gap-1.5"><dt className={MUTED}>Option pool top-up</dt><dd className={`m-0 font-bold ${INK}`}>{t.pool_top_up_shares === null ? <Missing /> : plural(t.pool_top_up_shares, 'share')}</dd></div>
      </dl>
      {t.milestones.length ? (
        <ol className="m-0 grid list-none grid-cols-1 gap-3 border-t border-axal-hairline p-0 pt-3 md:grid-cols-3 dark:border-gray-800" data-testid="rrv-milestones">
          {t.milestones.map((m, i) => (
            <li key={m.key} className="flex items-start gap-2.5"><span className={`${MONO} text-[12.5px] font-bold ${MUTED}`}>M{i + 1}</span>
              <div className="min-w-0"><b className={`text-[13px] ${INK}`}>{m.label}</b><div className={`text-[12px] ${MUTED}`}>Evidence: {m.evidence || 'not recorded'}{m.due_on ? ` · due ${dayText(m.due_on)}` : ''}</div></div></li>
          ))}
        </ol>
      ) : <p className={`m-0 border-t border-axal-hairline pt-3 text-[12px] dark:border-gray-800 ${MUTED}`}>No milestone is recorded on r{r.revision}.</p>}
      {t.required_evidence.length ? <p className={`m-0 text-[12px] ${MUTED}`} data-testid="rrv-evidence">Required evidence: {t.required_evidence.map((e) => e.label).join(', ')}.</p> : null}
    </section>
  );
}

function Cash({ r, query }) {
  const { cash, uses, terms: t } = r;
  const stale = cash.opening?.stale;
  const rows = uses.state === 'recorded' ? useRows(uses) : [];
  const line = (key, label, value, share, strong = false) => <tr key={key} data-testid={`rrv-cash-${key}`}><td className={`${TD} ${strong ? 'font-extrabold' : ''}`}>{label}</td><td className={`${TD} ${NUM} ${strong ? 'font-extrabold' : ''}`}>{value ?? <Missing />}</td><td className={`${TD} ${NUM} ${MUTED}`}>{share || '–'}</td></tr>;
  return (
    <section className={BOX} aria-labelledby="rrv-cash-h" data-testid="rrv-cash">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="rrv-cash-h" className={H2}>Cash bridge{t ? ` · ${t.currency}` : ''}</h2>
        {stale ? <StateChip kind="stale" age={`balance of ${dayText(cash.opening.as_of)}`} /> : cash.opening ? <span className={`text-[12px] ${MUTED}`}>Balance of {dayText(cash.opening.as_of)}</span> : null}</div>
      {cash.state !== 'recorded' ? <BlockNote block={cash} testId="rrv-cash-none" /> : null}
      {cash.state !== 'recorded' && cash.ledgers?.length ? <ul className={`m-0 list-none p-0 text-[12.5px] ${INK}`}>{cash.ledgers.map((l) => <li key={l.ledger} className="flex justify-between gap-2 py-1"><span>{l.ledger}</span><span className={MONO}>{amount(l.unrestricted_minor, l.currency) ?? 'Not recorded'} · {dayText(l.as_of)}</span></li>)}</ul> : null}
      {uses.state === 'recorded' || !t ? null : <BlockNote block={uses} testId="rrv-uses-none" />}
      {t && (cash.opening || rows.length) ? (
        <table className="w-full border-collapse"><caption className="sr-only">Opening cash, the round’s target and the planned costs</caption>
          <thead><tr><th scope="col" className={TH}>Line</th><th scope="col" className={`${TH} text-right`}>Amount</th><th scope="col" className={`${TH} text-right`}>Share</th></tr></thead>
          <tbody>
            {line('opening', 'Opening cash, unrestricted', cash.opening ? amount(cash.opening.unrestricted_minor, cash.opening.currency) : null)}
            {line('target', '+ Round target', amount(t.target_minor, t.currency))}
            {rows.map((l) => line(l.key, `− ${l.label}`, amount(l.minor, uses.currency), l.share))}
            {cash.after_plan_minor != null ? line('after', '= Cash after the plan', amount(cash.after_plan_minor, t.currency), null, true) : null}
          </tbody></table>
      ) : null}
      {cash.state === 'recorded' && cash.after_plan_reason ? <p className={`m-0 text-[12.5px] ${INK}`} data-testid="rrv-cash-why">No figure after the plan: {cash.after_plan_reason}</p> : null}
      {uses.state === 'recorded' && uses.difference_minor !== 0 ? <p className={`m-0 text-[12.5px] ${INK}`} data-testid="rrv-uses-difference">The planned costs are {amount(Math.abs(uses.difference_minor), t.currency)} {uses.difference_minor > 0 ? 'less' : 'more'} than the target.</p> : null}
      <p className={`m-0 text-[12px] ${MUTED}`}>Indications, unpaid invoices and restricted funds are not cash. <Link className={LINK} to={`/raise/use-of-funds/runway/forecast${query}`}>Open the forecast</Link></p>
    </section>
  );
}

function Ownership({ r, view, query, phone, onTerms }) {
  const o = r.ownership;
  const instrument = (m) => (m.instrument_uid ? `/raise/cap-table/instrument/${encodeURIComponent(m.instrument_uid)}${query}` : null);
  if (o.state !== 'ok') return <section className={BOX} data-testid="rrv-own"><h2 className={H2}>Ownership before and after · r{r.revision}</h2><BlockNote block={o} /></section>;
  const before = o.before.figures, after = o.after.figures;
  const rows = ownershipRows(before, after, view.round);
  const side = (h, reason) => (h ? percent(h.founders.pct) ?? <Missing /> : reason);
  return (
    <section className={BOX} aria-labelledby="rrv-own-h" data-testid="rrv-own">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="rrv-own-h" className={H2}>Ownership before and after · r{r.revision}</h2>
        {after ? null : <Chip chip={['≈', 'Not definitive', 'double']} testId="rrv-own-state" />}</div>
      {phone ? <p className={`m-0 ${MONO} text-[20px] font-bold ${INK}`} data-testid="rrv-founders"><span className={`block font-sans text-[12px] font-normal ${MUTED}`}>Founders, before and after</span>{side(before, <Missing />)}{after ? <> → {side(after)}</> : null}</p> : null}
      {before ? null : <BlockNote block={o.before} testId="rrv-own-today" />}
      {rows.length ? (
        <table className="w-full border-collapse" data-testid="rrv-own-table"><caption className="sr-only">Each holder’s share, fully diluted</caption>
          <thead><tr><th scope="col" className={TH}>Holder, fully diluted</th><th scope="col" className={`${TH} text-right`}>Before</th>{after ? <th scope="col" className={`${TH} text-right`}>After r{r.revision}</th> : null}</tr></thead>
          <tbody>
            <tr data-testid="rrv-own-founders"><td className={`${TD} font-bold`}>Founders together</td><td className={`${TD} ${NUM} font-bold`}>{side(before, '–')}</td>{after ? <td className={`${TD} ${NUM} font-bold`}>{side(after)}</td> : null}</tr>
            {rows.map((x) => <tr key={x.key}><td className={TD}>{x.label}{x.note ? <span className={MUTED}> · {x.note}</span> : null}</td><td className={`${TD} ${NUM}`}>{before ? x.before : '–'}</td>{after ? <td className={`${TD} ${NUM}`}>{x.after}</td> : null}</tr>)}
          </tbody></table>
      ) : null}
      {before && before.founders.pct === null ? <p className={`m-0 text-[12px] ${MUTED}`}>{before.founders.reason}</p> : null}
      {after ? <p className={`m-0 text-[12px] ${MUTED}`}>{plural(after.fully_diluted_shares, 'share')} after the round, {count(after.new_shares)} of them new at {formatMicro(after.price_per_share_micros, o.currency)} a share.</p> : (
        <div className="flex items-start gap-2.5 rounded-[10px] border border-amber-500 bg-amber-50 px-3 py-2.5 dark:bg-amber-500/10" data-testid="rrv-own-missing">
          <span aria-hidden="true" className="font-extrabold text-amber-900 dark:text-amber-200">≈</span>
          <div className={`min-w-0 text-[12.5px] ${INK}`}>
            <p className="m-0">No dilution figure yet. {o.after.missing.length ? 'It waits for:' : o.after.reason}</p>
            {o.after.missing.length ? <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">{o.after.missing.map((m) => (
              <li key={`${m.instrument_uid} ${m.term} ${m.state}`}>{m.name ? <b>{m.name}: </b> : null}{m.sentence} {instrument(m) ? <Link className={`${LINK} max-md:inline-flex max-md:min-h-[44px] max-md:items-center`} to={instrument(m)}>Open {m.name || 'the instrument'}</Link> : null}</li>
            ))}</ul> : null}
          </div>
        </div>
      )}
      {r.instruments.items?.length ? <div className="flex flex-wrap items-center gap-2 border-t border-axal-hairline pt-2.5 text-[12.5px] dark:border-gray-800" data-testid="rrv-instruments"><span className={MUTED}>What is known of each instrument:</span>
        {r.instruments.items.map((i) => <button key={i.instrument_uid} type="button" className={BTN_GHOST} onClick={() => onTerms(i.instrument_uid)} data-testid={`rrv-terms-${i.instrument_uid}`}>{i.blocking.length ? <span aria-hidden="true">≈&nbsp;</span> : null}Terms of {i.name || 'an unnamed holder'}</button>)}</div> : null}
    </section>
  );
}

const TILES = [
  ['indicated', '○', 'Indicated', 'border border-dashed border-gray-400 dark:border-gray-500', 'investor', 'not a commitment'],
  ['signed', '◐', 'Signed', 'border border-gray-900 dark:border-gray-200', 'investor', null],
  ['received', '●', 'Received', 'border-2 border-emerald-600 bg-emerald-50 dark:border-emerald-400 dark:bg-emerald-500/10', 'investor', 'inside Signed'],
  ['withdrawn', '×', 'Withdrawn', 'border border-dotted border-gray-400 dark:border-gray-500', 'commitment', 'counted nowhere'],
];
function Tile({ tile: [key, glyph, word, edge, noun, note], money, currency, reason }) {
  return (
    <div className={`flex min-w-0 flex-col gap-0.5 rounded-[10px] px-3.5 py-3 ${edge}`} data-testid={`rrv-money-${currency}-${key}`}>
      <span className={EYEBROW}><span aria-hidden="true">{glyph}</span> {word}</span>
      {money ? <b className={`${MONO} text-[20px] max-md:text-[16px] ${key === 'withdrawn' && money.minor ? `line-through ${MUTED}` : INK}`}>{money.investors && money.investors === money.amount_not_recorded ? 'Not recorded' : amount(money.minor, currency)}</b> : <StateChip kind={key === 'withdrawn' ? 'unavailable' : 'not_recorded'} label={key === 'withdrawn' ? undefined : 'Not shown'} className="w-fit" />}
      <span className={`text-[12px] ${MUTED}`}>{money ? [plural(money.investors, noun), note, money.latest_on ? `latest ${dayText(money.latest_on)}` : null, money.amount_not_recorded ? `${plural(money.amount_not_recorded, 'amount')} not recorded` : null].filter(Boolean).join(' · ') : reason}</span>
    </div>
  );
}
function MoneyIn({ r, query }) {
  const m = r.commitments, own = r.terms?.currency;
  const list = m.currencies ? [...m.currencies].sort((a, b) => (b.currency === own) - (a.currency === own)) : [];
  return (
    <section className={BOX} aria-labelledby="rrv-money-h" data-testid="rrv-money">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="rrv-money-h" className={H2}>Money in, by state</h2><span className={`text-[12px] ${MUTED}`}>Received counts inside Signed, never on top.</span></div>
      {m.state === 'recorded' ? list.map((c) => (
        <div key={c.currency} className="flex flex-col gap-2" role="group" aria-label={`Money in ${c.currency}`} data-testid={`rrv-money-${c.currency}`}>
          {list.length > 1 || c.currency !== own ? <h3 className={`m-0 text-[13px] font-bold ${INK}`}>{c.currency}{c.currency !== own ? <span className={`font-normal ${MUTED}`}> · kept apart, never converted into {own || 'another currency'}</span> : null}</h3> : null}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{TILES.map((t) => <Tile key={t[0]} tile={t} money={c[t[0]]} currency={c.currency} reason={t[0] === 'received' ? m.received_reason : m.withdrawn_reason} />)}</div>
          {c.signed.from_check_minor ? <p className={`m-0 text-[12px] ${MUTED}`}>{amount(c.signed.from_check_minor, c.currency)} of Signed is the investor’s check size, because the commitment’s own amount is not recorded.</p> : null}
          {c.status_not_recorded.investors ? <p className={`m-0 text-[12px] ${MUTED}`} data-testid={`rrv-money-${c.currency}-nostatus`}>{plural(c.status_not_recorded.investors, 'investor')} with no status recorded, so {c.status_not_recorded.investors === 1 ? 'it is' : 'they are'} not in any of these.</p> : null}
        </div>
      )) : <BlockNote block={m} testId="rrv-money-none" />}
      <p className={`m-0 border-t border-axal-hairline pt-2.5 text-[12px] dark:border-gray-800 ${MUTED}`}>{m.covers ? `${m.covers} ` : ''}<Link className={LINK} to={`/raise/capital-relationships/commitments${query}`}>Open Commitments</Link></p>
    </section>
  );
}

function ReadinessCard({ r, onReadiness, phone }) {
  const g = r.gaps, items = g.items || [];
  const shown = phone ? items.filter((x) => x.state !== 'done').slice(0, 4) : items;
  return (
    <section className={BOX} aria-labelledby="rrv-ready-h" data-testid="rrv-ready">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="rrv-ready-h" className={H2}>Readiness for r{r.revision}{items.length ? ` · ${openOf(items)}` : ''}</h2>
        <button type="button" className={BTN_GHOST} onClick={onReadiness} data-testid="rrv-assign-owners">{items.length ? 'Assign owners' : 'Open the checklist'}</button></div>
      {g.state !== 'ok' ? <BlockNote block={g} /> : !items.length ? <p className={`m-0 text-[12.5px] ${MUTED}`}>No gap is listed for this revision yet. That is not a claim that nothing is missing.</p> : (
        <ul className="m-0 flex list-none flex-col p-0">{shown.map((x) => (
          <li key={x.uid} className="flex flex-wrap items-center justify-between gap-2 border-t border-axal-hairline py-2 text-[13px] first:border-0 dark:border-gray-800">
            <span className={INK}>{x.label}</span><span className={`flex flex-wrap items-center gap-2 text-[12.5px] ${MUTED}`}>{ownerWords(x)}{x.term && x.state !== 'done' ? <b className={INK}><span aria-hidden="true">▲</span> Holds up: {x.holds_up}</b> : null}<Chip chip={GAP_CHIP[gapState(x)]} /></span></li>
        ))}</ul>
      )}
    </section>
  );
}
