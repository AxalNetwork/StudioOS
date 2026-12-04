import { useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Unrecorded, Unreadable } from '../../../ui';
import { releaseAdminApi as api } from '../../../lib/api/releaseAdmin.js';
import {
  CARD, HEAD, CELL, SMALL, MONO, FOCUS, BTN, PRIMARY, TONE, useRead, Header, Tabs, Foot, Off, Refused, Skeleton, Uid, Empty, Refusal,
} from './releaseParts';
import {
  OUTBOX_PATH, scopeSearch, scopeName, countWords, stamp, readState, refusalOf, targetLabel, outboxFilters, EFFECT_STATES,
  effectStateOf, isRetraction, OUTCOME_LABELS, sortOutbox, outboxCounts, outboxTruncated, OUTBOX_LIST_MAX, nextAttemptOf, drainSummary,
} from './releasesModel';

/**
 * HQ › Platform › Releases › Outbox (D5585 part 25, #5585, #8608): board WG-24 of the "WorkGraph Release Administration
 * and Review" canvas (D5580-p7), at `/admin/platform/releases/outbox`. Super Admin, HQ only.
 *
 * Every delivery effect a publish or takedown queued for one company, newest first with the dead ones on top: its
 * target and reference, its release, its state and attempts, its last error and next attempt, and, once applied, its
 * delivery result folded under it. `?release=` narrows it to one release (WG-23 links here); `?state=` picks one state.
 * **Drain now** runs one bounded pass (at most 25 effects) across every company's outbox on this deployment, only while
 * Delivery is on; its answer is shown, never stored by the page. Nothing here retries by itself.
 */

export default function OutboxView({ scope, scopes, switches, statusError }) {
  const { search } = useLocation();
  const { state: stateFilter, release } = outboxFilters(search);
  const list = useRead(() => (scope ? api.deliveries(scope, { manifest: release }) : Promise.resolve(null)), [scope?.tenantId, scope?.companyId, release]);
  const st = readState(list.read, list.error);
  const title = <h1 className="text-[22px] font-extrabold text-axal-ink dark:text-white">Release outbox</h1>;
  const sub = `Every delivery effect a publish or takedown queued for ${scopeName(scope) || 'this company'}, with its delivery result once applied. Nothing here retries by itself beyond the outbox’s own attempts.`;
  return (
    <>
      <Header scope={scope} scopes={scopes} switches={switches} statusError={statusError} title={title} sub={sub} trail={[{ label: 'Outbox' }]} />
      <Tabs scope={scope} />
      <DrainBar switches={switches} onDrained={list.reload} />
      <OutboxContent scope={scope} state={st} onRetry={list.reload} stateFilter={stateFilter} release={release} />
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Drain now

/** The drain bar: whether delivery is on, and Drain now with its answer (exported for the page's test). */
export function DrainBar({ switches, onDrained, initialResult = null, initialRefusal = null }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(initialResult);
  const [refusal, setRefusal] = useState(initialRefusal);
  const [at, setAt] = useState(null);
  const ref = useRef(null);
  const on = switches?.delivery === true;
  const drain = async () => {
    setBusy(true); setRefusal(null); setResult(null);
    try { const res = await api.drain(); setResult(res); setAt(new Date().toISOString()); onDrained?.(); }
    catch (err) { setRefusal(refusalOf(err)); } finally { setBusy(false); }
  };
  const sum = drainSummary(result);
  return (
    <section className={CARD} aria-labelledby="dr-h" data-testid="outbox-drain">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h2 id="dr-h" className="text-[14px] font-bold text-axal-ink dark:text-white">
            {on ? 'Delivery runs every 5 minutes while Delivery is On.' : switches ? 'Release delivery is off on this deployment.' : 'Reading whether delivery is on…'}
          </h2>
          <p className={`mt-1 ${SMALL}`}>
            {on
              ? 'A scheduled drain delivers at most 25 effects. Drain now runs one more pass of at most 25, across every company’s outbox on this deployment, not only this one.'
              : 'Nothing is delivered and Drain now is closed until the owner turns delivery on (WORK_GRAPH_RELEASE_DELIVERY=preview). Effects wait in the outbox.'}
          </p>
        </div>
        <button ref={ref} type="button" className={PRIMARY} disabled={!on || busy} onClick={drain} data-testid="outbox-drain-now">{busy ? 'Draining…' : 'Drain now'}</button>
      </div>
      <Refusal refusal={refusal} />
      {sum && (
        <div role="status" className={`mt-3 rounded-lg border p-3 text-[12px] ${TONE.ok}`} data-testid="outbox-drain-result">
          <p className="font-semibold">Drain finished{at ? ` · ${stamp(at)}` : ''}</p>
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            <dt>Deliveries</dt><dd><b className={MONO}>{sum.deliveries}</b> of at most {sum.limit} · across this deployment</dd>
            <dt>By status</dt><dd>{sum.byStatus.length ? sum.byStatus.join(' · ') : 'nothing was due'}</dd>
            <dt>Provider requests</dt><dd><b className={MONO}>{sum.providerRequests}</b>{sum.byTarget.length ? ` · ${sum.byTarget.join(' · ')}` : ''}</dd>
            <dt>D1 cost</dt><dd>{sum.d1Statements != null ? `${countWords(sum.d1Statements, 'statement', 'statements')} · ${countWords(sum.d1Batches, 'batch', 'batches')}` : <Unrecorded reason="the answer gave no cost" />}</dd>
          </dl>
          <p className="mt-1 opacity-80">The answer only: the page does not store it. The admin audit keeps a row with these counts and the effect ids.</p>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// The outbox

/** WG-24's list for one read state (exported for the page's test). */
export function OutboxContent({ scope, state: st, onRetry, stateFilter = null, release = null, now = Date.now() }) {
  const company = scopeName(scope);
  if (!scope) return <Empty title="No company is chosen." body="Choose a company with release lines." />;
  if (st.kind === 'off') return <Off />;
  if (st.kind === 'refused') return <Refused message={st.message} />;
  if (st.kind === 'loading') return <Skeleton rows={4} />;
  if (st.kind === 'unreadable') return <Unreadable what={`${company}'s release outbox`} claim="This is not a claim that the outbox is empty." onRetry={onRetry} size="block" />;
  const all = st.read.deliveries || [];
  const counts = outboxCounts(all);
  const rows = sortOutbox(stateFilter ? all.filter((d) => d.state === stateFilter) : all);
  const base = `${OUTBOX_PATH}${scopeSearch(scope)}${release ? `&release=${encodeURIComponent(release)}` : ''}`;
  return (
    <>
      <section className={`${CARD} p-0`} aria-labelledby="ob-h">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <h2 id="ob-h" className="text-[15px] font-bold text-axal-ink dark:text-white">
            Release outbox <span className={SMALL}>· {countWords(all.length, 'effect', 'effects')} in {company}{release ? <> for release <Uid>{release}</Uid></> : ''} · dead first, then newest</span>
          </h2>
          {release && <Link to={`/admin/platform/releases/outbox${scopeSearch(scope)}`} className={`${BTN} text-[12px]`}>Show every release</Link>}
        </div>
        <nav aria-label="Filter by state" className="flex flex-wrap gap-1.5 px-4 pb-3" data-testid="outbox-filters">
          {[{ key: null, label: 'All' }, ...EFFECT_STATES].map((s) => {
            const on = (stateFilter || null) === s.key;
            return (
              <Link key={s.label} to={s.key ? `${base}&state=${s.key}` : base} aria-current={on ? 'true' : undefined}
                className={`inline-flex min-h-[44px] items-center gap-1 rounded-full border px-3 text-[12px] font-semibold md:min-h-[30px] ${FOCUS} ${on ? TONE.ok : TONE.muted}`}>
                {s.label} <span className={MONO}>{counts[s.key || 'all']}</span>
              </Link>
            );
          })}
        </nav>
        {all.length === 0
          ? <p className="border-t border-axal-hairline px-4 py-6 text-[13px] dark:border-gray-800">{release ? 'No effect was queued for this release. A publication with no target queues none.' : `Nothing has been queued for ${company} yet. A publish or a takedown queues its effects here.`}</p>
          : rows.length === 0
            ? <p className="border-t border-axal-hairline px-4 py-6 text-[13px] dark:border-gray-800">No effect is {effectStateOf(stateFilter).label.toLowerCase()} now. This is a measured zero.</p>
            : <OutboxRows rows={rows} scope={scope} now={now} />}
        <p className={`border-t border-axal-hairline px-4 py-2 dark:border-gray-800 ${SMALL}`}>
          Each applied row folds its delivery result under it. A zero in a filter is a measured zero
          {outboxTruncated(all) ? `, over the newest ${OUTBOX_LIST_MAX} effects: older ones are not shown or counted.` : '.'}
        </p>
      </section>
      <Foot cost={st.read.cost} />
    </>
  );
}

function StateMark({ d }) {
  const s = effectStateOf(d.state);
  return (
    <span className="flex flex-col items-start gap-0.5">
      <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${TONE[s.tone]}`}><span aria-hidden="true">{s.glyph}</span>{s.label}</span>
      <span className={SMALL}>attempts {d.attempts} of {d.maxAttempts}</span>
    </span>
  );
}

function Target({ d }) {
  return (
    <span className="flex flex-col items-start gap-0.5">
      <span className="font-semibold">{isRetraction(d) ? <><span aria-hidden="true">↶ </span>Retraction · {targetLabel(d.target)}</> : targetLabel(d.target)}</span>
      {d.ref ? <Uid>{d.ref}</Uid> : <Unrecorded reason="the effect names no reference" />}
    </span>
  );
}

function ReleaseRef({ d, scope }) {
  if (!d.manifestUid) return <Unrecorded reason="the effect names no release" />;
  if (!d.lineAssetUid) return <Uid>{d.manifestUid}</Uid>;
  return <Link to={`/admin/platform/releases/lines/${encodeURIComponent(d.lineAssetUid)}/releases/${encodeURIComponent(d.manifestUid)}${scopeSearch(scope)}`} className={`hover:underline ${FOCUS}`} aria-label={`Open release ${d.manifestUid}`}><Uid>{d.manifestUid}</Uid></Link>;
}

function ErrorNext({ d, now }) {
  const next = nextAttemptOf(d, now);
  return (
    <span className="flex flex-col items-start gap-0.5">
      {d.lastErrorCode ? <code className="font-mono text-[11px] text-red-800 dark:text-red-300">{d.lastErrorCode}</code> : <span className={SMALL}>no error</span>}
      {next && <span className={SMALL}>next attempt {next}</span>}
      {d.state === 'dead' && <span className={SMALL}>no more attempts</span>}
    </span>
  );
}

function Times({ d }) {
  return (
    <span className="flex flex-col items-start gap-0.5">
      <span className={SMALL}>created {stamp(d.createdAt)}</span>
      {d.appliedAt ? <span className={SMALL}>applied {stamp(d.appliedAt)}</span> : <span className={SMALL}>applied <Unrecorded reason="not applied yet" /></span>}
    </span>
  );
}

/** The delivery result folded under an applied row (part 2's delivery row). */
function Delivery({ x }) {
  const [g, w] = OUTCOME_LABELS[x.outcome] || ['·', x.outcome];
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]" data-testid="outbox-delivery">
      <span className={SMALL}>Delivery · {x.op === 'retract' ? 'retract' : 'publish'}</span>
      <span className="font-semibold"><span aria-hidden="true">{g} </span>{w}</span>
      <span className={SMALL}>reason {x.reasonCode ? <code className="font-mono">{x.reasonCode}</code> : 'none'}</span>
      <span className={SMALL}>external ref {x.externalRef ? <Uid>{x.externalRef}</Uid> : <Unrecorded reason="the provider returned none" />}</span>
      {x.reconciled ? <span className="font-semibold"><span aria-hidden="true">⟲ </span>Reconciled · found already delivered, not sent again</span> : <span className={SMALL}>Reconciled: no</span>}
      <span className={SMALL}>attempt {x.attempt} · {countWords(x.d1Statements, 'D1 statement', 'D1 statements')} · {countWords(x.providerCalls, 'provider call', 'provider calls')}</span>
    </div>
  );
}

function OutboxRows({ rows, scope, now }) {
  return (
    <>
      <div className="hidden md:block">
        <table className="w-full border-collapse" data-testid="outbox-table">
          <thead><tr>{['Effect', 'Target · ref', 'Release', 'State · attempts', 'Last error · next', 'Created · applied'].map((h) => <th key={h} scope="col" className={HEAD}>{h}</th>)}</tr></thead>
          {rows.map((d) => (
            <tbody key={d.effectId} className={d.state === 'dead' ? 'bg-red-50/60 dark:bg-red-950/30' : ''}>
              <tr>
                <td className={`${CELL} ${MONO}`}>#{d.effectId}</td>
                <td className={CELL}><Target d={d} /></td>
                <td className={CELL}><ReleaseRef d={d} scope={scope} /></td>
                <td className={CELL}><StateMark d={d} /></td>
                <td className={CELL}><ErrorNext d={d} now={now} /></td>
                <td className={CELL}><Times d={d} /></td>
              </tr>
              {d.delivery && <tr><td className={CELL} /><td className={CELL} colSpan={5}><Delivery x={d.delivery} /></td></tr>}
            </tbody>
          ))}
        </table>
      </div>
      <ul className="flex flex-col md:hidden" data-testid="outbox-cards">
        {rows.map((d) => (
          <li key={d.effectId} className={`flex flex-col gap-2 border-t border-axal-hairline px-4 py-3 dark:border-gray-800 ${d.state === 'dead' ? 'bg-red-50/60 dark:bg-red-950/30' : ''}`}>
            <span className="flex flex-wrap items-center justify-between gap-2"><span className={`${MONO} font-semibold`}>#{d.effectId}</span><StateMark d={d} /></span>
            <Target d={d} />
            <span className={SMALL}>Release <ReleaseRef d={d} scope={scope} /></span>
            <ErrorNext d={d} now={now} />
            <Times d={d} />
            {d.delivery && <Delivery x={d.delivery} />}
          </li>
        ))}
      </ul>
    </>
  );
}
