import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, LineChart } from 'lucide-react';
import { hqAcceptedWorkApi } from '../../lib/api/hqAcceptedWork.js';
import { reportError } from '../../lib/log';
import { Card, RailFrame, WorkerRail, StateChip, DataState, Unrecorded, Unreadable } from '../../ui';
import AnalyticsTabs from './AnalyticsTabs.jsx';
import { ExclusionsPanel, ContinuationPanel, ContinuationTable, Num, Note, Table } from './AcceptedWorkPanels.jsx';
import {
  acceptedCoverage, announcement, anyMature, cohortLabel, count, excludedTotal, hrefOf, maturityLine, measureOf, placeOf, resubmitted, utcDay,
} from './acceptedWorkModel.js';

/**
 * HQ · Analytics · Accepted work (D10615, #10615; canvas HQA-01 to HQA-11): did a venture receive a usable result, and
 * did it come back? Counted from dated verdicts on decision packets, by the week of each founder's first request.
 *
 * Every measure keeps its own denominator. An account that has not reached a window is left out of it. What no record
 * holds reads Not recorded, a failed read reads Unavailable, and neither is ever drawn as a zero. Counts and reasons
 * only: no account, person or venture reaches this page.
 */
const BUTTON = 'inline-flex min-h-[44px] items-center rounded-lg border border-axal-hairline bg-white px-3 text-[12.5px] font-semibold text-axal-ink hover:bg-axal-ground focus-visible:outline focus-visible:outline-2 focus-visible:outline-axal-violet dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800 lg:min-h-[36px]';
const SELECT = 'min-h-[44px] flex-1 rounded-lg border border-axal-hairline bg-white px-2 text-[12.5px] font-normal text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 lg:min-h-[36px]';
const MORE = 'inline-flex min-h-[44px] items-center text-[12.5px] font-semibold text-axal-violet-deep hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-axal-violet dark:text-violet-300 lg:min-h-0';

function Box({ label, measure, testId }) {
  return (
    <div className={`rounded-lg border p-2.5 ${measure.value === null ? 'border-dashed border-gray-400 dark:border-gray-600' : 'border-axal-hairline dark:border-gray-800'}`} data-testid={testId}>
      <h3 className="text-[11px] font-bold uppercase tracking-[.06em] text-axal-muted dark:text-gray-400">{label}</h3>
      {measure.value === null
        ? <p className="my-1 text-[14px] font-bold"><span aria-hidden="true">∅ </span>Not mature yet</p>
        : <p className="font-mono text-[24px] font-bold tabular-nums">{measure.value} <span className="text-[13px] font-semibold">of {measure.of}</span></p>}
      <p className="text-[11.5px] text-axal-muted dark:text-gray-400">{measure.note}</p>
    </div>
  );
}

export function CohortCard({ cohort: c, hiddenOnPhone }) {
  const v = c.verdict;
  return (
    <Card className={hiddenOnPhone ? 'hidden lg:block' : ''} data-testid="aw-cohort" data-cohort={c.id}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[14px] font-extrabold">{cohortLabel(c)}</h2>
        <span className="text-[11.5px] text-axal-muted dark:text-gray-400">{count(c.accounts, 'account')} · {c.excluded} excluded</span>
      </div>
      <p className="mt-1 flex flex-wrap items-baseline gap-x-2 border-b border-axal-hairline pb-2.5 dark:border-gray-800">
        <span className="font-mono text-[28px] font-bold tabular-nums">{c.accepted_packets}</span>
        <b className="text-[13px]">accepted {c.accepted_packets === 1 ? 'packet' : 'packets'}</b>
        <span className="text-[11.5px] text-axal-muted dark:text-gray-400">{resubmitted(c.resubmissions_collapsed)} · days 0 to 14{c.window_open ? ' so far' : ''}</span>
      </p>
      <div className="mt-2.5 grid gap-2.5 sm:grid-cols-3">
        <Box label="First acceptance" measure={measureOf(c.first_acceptance, 'accounts, days 0 to 7')} testId="aw-first" />
        <Box label="Different packet" measure={measureOf(c.different_packet, 'accounts, days 7 to 14')} testId="aw-second" />
        <Box
          label="Verdict in 7 days"
          measure={v.mature_requests ? { value: v.completed, of: v.mature_requests, note: 'mature requests' } : { value: null, note: `0 of ${count(v.immature, 'request')} ${v.immature === 1 ? 'is' : 'are'} 7 days old` }}
          testId="aw-verdict"
        />
      </div>
      <p className="mt-2.5 text-[11.5px] text-axal-muted dark:text-gray-400">{maturityLine(c)}</p>
    </Card>
  );
}

function ReviewQueue({ read, caption }) {
  const cs = read.compared;
  const missing = cs.reduce((n, c) => n + c.review.human_missing, 0);
  const minutes = (value, reason) => (value === null ? <Unrecorded reason={reason} /> : `${value} min`);
  return (
    <Card data-testid="aw-review">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[14px] font-extrabold">Review queue</h2>
        <span className="text-[11.5px] text-axal-muted dark:text-gray-400">human minutes, apart from machine time</span>
      </div>
      <Table caption={`Review queue by cohort, ${caption}`} head={['Measure', ...cs.map(cohortLabel)]} rows={[
        ['Open requests', ...cs.map((c) => <Num key={c.id}>{c.review.open}</Num>)],
        ['Median human review', ...cs.map((c) => <Num key={c.id}>{minutes(c.review.median_human_min, c.review.human_reason)}</Num>)],
        ['Reviews with rework', ...cs.map((c) => <Num key={c.id}>{c.review.reviews ? `${c.review.rework} of ${c.review.reviews}` : <><span aria-hidden="true">∅ </span>None yet</>}</Num>)],
        ['Machine time, median', ...cs.map((c) => <Num key={c.id}>{minutes(c.review.median_machine_min, c.review.machine_reason)}</Num>)],
      ]} />
      {missing > 0 && <Note>{count(missing, 'review')} {missing === 1 ? 'has' : 'have'} no minutes recorded, and no median counts {missing === 1 ? 'it' : 'them'} as zero. {cs[0].review.human_reason}</Note>}
      <Note>{cs[0].review.machine_reason}</Note>
    </Card>
  );
}

function Compare({ read, onPick }) {
  const chosen = read.compared.map((c) => c.id);
  const pick = (i) => (e) => { const next = [...chosen]; next[i] = e.target.value; onPick(next); };
  if (read.cohorts.length < 2) return null;
  return (
    <div className="flex w-full flex-col gap-2 text-[12px] font-bold sm:flex-row sm:items-center lg:w-auto lg:flex-1">
      {['Compare', 'with'].map((word, i) => (
        <label key={word} className="flex items-center gap-2">
          <span className="w-16 sm:w-auto">{word}</span>
          <select className={SELECT} value={chosen[i]} onChange={pick(i)} aria-label={i ? 'Second cohort' : 'First cohort'} data-testid={`aw-compare-${i}`}>
            {read.cohorts.map((c) => (
              <option key={c.id} value={c.id} disabled={c.id === chosen[1 - i]}>{cohortLabel(c)}</option>
            ))}
          </select>
        </label>
      ))}
    </div>
  );
}

function Overview({ read, place, toAnswer, onPick }) {
  const [phone, setPhone] = useState(0);
  const { snapshot } = read;
  const caption = `snapshot ${snapshot.id}, cutoff ${utcDay(snapshot.cutoff_utc)} 00:00 UTC`;
  const go = (panel) => hrefOf({ ...place, cohorts: read.compared.map((c) => c.id), panel });
  const shown = Math.min(phone, read.compared.length - 1);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Compare read={read} onPick={onPick} />
        <Link id="aw-open-exclusions" to={go('exclusions')} className={BUTTON}>Inspect exclusions · {excludedTotal(read.compared)}</Link>
        <Link to={`${go('exclusions')}#revisions`} className={BUTTON}>Revisions · {read.revisions.length}</Link>
      </div>
      <Note>
        <b>{read.compared.length === 2 ? 'Two founder cohorts, side by side.' : 'One founder cohort.'}</b> Each measure has its own denominator; they are not steps of one
        funnel. An institutional buyer group cannot be compared with a founder cohort, because their denominators are different, so buyers are counted on their own below.
      </Note>
      {read.compared.length === 2 && (
        <div role="group" aria-label="Cohort shown" className="grid grid-cols-2 gap-1 lg:hidden">
          {read.compared.map((c, i) => (
            <button key={c.id} type="button" aria-pressed={i === shown} onClick={() => setPhone(i)} className={`min-h-[44px] rounded-lg border px-2 text-[12px] font-semibold ${i === shown ? 'border-axal-violet text-axal-violet-deep dark:text-violet-300' : 'border-axal-hairline text-axal-muted dark:border-gray-700 dark:text-gray-400'}`}>{cohortLabel(c)}</button>
          ))}
        </div>
      )}
      <div className="grid gap-3 lg:grid-cols-2">
        {read.compared.map((c, i) => <CohortCard key={c.id} cohort={c} hiddenOnPhone={i !== shown} />)}
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <ReviewQueue read={read} caption={caption} />
        <Card data-testid="aw-returning">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-[14px] font-extrabold">Returning accounts</h2>
            <span className="text-[11.5px] text-axal-muted dark:text-gray-400">did each mature account come back?</span>
          </div>
          <ContinuationTable read={read} caption={caption} />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <Link id="aw-open-continuation" to={go('continuation')} className={MORE}>See continuation ›</Link>
            <Link to="/admin/analytics/follow-ups" className={BUTTON} data-testid="aw-record-answers">{toAnswer > 0 ? `Record answers · ${toAnswer} to answer` : 'Follow-up answers'}</Link>
          </div>
        </Card>
      </div>
      <Card data-testid="aw-purchases">
        <h2 className="text-[14px] font-extrabold">Purchase decisions</h2>
        <p className="mb-2 text-[11.5px] text-axal-muted dark:text-gray-400">Institutional buyers only: a separate population, never added to founder activation.</p>
        <DataState state="not_recorded" reason={read.purchases.reason} />
        <p><Link to={`${go('continuation')}#purchases`} className={MORE}>See purchase decisions ›</Link></p>
      </Card>
      <ul className="space-y-0.5 text-[11.5px] text-axal-muted dark:text-gray-400" data-testid="aw-limits">
        <li>Counts only: no account, person or venture is named on this tab.</li>
        {read.limits.map((l) => <li key={l}>{l}</li>)}
      </ul>
    </>
  );
}

function SnapshotCard({ read, place }) {
  const s = read.snapshot;
  return (
    <Card data-testid="aw-snapshot">
      <dl className="flex flex-wrap items-baseline gap-x-6 gap-y-1.5 text-[12.5px]">
        {[['Cutoff', `${utcDay(s.cutoff_utc)} 00:00 UTC`], ['Snapshot', s.id], ['Follow-up window', `Days ${read.follow_up_window.days[0]} to ${read.follow_up_window.days[1]}`]].map(([dt, dd]) => (
          <div key={dt} className="flex items-baseline gap-2">
            <dt className="text-[11px] font-bold uppercase tracking-[.06em] text-axal-muted dark:text-gray-400">{dt}</dt>
            <dd className="font-mono font-bold">{dd}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-1.5 text-[11.5px] text-axal-muted dark:text-gray-400">
        Windows are half-open UTC days from each account&rsquo;s first request: days 0 to 7 includes day 0 and stops before day 7. A resubmitted packet counts once.
      </p>
      <p className="mt-1.5 text-[11.5px] text-axal-muted dark:text-gray-400" data-testid="aw-stored">
        {s.stored_at
          ? `Stored on ${utcDay(s.stored_at)}. These counts do not change; what changed later is under Revisions.`
          : <>Counted now and not stored: each Monday&rsquo;s counts are.{s.latest_stored && s.latest_stored.cutoff !== place.cutoff ? <> <Link to={hrefOf({ ...place, cutoff: s.latest_stored.cutoff, cohorts: [] })} className={MORE}>Open {s.latest_stored.id}, the latest stored</Link></> : null}</>}
      </p>
      {s.stale && (
        <p className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px]" data-testid="aw-stale">
          <StateChip kind="stale" label="Stale" /> You are reading an earlier snapshot. {s.latest.id} is newer.
          <Link to={hrefOf({ ...place, cutoff: '', cohorts: [] })} className={MORE}>Open {s.latest.id}</Link>
        </p>
      )}
    </Card>
  );
}

/** Loading, refused, unreadable, empty, then the figures: one of them, never two. */
export function AcceptedWorkBody({ state, place, tries, onRetry, onPick }) {
  if (state.kind === 'loading') return <Card aria-busy="true"><p className="mb-2 text-[12.5px] text-axal-muted dark:text-gray-400">Reading the snapshot…</p><DataState state="loading" size="block" /></Card>;
  if (state.kind === 'refused') return <DataState state="refused" size="block" reason="Only a Super Admin can open HQ Analytics, and no figure from it is shown to other admins. Ask a Super Admin for the figures you need." />;
  if (state.kind === 'bad') return (
    <Card data-testid="aw-bad-address"><p className="text-[13px]">{state.reason}</p><Link to={hrefOf()} className={MORE}>Open the latest snapshot</Link></Card>
  );
  if (state.kind === 'failed') return (
    <div>
      <Unreadable what="The verdicts" claim={`This is not a claim that there are none. Account activity still works.${tries > 1 ? ` Still unreadable after ${tries} tries.` : ''}${state.reason ? ` The Worker's reason: ${state.reason}` : ''}`} onRetry={onRetry} size="block" />
    </div>
  );
  const { read } = state;
  const mature = anyMature(read);
  const firstOn = read.compared.map((c) => c.first_acceptance.first_mature_on).filter(Boolean).sort()[0];
  if (!mature && !place.panel) return (
    <>
      <SnapshotCard read={read} place={place} />
      {read.cohorts.length > 1 && <Compare read={read} onPick={onPick} />}
      <Card data-testid="aw-empty">
        <p className="text-[14px] font-bold"><span aria-hidden="true">∅ </span>{read.cohorts.length ? 'No account in these cohorts has reached day 7 yet.' : 'No founder has sent a packet for review yet.'}</p>
        <p className="mt-1 text-[12.5px] text-axal-muted dark:text-gray-400">{firstOn
          ? `The first counts appear when the first account reaches day 7, on ${utcDay(firstOn)}. Nothing is shown as zero before then.`
          : read.cohorts.length ? 'Choose another cohort to see its counts.' : 'An account joins a cohort with its first request. Nothing is shown as zero before then.'}</p>
      </Card>
    </>
  );
  if (place.panel === 'exclusions' && read.compared.length) return <ExclusionsPanel read={read} place={place} />;
  if (place.panel === 'continuation' && read.compared.length) return <ContinuationPanel read={read} />;
  if (place.panel) return <Card><p className="text-[13px]">No founder has sent a packet for review yet, so there is nothing to list.</p></Card>;
  return <><SnapshotCard read={read} place={place} /><Overview read={read} place={place} toAnswer={state.toAnswer} onPick={onPick} /></>;
}

const TITLES = {
  exclusions: ['What each count leaves out, and what changed later', 'Reasons and counts only. No account, person or venture is listed here.'],
  continuation: ['Did they come back, and did buyers decide?', 'Founder continuation and institutional purchases are two populations. Neither is a later step of the other.'],
};

export default function AcceptedWork() {
  const [params] = useSearchParams();
  const place = placeOf(params);
  const { hash, state: nav } = useLocation();
  const navigate = useNavigate();
  const [state, setState] = useState({ kind: 'loading' });
  const [tries, setTries] = useState(1);
  const heading = useRef(null);
  const opened = useRef(place.panel);
  const cohorts = place.cohorts.join(',');

  useEffect(() => {
    let current = true;
    setState({ kind: 'loading' });
    hqAcceptedWorkApi.read({ cutoff: place.cutoff, cohorts: place.cohorts }).then(
      (d) => { if (current) setState(d.accepted_work.available ? { kind: 'ready', read: d.accepted_work, toAnswer: d.follow_ups?.to_answer ?? null } : { kind: 'failed', reason: d.accepted_work.reason }); },
      (e) => {
        if (!current) return;
        reportError('AcceptedWork:load', e);
        const status = Number(e?.status);
        setState(status === 403 ? { kind: 'refused' } : status === 400 ? { kind: 'bad', reason: e.message } : { kind: 'failed' });
      },
    );
    return () => { current = false; };
    // `place` is read from the address on every render; its two parts that choose the read are listed.
  }, [place.cutoff, cohorts, tries]); // eslint-disable-line react-hooks/exhaustive-deps

  // Opening a detail moves focus to its heading, or to the section the link names; coming back returns it to the link.
  const ready = state.kind === 'ready';
  useEffect(() => {
    if (!ready) return;
    if (place.panel) (hash && document.getElementById(hash.slice(1)) || heading.current)?.focus();
    else if (opened.current) document.getElementById(`aw-open-${opened.current}`)?.focus();
    opened.current = place.panel;
  }, [ready, place.panel, hash]);
  useEffect(() => { if (nav?.tabFocus) document.getElementById('analytics-tab-accepted')?.focus(); }, [nav]);

  const read = ready ? state.read : null;
  const [title, line] = TITLES[place.panel] || ['Analytics', 'Did a venture receive a usable result, and did it come back? Counted from dated verdicts, never from page views.'];
  const rail = (
    <WorkerRail
      workspace="Analytics" role="super_admin" scope="HQ's own deployment" stance="Reads the accepted work counts back"
      note="This rail reads back what the page loaded: counts by cohort week. It reads no account and changes nothing."
      coverage={acceptedCoverage(read)}
      coverageNote={acceptedCoverage(read).length ? undefined : ready ? 'There is no count to read back yet; the page says why.' : state.kind === 'loading' ? 'Reading the snapshot…' : 'The snapshot could not be read, so there is nothing to read back.'}
      unavailable={read ? [['Purchase decisions', read.purchases.reason], ...read.compared.filter((c) => !c.continuation.recorded).slice(0, 1).map((c) => ['Follow-up answers', c.continuation.reason])] : []}
      data-testid="hq-accepted-work-rail"
    />
  );
  return (
    <RailFrame rail={rail} data-testid="hq-accepted-work-page">
      <div className="min-w-0 space-y-3">
        <Link to={place.panel ? hrefOf({ ...place, panel: null }) : '/hq'} aria-label={place.panel ? 'Back to Accepted work' : undefined} className="inline-flex min-h-[44px] items-center gap-1 text-[12px] font-semibold text-axal-muted hover:text-axal-ink dark:text-gray-400 dark:hover:text-gray-100 lg:min-h-0">
          <ArrowLeft size={13} aria-hidden="true" /> {place.panel ? 'Accepted work' : 'Home'}
        </Link>
        <div>
          <h1 ref={heading} tabIndex={-1} className="flex items-center gap-2 text-xl font-extrabold tracking-tight focus:outline-none">
            {!place.panel && <LineChart size={18} aria-hidden="true" />} {title}
          </h1>
          <p className="mt-1 max-w-2xl text-[12.5px] leading-relaxed text-axal-muted dark:text-gray-400">{line}</p>
        </div>
        {!place.panel && <AnalyticsTabs view="accepted" />}
        <p className="sr-only" aria-live="polite">{read ? announcement(read) : ''}</p>
        <div className="space-y-3" {...(place.panel ? {} : { role: 'tabpanel', 'aria-labelledby': 'analytics-tab-accepted' })}>
          <AcceptedWorkBody state={state} place={place} tries={tries} onRetry={() => setTries((n) => n + 1)} onPick={(next) => navigate(hrefOf({ ...place, cohorts: next }), { replace: true })} />
        </div>
      </div>
    </RailFrame>
  );
}
