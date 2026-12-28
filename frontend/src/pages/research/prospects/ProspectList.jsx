/**
 * D7857 (#7857, boards RCN-02, RCN-07, RCN-08 and RCN-09) — `/research/prospects`, the caller's partnership
 * prospects. Overdue first by due date; no score and no rank.
 *
 * The Worker answers pages in the order they were last changed and filters by status only, so the whole
 * list is read page by page and sorted, counted and filtered here. One failed page fails the read: it says
 * Unavailable with Try again, never a short or an empty list. Below 1024px each prospect is a card.
 */
import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import WorkspaceShell from '../../../workspaces/WorkspaceShell';
import { WorkerRail } from '../../../ui';
import { DataState, StateChip, Unrecorded } from '../../../ui/Honesty';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth.js';
import { researchPartnershipProspectsApi } from '../../../lib/api/researchPartnershipProspects.js';
import { STATUSES, companyName, countLine, listView, objectiveWords, prospectPath, readAll, renamedWords } from './prospectsRead.js';
import { BTN, CARD, Due, EYEBROW, INPUT, LINK, MUTED, OnlyYou, SMALL, Standing, StateBadge, StatusBadge, useRead } from './prospectUi.jsx';

const readTime = (at) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(at);

function save(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoked later: revoking at once races the download in Safari.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The Worker exports every prospect the caller keeps, whatever the filters show, so the button says "all". */
function ExportAll({ total }) {
  const [state, setState] = useState({ busy: false, words: null, failed: false });
  const run = async () => {
    if (state.busy) return;
    setState({ busy: true, words: null, failed: false });
    try {
      const file = await researchPartnershipProspectsApi.exportCsv();
      save(file.blob, file.filename);
      setState({ busy: false, words: `Exported ${file.filename}.`, failed: false });
    } catch (e) {
      const refused = Number(e?.status) >= 400 && Number(e?.status) < 500;
      setState({ busy: false, words: refused && e.message ? `${e.message} No file was made.` : 'The export did not finish. No file was made. Press it again to retry.', failed: true });
    }
  };
  return (
    <>
      <button type="button" className={BTN} onClick={run} aria-busy={state.busy || undefined} data-testid="prospects-export">{state.busy ? 'Exporting…' : `Export all your prospects · ${total} ${total === 1 ? 'row' : 'rows'} · CSV`}</button>
      {state.words ? <span role={state.failed ? 'alert' : 'status'} className={MUTED} data-testid="prospects-export-said">{state.words}</span> : null}
    </>
  );
}

function Company({ prospect }) {
  const renamed = renamedWords(prospect.company);
  return (
    <span className="flex min-w-0 flex-col items-start gap-1">
      <Link className={`${LINK} break-words max-lg:inline-flex max-lg:min-h-[44px] max-lg:items-center`} to={prospectPath(prospect.uid)} data-testid="prospect-link">{companyName(prospect)}</Link>
      {renamed ? <span className={SMALL} data-testid="prospect-renamed">{renamed}</span> : null}
      <Standing company={prospect.company} />
    </span>
  );
}
const Next = ({ prospect }) => (prospect.next_action ? <span className="break-words">{prospect.next_action}</span> : <Unrecorded size="sm" />);

const HEAD = ['Company', 'Objective', 'Partnership state', 'Status', 'Owner', 'Next action', 'Due'];
function Table({ rows }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-axal-hairline bg-white dark:border-gray-700 dark:bg-gray-900">
      <table className="w-full min-w-[760px] border-collapse text-left text-[12.5px] text-axal-ink dark:text-gray-100" data-testid="prospects-table">
        <caption className="sr-only">Your partnership prospects, overdue first</caption>
        <thead className="bg-axal-ground dark:bg-gray-800">
          <tr>{HEAD.map((h) => <th key={h} scope="col" className={`px-3 py-2 ${EYEBROW}`}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.uid} className="border-t border-axal-hairline align-top dark:border-gray-800" data-testid={`prospect-row-${p.uid}`}>
              <th scope="row" className="px-3 py-2.5 font-normal"><Company prospect={p} /></th>
              <td className="max-w-[180px] break-words px-3 py-2.5">{objectiveWords(p)}</td>
              <td className="px-3 py-2.5"><StateBadge value={p.partnership_state} label={p.partnership_state_label} /></td>
              <td className="px-3 py-2.5"><StatusBadge prospect={p} /></td>
              <td className="px-3 py-2.5">You</td>
              <td className="max-w-[220px] px-3 py-2.5"><Next prospect={p} /></td>
              <td className="px-3 py-2.5"><Due prospect={p} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function Cards({ rows }) {
  return (
    <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 md:grid-cols-2" data-testid="prospects-cards">
      {rows.map((p) => (
        <li key={p.uid} className={CARD} data-testid={`prospect-row-${p.uid}`}>
          <Company prospect={p} />
          <dl className="m-0 grid grid-cols-[120px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[12.5px] text-axal-ink dark:text-gray-100">
            <dt className={MUTED}>Objective</dt><dd className="m-0 break-words">{objectiveWords(p)}</dd>
            <dt className={MUTED}>Partnership state</dt><dd className="m-0"><StateBadge value={p.partnership_state} label={p.partnership_state_label} /></dd>
            <dt className={MUTED}>Status</dt><dd className="m-0"><StatusBadge prospect={p} /></dd>
            <dt className={MUTED}>Owner</dt><dd className="m-0">You</dd>
            <dt className={MUTED}>Next action</dt><dd className="m-0"><Next prospect={p} /></dd>
            <dt className={MUTED}>Due</dt><dd className="m-0"><Due prospect={p} /></dd>
          </dl>
        </li>
      ))}
    </ul>
  );
}

export default function ProspectList({ role = 'founder' }) {
  const [read, retry] = useRead(() => readAll(researchPartnershipProspectsApi.list), 'list');
  const [filters, setFilters] = useState({ status: 'open', objective: '' });
  const narrow = usePhoneWidth();
  const ok = read.status === 'ok';
  const items = ok ? read.value.items : null;
  const view = useMemo(() => (items ? listView(items, filters) : null), [items, filters]);
  const total = ok ? read.value.total : null;
  const count = view && view.counts.all ? countLine(view.rows.length, filters.status, total) : '';

  return (
    <WorkspaceShell role={role} title="Partnership prospects" activeSlug="companies" ask={null}
      rail={<WorkerRail workspace="Research" role={role} note="Eadwyn does not read your prospects and proposes nothing here: it does not track a company or contact anyone." />}>
      <div className="flex flex-col gap-4" data-testid="partnership-prospects">
        <p className={`m-0 flex flex-wrap items-center gap-2 ${MUTED}`}>Companies you track as possible partners, each with one objective and a next action. <OnlyYou /></p>
        <div className="flex flex-wrap items-center gap-2">
          <Link className={BTN} to="/research/companies" data-testid="prospects-find">Find companies</Link>
          {ok && total ? <ExportAll total={total} /> : null}
        </div>
        <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
          <fieldset className="m-0 flex min-w-0 flex-wrap items-center gap-1 border-0 p-0 max-sm:w-full">
            <legend className={`${EYEBROW} mb-1 p-0`}>Status</legend>
            {STATUSES.map(([key, label]) => (
              <label key={key} className={`${BTN} cursor-pointer max-sm:flex-1 has-[:checked]:border-violet-600 has-[:checked]:bg-violet-50 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-violet-600 dark:has-[:checked]:border-violet-400 dark:has-[:checked]:bg-violet-500/15`}>
                <input type="radio" className="sr-only" name="prospect-status" value={key} checked={filters.status === key} onChange={() => setFilters((f) => ({ ...f, status: key }))} data-testid={`prospects-status-${key}`} />
                {label}{view ? ` · ${view.counts[key]}` : ''}
              </label>
            ))}
          </fieldset>
          <label className="flex min-w-[190px] flex-col gap-1 max-sm:w-full">
            <span className={EYEBROW}>Objective</span>
            <select className={INPUT} value={filters.objective} onChange={(e) => { const { value } = e.target; setFilters((f) => ({ ...f, objective: value })); }} data-testid="prospects-objective">
              <option value="">All objectives{view ? ` · ${view.inStatus}` : ''}</option>
              {(view?.objectives || []).map((o) => <option key={o.key} value={o.key}>{o.label} · {o.n}</option>)}
            </select>
          </label>
        </div>
        <p className={`m-0 ${SMALL}`} data-testid="prospects-count">
          <span role="status">{count}</span>{count ? <> Sorted by due date, overdue first · read {readTime(read.at)}</> : null}
        </p>
        {ok && !read.value.complete ? <p className={`m-0 flex flex-wrap items-center gap-2 ${MUTED}`} data-testid="prospects-partial"><StateChip kind="partial" /> {items.length} of your {total} prospects are listed here: the ones changed last.</p> : null}
        {read.status === 'loading' ? <p role="status" className={`m-0 ${MUTED}`} data-testid="prospects-loading">Loading your prospects…</p> : null}
        {read.status === 'refused' ? <DataState state="refused" size="block" claim={read.message || 'Partnership prospects is open to Founder and Advisor licences.'} data-testid="prospects-refused" /> : null}
        {read.status === 'failed' || read.status === 'not_found' ? (
          <DataState state="unavailable" size="block" claim="Your prospects did not load. This is not an empty list. Companies and the profile still work." onRetry={retry} retryLabel="Try again" data-testid="prospects-unavailable" />
        ) : null}
        {view && !view.counts.all ? (
          <section className={CARD} data-testid="prospects-empty">
            <p className="m-0 text-[13.5px] text-axal-ink dark:text-gray-100">You track no partnership prospect yet. Track one from a company profile.</p>
          </section>
        ) : null}
        {view && view.counts.all && !view.rows.length ? <p className={`m-0 ${MUTED}`} data-testid="prospects-none-match">No prospect matches these filters. Choose All and All objectives to see every one.</p> : null}
        {view && view.rows.length ? (narrow ? <Cards rows={view.rows} /> : <Table rows={view.rows} />) : null}
        <p className={`m-0 ${SMALL}`}>A prospect records your interest in a company. It does not say a partnership exists or that anyone was contacted. A company that was renamed keeps the name you saved, with its current name beside it.</p>
      </div>
    </WorkspaceShell>
  );
}
