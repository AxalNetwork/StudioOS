/**
 * D7753 part 2 (#7753) — `/research/source-imports/report`: the reconciliation report (FND-I12) over
 * `GET /mappings/report` (D7746), and the five outcomes by source that Runs and sources shows (FND-I01).
 *
 * Every figure is the Worker's: per source and kind the five outcomes and the two unresolved sub-counts, summing to
 * the staged total, and per source what is stored against the newest manifest that names it. The page counts
 * nothing; it only checks that the Worker's figures add up and says so. A figure the Worker did not send reads Not
 * recorded, never 0; a failed read reads Unavailable with Try again. The export holds the summary counts only: no
 * record id, no run id, no label. These are source records, not funds.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { DataState, Unrecorded } from '../../../ui';
import { researchSourceMappingsApi } from '../../../lib/api/researchSourceMappings.js';
import { reportError } from '../../../lib/log';
import SuperAdminOnlyNotice from '../../hq/SuperAdminOnlyNotice';
import { KIND_LABEL, SENTENCES, readFailure, reportSources, summaryExport, words } from './mappingModel';
import ConsoleTabs from './ConsoleTabs';
import { ConsoleHeader, Crumb, Panel, Table, btn, foot, linkCls, mono } from './consoleKit';

const report = () => reportError('researchSourceMappings:report', new Error(SENTENCES.unexpected()));
const nr = (v) => (v === null || v === undefined ? <Unrecorded /> : v);
const agreeWord = (a) => (a === true ? 'Adds up' : a === false ? 'Does not add up' : <Unrecorded reason="A count was not sent" />);

const OUTCOME_COLUMNS = [
  { key: 'created', label: '# Created', num: true }, { key: 'linked', label: '# Linked', num: true },
  { key: 'retained_private', label: '# Retained privately', num: true }, { key: 'no_decision', label: '# Unresolved · no decision', num: true },
  { key: 'awaiting_promotion', label: '# Unresolved · awaiting promotion', num: true }, { key: 'rejected', label: '# Rejected', num: true },
  { key: 'staged', label: '# Staged', num: true }, { key: 'agrees', label: 'Sum' },
];
const outcomeRow = (key, name, t, agrees) => ({
  key, name, created: nr(t.created), linked: nr(t.linked), retained_private: nr(t.retained_private), no_decision: nr(t.no_decision),
  awaiting_promotion: nr(t.awaiting_promotion), rejected: nr(t.rejected), staged: nr(t.staged), agrees: agreeWord(agrees),
});

/** The report's read: loading, ok, unavailable or refused. */
export function useMappingReport() {
  const [read, setRead] = useState({ state: 'loading', data: null });
  const load = useCallback(async () => {
    setRead((r) => ({ ...r, state: 'loading' }));
    try {
      setRead({ state: 'ok', data: await researchSourceMappingsApi.report() });
    } catch (e) {
      const kind = readFailure(e);
      if (kind === 'unavailable' && Number(e?.status) >= 500) report();
      setRead({ state: kind === 'refused' ? 'refused' : 'unavailable', data: null });
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  return [read, load];
}

/** The five outcomes per source, as the Worker counted them (FND-I01 and FND-I12). */
export function OutcomesBySource({ read, onRetry, testId = 'source-imports-outcomes' }) {
  if (read.state === 'loading') {
    return (
      <div className="grid gap-2" aria-busy="true">
        {[0, 1, 2].map((i) => <span key={i} className="block h-4 w-full animate-pulse rounded bg-axal-ground dark:bg-gray-800" />)}
        <p role="status" className={foot}>Counting outcomes…</p>
      </div>
    );
  }
  if (read.state !== 'ok') {
    return <DataState state="unavailable" what="The five outcomes" claim="The outcomes could not be counted, so no sum is shown." onRetry={onRetry} retryLabel="Try again" announce="always" />;
  }
  const sources = reportSources(read.data?.summary);
  if (!sources.length) return <p className="text-[13px] text-axal-ink dark:text-gray-100" data-testid={`${testId}-empty`}>Nothing is staged, so there is no outcome to count.</p>;
  return (
    <Table
      caption="Five outcomes by source"
      testId={testId}
      columns={[{ key: 'name', label: 'Source' }, ...OUTCOME_COLUMNS]}
      rows={sources.map((s) => outcomeRow(s.source_key, s.source_key, s.records, s.agrees))}
    />
  );
}

function download(text) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'source-import-summary-counts.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export default function SourceImportReport() {
  const [read, load] = useMappingReport();
  if (read.state === 'refused') return <SuperAdminOnlyNotice />;
  const summary = read.data?.summary;
  const sources = read.state === 'ok' ? reportSources(summary) : [];
  return (
    <div className="mx-auto grid w-full max-w-[1200px] gap-4 px-4 py-6 sm:px-6" data-testid="source-import-report">
      <Crumb tail="Report" />
      <ConsoleHeader
        title="Reconciliation report"
        sub="Every staged record in exactly one of five outcomes, by source and kind. These are source records, not funds: the same organisation can appear more than once."
        action={read.state === 'ok' && sources.length ? <button type="button" className={btn} onClick={() => download(summaryExport(summary))}>Export summary counts</button> : null}
      />
      <ConsoleTabs current="report" />

      <Panel title="Five outcomes · by source" testId="source-import-report-five">
        <OutcomesBySource read={read} onRetry={load} testId="source-import-report-outcomes" />
        <p className={`mt-2 ${foot}`}>"Retained privately": stored, never served. A Create is Unresolved · awaiting promotion until it is promoted. <Link className={linkCls} to="/research/source-imports/records">Open the staged records</Link>.</p>
      </Panel>

      {read.state === 'ok' && !sources.length ? (
        <Panel title="Nothing to report">
          <p className="text-[13px] text-axal-ink dark:text-gray-100">No run has been applied, so there is nothing to report.</p>
          <Link className={linkCls} to="/research/source-imports">Choose a file on Runs and sources</Link>
        </Panel>
      ) : null}

      {sources.map((s) => (
        <Panel key={s.source_key} title={`Source ${s.source_key}`} testId={`source-import-report-${s.source_key}`}>
          <div className="grid gap-4">
            <div>
              <h3 className="mb-1 text-[13px] font-extrabold text-axal-ink dark:text-gray-100">By kind</h3>
              {s.kinds.length ? (
                <Table
                  caption={`Source ${s.source_key} by kind`}
                  columns={[{ key: 'name', label: 'Kind' }, ...OUTCOME_COLUMNS]}
                  rows={s.kinds.map((k) => outcomeRow(k.kind, words(KIND_LABEL, k.kind), k, k.agrees))}
                />
              ) : <Unrecorded reason="The Worker sent no kind rows for this source" reasonVisible />}
              <p className={`mt-1 ${foot}`}>A company, a funding round or an individual is never created or linked here, by design.</p>
            </div>
            <div>
              <h3 className="mb-1 text-[13px] font-extrabold text-axal-ink dark:text-gray-100">Stored against the manifest</h3>
              <Manifest m={s.manifest} />
            </div>
          </div>
        </Panel>
      ))}

      {read.state === 'ok' && sources.length ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <Panel title="Held privately and flags">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px] text-axal-ink dark:text-gray-100">
              <dt className={foot}>Columns held privately</dt><dd><Unrecorded reason="The report route does not count held columns; contact columns are withheld before upload" reasonVisible /></dd>
              <dt className={foot}>Flags by rule</dt><dd><Unrecorded reason="Flag counts per rule are #7747's, not served yet" reasonVisible /></dd>
            </dl>
          </Panel>
          <Panel title="Decisions without a staged record">
            <p className={`${mono} text-axal-ink dark:text-gray-100`}>{nr(typeof summary?.links_without_staged_record === 'number' ? summary.links_without_staged_record : null)}</p>
            <p className={foot}>Decisions whose record was later removed. They stay, with their history.</p>
          </Panel>
        </div>
      ) : null}
      <p className={foot}>The export gives the summary counts only: no record id, no run id, no label.</p>
    </div>
  );
}

function Manifest({ m }) {
  if (!m) return <Unrecorded reason="No run's manifest names this source" reasonVisible />;
  const match = (v) => (v === true ? 'Matches' : v === false ? 'Differs' : <Unrecorded reason="The run recorded no cell count" />);
  return (
    <>
      <Table
        caption="Stored against the manifest"
        columns={[{ key: 'what', label: 'What' }, { key: 'expected', label: '# In the manifest', num: true }, { key: 'stored', label: '# Stored', num: true }, { key: 'match', label: 'Check' }]}
        rows={[
          { key: 'r', what: 'Records staged', expected: nr(m.records?.expected), stored: nr(m.records?.staged), match: match(m.records?.matches) },
          { key: 'v', what: 'Record versions stored', expected: '', stored: nr(m.records?.stored_versions), match: '' },
          { key: 'c', what: 'Columns', expected: nr(m.columns?.expected), stored: nr(m.columns?.stored), match: match(m.columns?.matches) },
          { key: 'x', what: 'Cells · stored + withheld + blank', expected: nr(m.cells?.expected), stored: nr(m.cells?.counted), match: match(m.cells?.matches) },
        ]}
      />
      <p className={`mt-1 ${foot}`}>
        Describes run{' '}
        {typeof m.run_uid === 'string' ? <Link className={`${linkCls} ${mono}`} to={`/research/source-imports/runs/${encodeURIComponent(m.run_uid)}`}>{m.run_uid.slice(0, 8)}</Link> : <Unrecorded />}
        {m.run_status ? ` · ${m.run_status}` : ''}
      </p>
    </>
  );
}
