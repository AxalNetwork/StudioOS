import React, { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { hqAcceptedWorkApi } from '../../lib/api/hqAcceptedWork.js';
import { reportError } from '../../lib/log';
import { Card, DataState, RailFrame, StateChip, Unreadable, Unrecorded, WorkerRail, usePhoneWidth } from '../../ui';
import { cohortLabel, hrefOf, utcDay } from './acceptedWorkModel.js';
import { Note } from './AcceptedWorkPanels.jsx';
import FollowUpAnswer, { AnswerTag, BUTTON } from './FollowUpAnswer.jsx';
import { VIEWS, byLine, firstDay14, followUpCoverage, inView, nameOf, progressOf, sinceLine, totals, viewOf, windowLine } from './followUpsModel.js';

/**
 * HQ · Analytics · Follow-up answers (D10615 part 5, #10615; canvas HQA-12 to HQA-18): did each founder account come
 * back? A Super Admin asks, and records yes, no or unknown once day 14 has passed.
 *
 * This page names founders and ventures; the Accepted work tab names nobody. Packets sent since day 14 help the Super
 * Admin ask and never choose an answer. A saved answer is never edited: changing it adds a new one.
 */
export const BACK = 'inline-flex min-h-[44px] items-center gap-1 text-[12px] font-semibold text-axal-muted hover:text-axal-ink dark:text-gray-400 dark:hover:text-gray-100 lg:min-h-0';
export const LINK = 'inline-flex min-h-[44px] items-center font-semibold text-axal-violet-deep hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-axal-violet dark:text-violet-300 lg:min-h-0';
const MUTED = 'text-[11.5px] text-axal-muted dark:text-gray-400';
const TH = 'py-1.5 pr-3 text-[11px] font-bold text-axal-muted dark:text-gray-400';

export const Venture = ({ account }) => (account.ventures.length ? account.ventures.join(', ') : <Unrecorded reason="No venture is recorded for this founder." />);

function Asked({ account: a, view, data, onSaved }) {
  if (view === 'early') return <span className={MUTED}>Follow-up starts on {utcDay(a.day14_at)}</span>;
  return <FollowUpAnswer account={a} canRecord={data.can_record} folded={view === 'answered'} nextSnapshot={data.next_snapshot} onSaved={onSaved} />;
}
const SoFar = ({ account: a }) => (
  <><AnswerTag latest={a.latest} />{a.latest && <span className={`block ${MUTED}`}>{utcDay(a.latest.recorded_at)} · {byLine(a.latest)}</span>}</>
);

function CohortCard({ cohort: c, view, data, phone, kept, onSaved }) {
  const rows = c.accounts.filter((a) => inView(a, view, kept));
  if (!rows.length) return null;
  const p = progressOf(c);
  return (
    <Card data-testid="fu-cohort" data-cohort={c.id}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div><h2 className="text-[14px] font-extrabold">{cohortLabel(c)}</h2><p className={MUTED}>{windowLine(c)}</p></div>
        {p.asked > 0 && (p.complete
          ? <span className="text-[12px] font-bold text-emerald-800 dark:text-emerald-300" data-testid="fu-progress"><span aria-hidden="true">✓ </span>Complete · {p.answered} of {p.asked} answered</span>
          : <StateChip kind="partial" label={`${p.answered} of ${p.asked} answered`} data-testid="fu-progress" />)}
      </div>
      {c.closed && view !== 'early' && <Note><b>This window closed on {utcDay(c.window_closes_utc)}.</b> An answer is still taken. It counts from the next snapshot and is listed as a correction against the earlier ones.</Note>}
      {phone ? (
        <ul className="mt-2 divide-y divide-axal-hairline dark:divide-gray-800">
          {rows.map((a) => (
            <li key={a.id} className="space-y-1.5 py-2.5" data-testid="fu-row" data-account={a.id}>
              <div className="flex items-center justify-between gap-2"><Link to={`/admin/analytics/follow-ups/${a.id}`} className={`${LINK} text-[14px]`}>{nameOf(a)}</Link><AnswerTag latest={a.latest} /></div>
              <p className={MUTED}><Venture account={a} /> · day 14 {a.reached ? 'was' : 'is'} {utcDay(a.day14_at)} · {sinceLine(a).replace(/^No/, 'no')}{a.latest ? ` · answered ${utcDay(a.latest.recorded_at)} by ${byLine(a.latest)}` : ''}</p>
              <Asked account={a} view={view} data={data} onSaved={onSaved} />
            </li>
          ))}
        </ul>
      ) : (
        <div className="mt-2 overflow-x-auto" tabIndex={0} role="group" aria-label={`Accounts in ${cohortLabel(c)}`}>
          <table className="w-full text-left text-[12.5px]">
            <caption className="sr-only">Accounts in {cohortLabel(c)}</caption>
            <thead><tr>{['Account', view === 'early' ? 'Reaches day 14' : 'Reached day 14', 'On record since day 14', 'Answer so far', 'Did they come back?'].map((h) => <th key={h} scope="col" className={TH}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-axal-hairline dark:divide-gray-800">
              {rows.map((a) => (
                <tr key={a.id} data-testid="fu-row" data-account={a.id}>
                  <th scope="row" className="py-2.5 pr-3 font-normal"><Link to={`/admin/analytics/follow-ups/${a.id}`} className={LINK}>{nameOf(a)}</Link><span className={`block ${MUTED}`}><Venture account={a} /></span></th>
                  <td className="whitespace-nowrap py-2.5 pr-3 font-mono tabular-nums">{utcDay(a.day14_at)}</td>
                  <td className="py-2.5 pr-3">{a.reached ? sinceLine(a) : 'Not there yet'}</td>
                  <td className="py-2.5 pr-3"><SoFar account={a} /></td>
                  <td className="py-2.5"><Asked account={a} view={view} data={data} onSaved={onSaved} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

const NOTHING = {
  answered: ['No account has a yes or a no yet.', 'An answer appears here once it is saved. Unknown stays under To answer.'],
  early: ['No account is waiting for day 14.', 'A founder account appears here with its first request for review.'],
};
function Empty({ view, cohorts }) {
  const asked = cohorts.some((c) => progressOf(c).asked > 0);
  const first = firstDay14(cohorts);
  if (view === 'open' && asked) return (
    <Card data-testid="fu-complete">
      <p className="text-[14px] font-bold"><span aria-hidden="true">✓ </span>Nothing left to answer</p>
      <p className="my-1 text-[12.5px]">Every account past day 14 has a yes or a no, so Accepted work can show each rate.</p>
      <Link to={hrefOf()} className={BUTTON}>Open Accepted work</Link>
    </Card>
  );
  const [title, line] = NOTHING[view] ?? ['Nobody to ask yet.', first
    ? `The first account reaches day 14 on ${utcDay(first)} and appears here that day. Before day 14 there is no answer to record.`
    : 'No founder has sent a packet for review in the weeks this page lists.'];
  return <Card data-testid="fu-empty"><p className="text-[14px] font-bold"><span aria-hidden="true">∅ </span>{title}</p><p className="mt-1 text-[12.5px] text-axal-muted dark:text-gray-400">{line}</p></Card>;
}

function Tabs({ view, cohorts, phone, onView }) {
  const n = totals(cohorts);
  const words = { open: 'To answer', answered: 'Answered', early: phone ? 'Not yet' : 'Before day 14' };
  const onKeyDown = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = VIEWS[(VIEWS.indexOf(view) + step + VIEWS.length) % VIEWS.length];
    onView(next);
    document.getElementById(`fu-tab-${next}`)?.focus();
  };
  return (
    <div role="tablist" aria-label="Accounts shown" onKeyDown={onKeyDown} className="flex gap-1 border-b border-axal-hairline dark:border-gray-800">
      {VIEWS.map((v) => (
        <button key={v} type="button" role="tab" id={`fu-tab-${v}`} aria-controls="fu-panel" aria-selected={v === view} tabIndex={v === view ? 0 : -1} onClick={() => onView(v)}
          className={`-mb-px min-h-[44px] flex-1 whitespace-nowrap border-b-2 px-2 text-[13px] font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-axal-violet sm:flex-none sm:px-3 ${v === view
            ? 'border-axal-violet text-axal-violet-deep dark:text-violet-300' : 'border-transparent text-axal-muted hover:text-axal-ink dark:text-gray-400 dark:hover:text-gray-100'}`}>
          {words[v]} · {n[v]}
        </button>
      ))}
    </div>
  );
}

/** Loading, refused or unreadable: the same three for the list and for one account. */
export function FollowUpsWait({ state, tries, onRetry }) {
  if (state.kind === 'loading') return <Card aria-busy="true"><p className="mb-2 text-[12.5px] text-axal-muted dark:text-gray-400">Reading the accounts…</p><DataState state="loading" size="block" /></Card>;
  if (state.kind === 'refused') return <DataState state="refused" size="block" reason="Only a Super Admin can open this page, and no account is named to other admins. Ask a Super Admin to record the answer." />;
  return <Unreadable what="The accounts" claim={`This does not mean there are none. Recorded answers are safe.${tries > 1 ? ` Still unreadable after ${tries} tries.` : ''}`} onRetry={onRetry} size="block" />;
}

export function FollowUpList({ data, view, phone, kept = new Set(), message = '', onSaved, onView }) {
  const { cohorts } = data;
  const any = cohorts.some((c) => c.accounts.some((a) => inView(a, view, kept)));
  return (
    <>
      <Tabs view={view} cohorts={cohorts} phone={phone} onView={onView} />
      <div role="status" aria-live="polite">{message && <Note><span aria-hidden="true">✓ </span>{message}</Note>}</div>
      <div id="fu-panel" role="tabpanel" aria-labelledby={`fu-tab-${view}`} className="space-y-3">
        {any ? cohorts.map((c) => <CohortCard key={`${c.id}-${view}`} cohort={c} view={view} data={data} phone={phone} kept={kept} onSaved={onSaved} />) : <Empty view={view} cohorts={cohorts} />}
      </div>
      <Note><b>Your answer is the record.</b> Packets sent since day 14 are shown to help you ask, and never choose an answer. Unknown means you asked and got no clear reply. A saved answer cannot be edited: changing it adds a new one, and the history stays.</Note>
      <p className={MUTED}>This page names accounts. Accepted work never does. Cohorts whose first request is older than 26 weeks are not listed.</p>
    </>
  );
}

/** The state a failed read leaves. */
export const failureOf = (e) => ({ 403: { kind: 'refused' }, 404: { kind: 'missing' } }[Number(e?.status)] ?? { kind: 'failed' });

export function FollowUpsRail({ cohorts }) {
  const coverage = cohorts ? followUpCoverage(cohorts) : [];
  return (
    <WorkerRail workspace="Analytics" role="super_admin" scope="HQ's own deployment" stance="Reads the follow-up counts back" data-testid="hq-follow-ups-rail"
      note="This rail reads back how many accounts are answered. It names no account, and it never records an answer."
      trust="Eadwyn drafts; you send. It never sends a question or records an answer."
      coverage={coverage} coverageNote={coverage.length ? undefined : 'There is no count to read back here.'} />
  );
}

export default function FollowUps() {
  const [params, setParams] = useSearchParams();
  const view = viewOf(params);
  const phone = usePhoneWidth();
  const [state, setState] = useState({ kind: 'loading' });
  const [tries, setTries] = useState(1);
  const [kept, setKept] = useState(() => new Set());
  const [message, setMessage] = useState('');
  const heading = useRef(null);
  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    let current = true;
    setState({ kind: 'loading' });
    hqAcceptedWorkApi.followUps().then((data) => { if (current) setState({ kind: 'ready', data }); }, (e) => {
      if (!current) return;
      reportError('FollowUps:load', e);
      setState(failureOf(e));
    });
    return () => { current = false; };
  }, [tries]);
  const onSaved = (id, latest, words) => {
    setKept((was) => new Set(was).add(id));
    setState((s) => ({ ...s, data: { ...s.data, cohorts: s.data.cohorts.map((c) => ({ ...c, accounts: c.accounts.map((a) => (a.id === id ? { ...a, latest } : a)) })) } }));
    setMessage(words);
  };
  useEffect(() => { setKept(new Set()); setMessage(''); }, [view]);
  const onView = (next) => { setParams(next === 'open' ? {} : { show: next }, { replace: true }); };
  const data = state.kind === 'ready' ? state.data : null;
  return (
    <RailFrame rail={<FollowUpsRail cohorts={data?.cohorts} />} data-testid="hq-follow-ups-page">
      <div className="min-w-0 space-y-3">
        <Link to={hrefOf()} className={BACK}><ArrowLeft size={13} aria-hidden="true" /> Accepted work</Link>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 ref={heading} tabIndex={-1} className="text-xl font-extrabold tracking-tight focus:outline-none">Did these founders come back?</h1>
            <p className="mt-1 max-w-2xl text-[12.5px] leading-relaxed text-axal-muted dark:text-gray-400">Each founder account is asked once day 14 has passed since its first request. Choose what they told you, then save.</p>
          </div>
          <StateChip kind="refused" label="Super Admin only" />
        </div>
        {data ? <FollowUpList data={data} view={view} phone={phone} kept={kept} message={message} onSaved={onSaved} onView={onView} /> : <FollowUpsWait state={state} tries={tries} onRetry={() => setTries((n) => n + 1)} />}
      </div>
    </RailFrame>
  );
}
