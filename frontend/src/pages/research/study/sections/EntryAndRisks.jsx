/**
 * D7732 (#7732, canvas D7703-p2 RST-10) — Entry strategy and risks: the referenced Grow channels ("assumed then",
 * pinned with its month, beside "measured now"), the capacity of the referenced sizing version, payback only as the
 * Worker returns it with both inputs named, market readiness as Grow records it, and the study's open risk questions.
 * Read only through `researchStudyVenture.js` (D7722) and the study's own questions store. The page computes nothing.
 */
import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { researchStudyVentureApi } from '../../../../lib/api/researchStudyVenture.js';
import { researchStudyQuestionsApi } from '../../../../lib/api/researchStudyQuestions.js';
import { formatMinor } from '../../../../lib/money.js';
import { DataState } from '../../../../ui/Honesty.jsx';
import { CARD, DD, DT, H2, MUTED, SECONDARY } from '../StudyParts.jsx';
import { studyHref, ventureCase } from '../studyModel.js';
import { BlockProblem, NoVenture, useVentureRead } from './CustomersAndDemand.jsx';
import {
  blockState, channelRows, errorState, openRiskQuestions, readinessRows, sizingRows, ventureReadState, withheldWords,
} from '../studyVentureRead.js';

const GROW = '/grow/distribution/channels';
const money = (cents, currency) => (cents == null ? null : formatMinor(cents, currency || 'USD', { trimWhole: true }));
const NR = ({ reason }) => <DataState state="not_recorded" reason={reason} />;

function Reading({ r, label, testid }) {
  if (!r) return <div data-testid={testid}><span className={DT}>{label}</span> <NR reason="Not in the read" /></div>;
  const cac = money(r.cac_cents, r.currency);
  return (
    <div className="flex flex-col" data-testid={testid}>
      <span className={DT}>{label}{r.month ? ` · ${r.month}` : ''}</span>
      <span className={DD}>{cac ? <>CAC <b>{cac}</b></> : <NR reason={r.cac_reason || 'CAC not recorded'} />}</span>
      <span className={MUTED}>{money(r.spend_cents, r.currency) ?? 'spend not recorded'} spend · {r.customers ?? 'customers not recorded'} customers</span>
    </div>
  );
}

function Payback({ p, n }) {
  const cac = p.cac.cents != null ? `CAC ${money(p.cac.cents, p.cac.currency)}${p.cac.month ? ` (${p.cac.month})` : ''}` : 'CAC not recorded';
  const revenue = p.revenue.amount != null ? `revenue per account ${p.revenue.amount}${p.revenue.currency ? ` ${p.revenue.currency}` : ''} a year` : 'revenue per account not recorded';
  return (
    <div className="flex flex-col" data-testid={`payback-${n}`}>
      {p.state === 'recorded'
        ? <span className={DD}>Payback <b data-testid={`payback-months-${n}`}>{p.months.toFixed(1)} months</b> <span className={MUTED}>on revenue, not margin</span></span>
        : <span className={DD}>Payback <NR reason={p.reason} /></span>}
      <span className={MUTED}>{cac} · {revenue}</span>
    </div>
  );
}

function Channels({ plan, grow, retry }) {
  if (plan?.channels_state && plan.channels_state !== 'ok') {
    return <BlockProblem block={{ state: plan.channels_state }} what="Grow’s channels" retry={retry} testid="channels-problem" />;
  }
  const rows = channelRows(plan);
  return (
    <section className={CARD} data-testid="entry-channels">
      <h3 className={H2}>Referenced channels <span className={MUTED}>· spend is read as US dollars</span></h3>
      {withheldWords(grow) ? <p className={MUTED} data-testid="grow-withheld">{withheldWords(grow)}</p> : null}
      {rows.length ? rows.map((c) => (
        <div key={c.uid} className="grid gap-3 border-t border-axal-hairline pt-3 first:border-t-0 first:pt-0 sm:grid-cols-3 dark:border-gray-700" data-testid={`channel-${c.uid}`}>
          <span className="font-bold">Growth channel {c.n}{c.is_current ? '' : <span className={MUTED}> · changed since pinned</span>}</span>
          <Reading r={c.assumed} label="Assumed then · pinned" testid={`assumed-${c.uid}`} />
          <Reading r={c.measured} label="Measured now" testid={`measured-${c.uid}`} />
          <div className="flex flex-col gap-1 sm:col-span-3">{c.payback.map((p, i) => <Payback key={i} p={p} n={`${c.uid}-${i}`} />)}</div>
        </div>
      )) : <DataState state="none">No Grow channel is referenced. Attach one from Grow to tie it to the entry plan.</DataState>}
    </section>
  );
}

function Sizing({ plan }) {
  const rows = sizingRows(plan);
  const fig = (v, unit) => (v == null ? <NR reason="This version does not record it" /> : `${v} ${unit}`);
  return (
    <section className={CARD} data-testid="entry-sizing">
      <h3 className={H2}>Capacity from the referenced sizing version</h3>
      {withheldWords({ withheld: plan?.sizing_withheld }) ? <p className={MUTED}>{withheldWords({ withheld: plan.sizing_withheld })}</p> : null}
      {rows.length ? rows.map((s) => (
        <dl key={s.uid} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-[12.5px]" data-testid={`sizing-${s.uid}`}>
          <dt className={DT}>Version</dt><dd>{s.version ?? 'not recorded'}{s.is_current ? '' : ' · a newer version exists'}</dd>
          <dt>Sales capacity</dt><dd>{fig(s.capacity, 'deals a month')}</dd>
          <dt>Sales cycle</dt><dd>{fig(s.sales_cycle, 'months')}</dd>
          <dt>Horizon</dt><dd>{fig(s.horizon, 'months')}</dd>
          <dt>Retention</dt><dd>{fig(s.retention, '% a year')}</dd>
        </dl>
      )) : <DataState state="none">No sizing version is referenced. Size and scenarios saves one.</DataState>}
    </section>
  );
}

function Readiness({ grow, retry }) {
  if (blockState(grow) !== 'ok') return <BlockProblem block={grow} what="Grow’s market readiness" retry={retry} testid="readiness-problem" />;
  const rows = readinessRows(grow);
  return (
    <section className={CARD} data-testid="entry-readiness">
      <h3 className={H2}>Readiness <span className={MUTED}>· as recorded in Grow</span></h3>
      {rows.length ? rows.map((r) => (
        <div key={r.uid} className="flex flex-col gap-1" data-testid={`readiness-${r.uid}`}>
          <b>{r.name}</b>
          <ul className="grid gap-1 text-[12.5px] sm:grid-cols-2">
            {r.parts.map((p) => (
              <li key={p.part}>{p.part ? p.part[0].toUpperCase() + p.part.slice(1) : 'Part'}{' '}
                {p.score != null ? <><b>{p.score}</b> of {p.out_of}{p.source ? <span className={MUTED}> · {p.source}</span> : null}</> : <NR reason="Not scored in Grow" />}
              </li>
            ))}
          </ul>
          <span className={MUTED} data-testid={`readiness-total-${r.uid}`}>{r.total != null ? `Total ${r.total} of ${r.out_of}, as Grow gives it` : 'No total: Grow gives one only when every part is scored.'}</span>
        </div>
      )) : <DataState state="none">No market readiness is referenced.</DataState>}
    </section>
  );
}

function RiskQuestions({ projectUid }) {
  const [state, setState] = useState({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    setState({});
    researchStudyQuestionsApi.list(projectUid).then((value) => { if (alive) setState({ value }); }, (error) => { if (alive) setState({ error }); });
    return () => { alive = false; };
  }, [projectUid, attempt]);
  let body;
  if (state.error) {
    body = errorState(state.error) === 'refused'
      ? <DataState state="refused" what="the study’s questions" claim={state.error.message} />
      : <DataState state="unavailable" what="The study’s questions" onRetry={() => setAttempt((n) => n + 1)} />;
  } else if (state.value === undefined) body = <DataState state="loading" what="Questions" />;
  else {
    const qs = openRiskQuestions(state.value);
    body = qs.length ? (
      <ul className="flex flex-col gap-1.5">{qs.map((q) => (
        <li key={q.uid} className="text-[12.5px]" data-testid={`risk-${q.uid}`}><b>{q.text}</b>{q.gap ? <span className={MUTED}> · gap: {q.gap}</span> : null}{q.next ? <span className={MUTED}> · next: {q.next}</span> : null}</li>
      ))}</ul>
    ) : <DataState state="none">No open question on risks.</DataState>;
  }
  return (
    <section className={CARD} data-testid="entry-risks">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className={H2}>Open questions · risks</h3>
        <Link className="text-[12.5px] underline" to={studyHref(projectUid, 'scope')}>From the question list</Link>
      </div>
      {body}
    </section>
  );
}

export default function EntryAndRisks({ projectUid, data, archived }) {
  const venture = ventureCase(data?.venture);
  const linked = venture.state !== 'none';
  const read = useVentureRead(researchStudyVentureApi.entryPlan, projectUid, linked);
  const head = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 className={H2}>Entry strategy and risks</h2>
        <p className={MUTED}>Channels, capacity and readiness as recorded in Grow and in the referenced sizing version. Grow records spend with no currency; it is read as US dollars.</p>
      </div>
      {linked ? <Link className={SECONDARY} to={GROW} data-testid="link-grow">Open in Grow</Link> : null}
    </div>
  );
  let body;
  if (!linked) body = <NoVenture projectUid={projectUid} what="channels, capacity and readiness" />;
  else if (venture.state === 'no_access') body = <DataState state="refused" what="the linked venture" size="block" />;
  else if (read.error) {
    body = errorState(read.error) === 'refused'
      ? <DataState state="refused" what="the venture’s entry plan" claim={read.error.message} size="block" data-testid="entry-refused" />
      : <DataState state="unavailable" what="The venture’s entry plan" onRetry={read.retry} size="block" data-testid="entry-unavailable" />;
  } else if (read.value === undefined) body = <DataState state="loading" what="Entry plan" />;
  else {
    const whole = ventureReadState(read.value);
    if (whole === 'none' || whole === 'gone') body = <NoVenture projectUid={projectUid} what="channels, capacity and readiness" state={whole} />;
    else if (whole !== 'ok') body = <DataState state="unavailable" what="The venture’s entry plan" onRetry={read.retry} size="block" />;
    else {
      const plan = read.value.entry_plan;
      const planOk = blockState(plan) === 'ok';
      body = (
        <>
          {planOk ? <Channels plan={plan} grow={read.value.grow} retry={read.retry} /> : <BlockProblem block={plan} what="The entry plan" retry={read.retry} testid="plan-problem" />}
          {planOk ? <Sizing plan={plan} /> : null}
          <Readiness grow={read.value.grow} retry={read.retry} />
        </>
      );
    }
  }
  return (
    <div className="flex flex-col gap-3" data-testid="entry-and-risks">
      {head}
      {archived ? <p className={MUTED}>Archived: read-only.</p> : null}
      {body}
      <RiskQuestions projectUid={projectUid} />
    </div>
  );
}
