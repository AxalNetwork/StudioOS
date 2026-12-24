/** D4491 (#4491) — Distribution Results: read-only funnels, campaigns, attribution and channel spend with each figure's source. D10825: laid out to DS9 and MK9. */
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { growResultsApi } from '../../../lib/api/growResults.js';
import SearchConsoleResults from './SearchConsoleResults.jsx';
import { Card, LoadingSkeleton, SourceChip } from './DistributionParts.jsx';
import { DistributionReadError } from './DistributionStates.jsx';
import { useDistributionLayout } from './useDistributionLayout.js';
import { campaignPath } from './campaignModel.js';
import { FUNNEL_STEPS, LIFETIME, REVENUE_LINK, REVENUE_NOTE, REVENUE_PATH, SOURCE_LABELS, WINDOW_INVALID, costMoney, figure, funnelRows, isLifetime, isUntagged, money, periodName, periodNote, sourceList, spendMonths, thisMonth, windowError } from './resultsModel.js';

const NUM = 'text-right';
/** `.ds-table th` is a column heading's style; a row is named in the text's own case, as the board draws it. */
const ROW = { textTransform: 'none', letterSpacing: 0, fontSize: 13, background: 'transparent', color: 'var(--ds-ink)' };
const H2 = 'text-base font-bold text-[color:var(--ds-ink)] dark:text-gray-100';
const SUB = 'mt-1 text-sm text-[color:var(--ds-muted)] dark:text-gray-400';
const CONTROL = 'min-h-[44px] rounded-lg border border-[color:var(--ds-line)] bg-[color:var(--ds-card)] px-3 text-sm dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100';

/** A recorded number in mono, or its named reason in place of 0 or a dash. */
export function Value({ value, reason, format }) {
  const f = figure(value, reason);
  if (f.value === null) return <span className="ds-not-recorded dark:text-gray-400">{f.reason}</span>;
  return <span className="font-mono tabular-nums">{format ? format(f.value) : f.value}</span>;
}
export function Sources({ sources }) {
  const list = sourceList(sources);
  if (!list.length) return null;
  return <span className="inline-flex flex-wrap justify-end gap-1">{list.map((s) => s === 'attributed'
    ? <span key={s} className="ds-chip whitespace-nowrap dark:border-gray-700">{SOURCE_LABELS.attributed}</span>
    : <SourceChip key={s} source={s} />)}</span>;
}
function Table({ label, columns, children }) {
  return <div className="ds-table-scroll" role="region" aria-label={`${label} table`} tabIndex={0}><table aria-label={label} className="ds-table"><thead><tr>
    {columns.map(([key, text, numeric]) => <th key={key} scope="col" style={numeric ? { textAlign: 'right' } : undefined}>{text}</th>)}
  </tr></thead><tbody>{children}</tbody></table></div>;
}

const LINK = 'inline-flex min-h-[44px] items-center font-semibold text-[color:var(--ds-violet)] dark:text-violet-300';
/** The wizard's Channels step, where a campaign's UTM tag is entered. */
const addTagPath = (projectId, uid) => `${campaignPath('new', projectId ? `project_id=${projectId}` : '')}${projectId ? '&' : '?'}edit=${encodeURIComponent(uid)}&step=channels`;

function Funnel({ row, projectId }) {
  return <Card className="min-w-0 dark:border-gray-700 dark:bg-gray-900" data-testid="results-funnel" aria-label={`Funnel, ${row.name}`}>
    <h2 className="truncate text-sm font-bold text-[color:var(--ds-ink)] dark:text-gray-100">{row.name}</h2>
    {isUntagged(row)
      ? <p className="mt-2 flex flex-wrap items-center gap-x-3 text-sm"><Value value={null} reason={row.leads_reason} /><Link className={LINK} to={addTagPath(projectId, row.uid)}>Add a UTM tag</Link></p>
      : <dl className="mt-3 flex flex-wrap gap-3">{FUNNEL_STEPS.map(([key, label], i) => <div key={key} className={`relative min-w-0 ${i > 0 ? 'pl-7' : ''}`}>
        <dt className="text-xs text-[color:var(--ds-muted)] dark:text-gray-400">{label}</dt>
        <dd className="mt-1 text-xl font-bold text-[color:var(--ds-ink)] dark:text-gray-100">{i > 0 && <span aria-hidden="true" className="absolute left-0 font-normal text-[color:var(--ds-muted)] dark:text-gray-400">→</span>}<Value value={row[key]} reason={row[`${key}_reason`]} /></dd>
      </div>)}</dl>}
  </Card>;
}

/** Presentation over one read: loading, the read-error card, or the figures. Makes no reads or writes. */
export function ResultsView({ state, onRetry, period = LIFETIME, projectId = null }) {
  const { phone, tablet } = useDistributionLayout();
  if (!state || state.status === 'loading') return <LoadingSkeleton label="Results" />;
  if (state.status !== 'ready') return <Card className="dark:border-gray-700 dark:bg-gray-900" data-testid="results-read-error"><h2 className={H2}>Results</h2><DistributionReadError onRetry={onRetry} /></Card>;
  const data = state.data || {};
  const campaigns = Array.isArray(data.campaigns) ? data.campaigns : [];
  const funnels = funnelRows(campaigns);
  const narrow = phone || tablet;
  return <div className="min-w-0 space-y-4" data-testid="distribution-results">
    {funnels.length > 0 && <div className="grid min-w-0 gap-4" style={{ gridTemplateColumns: phone ? 'minmax(0,1fr)' : tablet ? 'repeat(2,minmax(0,1fr))' : 'repeat(3,minmax(0,1fr))' }}>
      {funnels.map((row) => <Funnel key={row.uid} row={row} projectId={projectId} />)}
    </div>}
    <Card className="min-w-0 dark:border-gray-700 dark:bg-gray-900"><h2 className={H2}>Campaigns</h2><p className={SUB}>From contacts tagged with each campaign’s UTM, and their status.</p>
      <Table label="Campaigns" columns={[['name', 'Campaign'], ['leads', 'Leads', true], ['demos', 'Demos', true], ['customers', 'Customers', true], ['spend', 'Spend', true], ['cpl', 'Cost per lead', true]]}>
        {campaigns.map((row) => <tr key={row.uid}>
          <th scope="row" style={ROW} className="font-semibold">{row.name}</th>
          {isUntagged(row) ? <td className="text-right" colSpan={3}><Value value={null} reason={row.leads_reason} /></td>
            : ['leads', 'demos', 'customers'].map((key) => <td key={key} className={NUM}><Value value={row[key]} reason={row[`${key}_reason`]} /></td>)}
          <td className={NUM}><Value value={row.spend_cents} reason={row.spend_reason} format={money} /></td>
          <td className={NUM}><div className="flex flex-col items-end gap-1"><Value value={row.cost_per_lead_cents} reason={row.cost_per_lead_reason} format={costMoney} />
            {row.cost_per_lead_cents != null && <Sources sources={row.cost_per_lead_sources} />}</div></td>
        </tr>)}
      </Table>
      {!campaigns.length && <p className="ds-not-recorded mt-2 dark:text-gray-400">Not recorded: no campaigns yet</p>}
    </Card>
    <div className="grid min-w-0 gap-4" style={{ gridTemplateColumns: narrow ? 'minmax(0,1fr)' : 'repeat(2,minmax(0,1fr))' }}>
      <Card className="min-w-0 dark:border-gray-700 dark:bg-gray-900"><h2 className={H2}>Attribution by source</h2>
        {Array.isArray(data.sources) ? <><Table label="Attribution by source" columns={[['name', 'Source'], ['leads', 'Leads', true], ['demos', 'Demos', true], ['customers', 'Customers', true], ['figure', 'From', true]]}>
          {data.sources.map((row) => <tr key={row.key}>
            <th scope="row" style={ROW} className="font-semibold">{row.name}</th>
            {['leads', 'demos', 'customers'].map((key) => <td key={key} className={NUM}><Value value={row[key]} reason={row[`${key}_reason`]} /></td>)}
            <td className="text-right"><Sources sources={[row.figure_source]} /></td>
          </tr>)}
        </Table>{!data.sources.length && <p className="ds-not-recorded mt-2 dark:text-gray-400">Not recorded: no channel or tagged contact yet</p>}</>
          : <p className="ds-not-recorded mt-2 dark:text-gray-400">{figure(null, data.sources_reason).reason}</p>}
      </Card>
      <Card className="min-w-0 dark:border-gray-700 dark:bg-gray-900"><h2 className={H2}>Spend per channel</h2><p className={SUB}>From Mercury, as today; typed spend where Mercury has none.</p>
        {Array.isArray(data.channels) ? <><Table label="Spend per channel" columns={[['name', 'Channel'], ['spend', spendMonths(period), true], ['source', 'Source', true]]}>
          {data.channels.map((row) => <tr key={row.uid}>
            <th scope="row" style={ROW} className="font-semibold">{row.name}</th>
            <td className={NUM}><Value value={row.spend_cents} reason={row.spend_reason} format={money} /></td>
            <td className="text-right"><Sources sources={row.spend_sources} /></td>
          </tr>)}
        </Table>{!data.channels.length && <p className="ds-not-recorded mt-2 dark:text-gray-400">Not recorded: no channels yet</p>}</>
          : <p className="ds-not-recorded mt-2 dark:text-gray-400">{figure(null, data.channels_reason).reason}</p>}
      </Card>
    </div>
    <p className="text-sm text-[color:var(--ds-muted)] dark:text-gray-400">{REVENUE_NOTE} <Link className={LINK} to={REVENUE_PATH}>{REVENUE_LINK}</Link></p>
  </div>;
}

/** The period, always named, with this month and Lifetime one press away and the dates behind the name. */
function PeriodBar({ period, month, onChange }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(period);
  const [invalid, setInvalid] = useState(null);
  const lifetime = isLifetime(period);
  const pick = (next) => { setOpen(false); setInvalid(null); onChange(next); };
  const toggle = () => { setDraft(lifetime ? month : period); setInvalid(null); setOpen((v) => !v); };
  const apply = (e) => {
    e.preventDefault();
    const error = isLifetime(draft) ? WINDOW_INVALID : windowError(draft.from, draft.to);
    if (error) setInvalid(error); else pick({ ...draft });
  };
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <button type="button" className={`${CONTROL} font-semibold`} aria-expanded={open} aria-label={`Period: ${periodName(period)}. Choose dates`} onClick={toggle}>{periodName(period)} <span aria-hidden="true">▾</span></button>
      {lifetime
        ? <button type="button" className={CONTROL} onClick={() => pick(month)}>This month</button>
        : <button type="button" className={CONTROL} onClick={() => pick(LIFETIME)}>Lifetime</button>}
      <p className="text-sm text-[color:var(--ds-muted)] dark:text-gray-400" data-testid="results-window">{periodName(period)}: {periodNote(period)}</p>
    </div>
    {open && <form className="flex flex-wrap items-end gap-2" onSubmit={apply} aria-label="Reporting period">
      <label className="flex flex-col text-xs text-[color:var(--ds-muted)] dark:text-gray-400">From<input type="date" className={CONTROL} value={draft.from} onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))} /></label>
      <label className="flex flex-col text-xs text-[color:var(--ds-muted)] dark:text-gray-400">To<input type="date" className={CONTROL} value={draft.to} onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))} /></label>
      <button type="submit" className={CONTROL}>Show period</button>
      {invalid && <p role="alert" className="w-full text-sm text-[color:var(--ds-neg)] dark:text-red-300">{invalid}</p>}
    </form>}
  </div>;
}

const utcToday = () => new Date().toISOString().slice(0, 10);

/** The mounted tab: one venture-scoped read for the named period, Try again on failure. Raw errors are never shown. */
export default function ResultsTab({ projectId, today }) {
  const [month] = useState(() => thisMonth(today || utcToday()));
  const [period, setPeriod] = useState(month);
  const [state, setState] = useState({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!projectId) return undefined;
    let live = true;
    setState({ status: 'loading' });
    growResultsApi.results(projectId, period)
      .then((data) => { if (live) setState({ status: 'ready', data }); })
      .catch(() => { if (live) setState({ status: 'error' }); });
    return () => { live = false; };
  }, [projectId, period, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return <div className="min-w-0 space-y-4">
    <PeriodBar period={period} month={month} onChange={setPeriod} />
    <ResultsView state={state} onRetry={retry} period={period} projectId={projectId} />
    <SearchConsoleResults projectId={projectId} />
  </div>;
}
