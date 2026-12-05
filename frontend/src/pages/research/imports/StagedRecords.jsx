/**
 * D7753 part 2 (#7753) — `/research/source-imports/records`: the staged records (FND-I07), paged and filtered on the
 * Worker by source, kind, decision, outcome and flag (`GET /mappings`, D7746), with bulk mapping from a file on this
 * device (FND-I09, `BulkMapping.jsx`). Every count and the "x to y of N" line are the Worker's. A row shows the label
 * the Worker takes from the source's name column and no other field; there is no free-text search and no export.
 * Filters are codes and a source key, held in this page's state, never in the address.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { DataState, Unrecorded } from '../../../ui';
import { researchSourceMappingsApi } from '../../../lib/api/researchSourceMappings.js';
import { reportError } from '../../../lib/log';
import SuperAdminOnlyNotice from '../../hq/SuperAdminOnlyNotice';
import {
  DECISION_LABEL, FILTER_OPTIONS, KIND_LABEL, SENTENCES, SHARED_WEBSITE, filterWord, outcomeLabel, pageLine, readFailure, rememberRows, words,
} from './mappingModel';
import ConsoleTabs from './ConsoleTabs';
import BulkMapping from './BulkMapping';
import { ConsoleHeader, Crumb, Panel, Table, btn, foot, inputCls, linkCls, mono } from './consoleKit';

const FILTERS = [['source', 'Source'], ['kind', 'Kind'], ['decision', 'Decision'], ['outcome', 'Outcome'], ['flag', 'Flag']];
const report = () => reportError('researchSourceMappings:list', new Error(SENTENCES.unexpected()));

export default function StagedRecords() {
  const [filters, setFilters] = useState({});
  const [offset, setOffset] = useState(0);
  const [read, setRead] = useState({ state: 'loading', data: null });
  const [sources, setSources] = useState([]);
  const [bulk, setBulk] = useState(false);
  const opener = useRef(null);
  const heading = useRef(null);

  const load = useCallback(async () => {
    setRead((r) => ({ ...r, state: 'loading' }));
    try {
      const data = await researchSourceMappingsApi.list({ ...filters, offset });
      rememberRows(data?.records);
      setRead({ state: 'ok', data });
    } catch (e) {
      const kind = readFailure(e);
      if (kind === 'unavailable' && Number(e?.status) >= 500) report();
      setRead({ state: kind === 'refused' ? 'refused' : 'unavailable', data: null });
    }
  }, [filters, offset]);
  useEffect(() => { load(); }, [load]);

  // The source keys come from the report's summary (counts only); without it the filter offers All.
  useEffect(() => {
    let live = true;
    researchSourceMappingsApi.report().then((r) => {
      if (live) setSources((r?.summary?.sources ?? []).map((s) => s.source_key).filter((k) => typeof k === 'string'));
    }).catch(() => {});
    return () => { live = false; };
  }, []);

  if (read.state === 'refused') return <SuperAdminOnlyNotice />;
  const data = read.data;
  const rows = Array.isArray(data?.records) ? data.records : [];
  const flagCodes = [...new Set([SHARED_WEBSITE, ...rows.flatMap((r) => (Array.isArray(r.flags) ? r.flags : []))])].sort();
  const options = { source: sources, kind: FILTER_OPTIONS.kind, decision: FILTER_OPTIONS.decision, outcome: FILTER_OPTIONS.outcome, flag: flagCodes };
  const set = (key, value) => { setOffset(0); setFilters((f) => { const n = { ...f }; if (value) n[key] = value; else delete n[key]; return n; }); };
  const active = FILTERS.filter(([k]) => filters[k]);

  return (
    <div className="mx-auto grid w-full max-w-[1200px] gap-4 px-4 py-6 sm:px-6" data-testid="source-import-records">
      <Crumb tail="Staged records" />
      <ConsoleHeader
        title="Staged records"
        sub="Source records exactly as captured, each decided before anything reaches the directory. A source record is not a fund."
        action={<button ref={opener} type="button" className={btn} onClick={() => setBulk(true)}>Map from a file</button>}
      />
      <ConsoleTabs current="records" />

      <div role="group" aria-label="Filters" className="grid gap-2 sm:grid-cols-5">
        {FILTERS.map(([key, label]) => (
          <label key={key} className="grid gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
            {label}
            <select className={inputCls} value={filters[key] ?? ''} onChange={(e) => set(key, e.target.value)} data-testid={`source-import-filter-${key}`}>
              <option value="">{key === 'flag' ? 'Any' : 'All'}</option>
              {options[key].map((c) => <option key={c} value={c}>{filterWord(key, c)}</option>)}
            </select>
          </label>
        ))}
      </div>
      <p className={foot}>No free-text search and no export: records are found by source, kind, decision, outcome and flag.</p>
      {active.length ? (
        <div className="flex flex-wrap items-center gap-2" data-testid="source-import-filter-chips">
          <span className={foot}>Filtered by</span>
          {active.map(([k, label]) => (
            <button key={k} type="button" className={btn} onClick={() => set(k, '')} aria-label={`Remove filter ${label}: ${filterWord(k, filters[k])}`}>
              {label}: {filterWord(k, filters[k])} <span aria-hidden="true">✕</span>
            </button>
          ))}
          <button type="button" className={linkCls} onClick={() => { setOffset(0); setFilters({}); }}>Clear all</button>
        </div>
      ) : null}

      <Panel
        title={read.state === 'ok' ? `Staged records · ${Number(data?.total ?? 0).toLocaleString('en-US')}${active.length ? ' match' : ''}` : 'Staged records'}
        testId="source-import-records-list"
      >
        <h2 ref={heading} tabIndex={-1} className="sr-only">Results</h2>
        {read.state === 'loading' ? (
          <div className="grid gap-2" aria-busy="true">
            {[0, 1, 2, 3, 4].map((i) => <span key={i} className="block h-5 w-full animate-pulse rounded bg-axal-ground dark:bg-gray-800" />)}
            <p role="status" className={foot}>Loading staged records…</p>
          </div>
        ) : null}
        {read.state === 'unavailable' ? <DataState state="unavailable" what="Staged records" claim="This is not a claim that nothing is staged." onRetry={load} retryLabel="Try again" announce="always" /> : null}
        {read.state === 'ok' && !rows.length ? (
          <div className="py-3" data-testid="source-import-records-zero">
            <p className="text-[14px] text-axal-ink dark:text-gray-100"><b className={mono}>0</b> staged records {active.length ? 'match these filters' : 'are staged'}.</p>
            <p className={foot}>A zero here is a value: the store was read and nothing matches.</p>
          </div>
        ) : null}
        {read.state === 'ok' && rows.length ? (
          <>
            <Table
              caption="Staged records"
              testId="source-import-records-table"
              columns={[
                { key: 'label', label: 'Label · from the name column' }, { key: 'id', label: 'Store id' }, { key: 'source', label: 'Source' },
                { key: 'kind', label: 'Kind' }, { key: 'decision', label: 'Decision' }, { key: 'outcome', label: 'Outcome' },
                { key: 'flags', label: '# Flags', num: true }, { key: 'candidates', label: '# Candidates', num: true },
              ]}
              rows={rows.map((r) => ({
                key: r.record_id,
                label: <Link className={linkCls} to={`/research/source-imports/records/${r.record_id}`}>{r.label ?? <Unrecorded reason="No name column, or its cell is blank" />}</Link>,
                id: <span className={mono}>{r.record_id}</span>,
                source: r.source_key,
                kind: r.kind ? words(KIND_LABEL, r.kind) : <Unrecorded reason="No decision has said what this record is">Kind not decided</Unrecorded>,
                decision: r.decision ? words(DECISION_LABEL, r.decision) : DECISION_LABEL.none,
                outcome: outcomeLabel(r),
                flags: Array.isArray(r.flags) ? r.flags.length : <Unrecorded />,
                candidates: Number.isFinite(r.candidates) ? r.candidates : <Unrecorded />,
              }))}
            />
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <span className={foot}>{pageLine({ offset: data.offset ?? 0, count: rows.length, total: data.total ?? 0 })}. No private field appears in this list.</span>
              <span className="flex gap-2">
                <button type="button" className={btn} aria-disabled={!(data.offset > 0)} onClick={() => { if (data.offset > 0) { setOffset(Math.max(0, data.offset - 100)); heading.current?.focus?.(); } }}>Previous</button>
                <button type="button" className={btn} aria-disabled={!Number.isSafeInteger(data.next_offset)} onClick={() => { if (Number.isSafeInteger(data.next_offset)) { setOffset(data.next_offset); heading.current?.focus?.(); } }}>Next</button>
              </span>
            </div>
          </>
        ) : null}
      </Panel>

      {bulk ? <BulkMapping returnFocusTo={opener} onClose={(changed) => { setBulk(false); if (changed) load(); }} /> : null}
    </div>
  );
}

