import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { adminFormationCasesApi } from '../../../lib/api/adminFormationCases.js';
import { formationCatalogueApi } from '../../../lib/api/formationCatalogue.js';
import { DataState, StateChip, usePhoneWidth } from '../../../ui';
import { Chip, Pill, Select, useRead } from '../lab/labParts';
import { dataOf, isFailed, isLoading, isStale } from '../lab/labDesksModel';
import FormationShell, { FormationRefused, useBranchRefusal } from './FormationShell';
import { BTN, BTN_P, CARD, MONO, Rows, SUB } from './formationEditorParts';
import { Band, CaseName, CaseNames, Glyph } from './formationConsoleParts';
import {
  INTENTS, ROUTES, TRACKS, VIEWS, countryText, daysText, filterChoices, formName, isRefused, ownerState, partnerText, partyLabel,
  queueParams, showing, stageLine, viewCount, viewLabel, words,
} from './formationConsoleModel';

/**
 * D6701 (#6701) — HQI-01, Programs › Formation › Cases: the queue. Every
 * incorporation case in one list, legacy and new, with the Worker's saved
 * views and exact counts (`GET /api/admin/formation/cases`, D6697).
 *
 * The view, the filters and the page live in the address, so Back and a
 * shared link come to the same rows. The Worker filters, counts and pages;
 * nothing is filtered or counted here. Its order is the oldest case first and
 * it takes no sort and no search, so neither is offered.
 */
const VIEW_KEYS = VIEWS.map((v) => v.key);
const FILTERS = ['country', 'partner', 'route', 'track'];

export default function FormationQueue() {
  return useBranchRefusal() ? <FormationRefused branch /> : <Queue />;
}

function Queue() {
  const phone = usePhoneWidth();
  const [params, setParams] = useSearchParams();
  const [tick, setTick] = useState(0);
  const again = () => setTick((t) => t + 1);
  const view = VIEW_KEYS.includes(params.get('view')) ? params.get('view') : 'all';
  const filters = Object.fromEntries(FILTERS.map((k) => [k, params.get(k) || '']));
  const page = Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1);
  const filterKey = FILTERS.map((k) => filters[k]).join('|');
  const key = `${view}|${filterKey}|${page}`;

  const read = useRead(`formation-queue:${key}`, tick, async () => ({ key, filterKey, reply: await adminFormationCasesApi.list(queueParams({ view, page, ...filters })) }));
  const oldest = useRead('formation-queue-oldest', tick, () => adminFormationCasesApi.list({ view: 'waiting_on_hq', limit: 1 }));
  const catalogue = useRead('formation-queue-forms', 0, () => formationCatalogueApi.get());

  if (isRefused(read)) return <FormationRefused />;

  // Rows answered for another view or filter are never drawn under this one.
  const got = dataOf(read);
  const same = got?.key === key;
  const reply = same ? got.reply : null;
  const counts = got?.filterKey === filterKey ? got.reply : null;
  const rows = same ? read : { status: read.status === 'error' ? 'error' : 'loading', data: null, error: read.error };
  const forms = dataOf(catalogue)?.forms || [];

  const go = (next) => setParams((prev) => {
    const p = new URLSearchParams(prev);
    if (!('page' in next)) p.delete('page');
    for (const [k, v] of Object.entries(next)) { if (v && v !== 'all') p.set(k, String(v)); else p.delete(k); }
    return p;
  }, { replace: true });

  return (
    <FormationShell cases={counts ? { status: 'ready', data: counts } : { status: rows.status, data: null, error: rows.error }} actions={<OpenOldest read={oldest} />}>
      <div role="group" aria-label="Saved views" className="relative flex gap-2 overflow-x-auto pb-1 lg:flex-wrap" data-testid="formation-views">
        {VIEWS.map((v) => {
          const n = viewCount(counts, v.key);
          return (
            <Chip key={v.key} on={view === v.key} onClick={() => go({ view: v.key })} testId={`formation-view-${v.key}`}>
              {v.label}
              {n !== null ? <span className="font-mono tabular-nums">{n}</span>
                : counts || isFailed(rows) ? <span title="This count could not be read" className="font-mono"><span aria-hidden="true">—</span><span className="sr-only">count unavailable</span></span> : null}
            </Chip>
          );
        })}
      </div>
      <Filters filters={filters} rows={reply?.items || []} forms={forms} onChange={go} />
      <section className={CARD} aria-label={`Formation cases · ${viewLabel(view)}`} data-testid="formation-queue">
        <QueueBody rows={rows} view={view} filtered={Boolean(filterKey.replace(/\|/g, ''))} forms={forms} phone={phone} onRetry={again} onPage={(n) => go({ page: n > 1 ? n : '' })} />
      </section>
      <p className={SUB}>
        Partner late waits on a partner for more than 7 days. Closing has a recorded registration. A case can be in more than one view.
        Ages are whole days since the case entered its stage.
      </p>
    </FormationShell>
  );
}

/** The page's one primary action: the oldest case waiting on HQ, or why there is none to open. */
function OpenOldest({ read }) {
  const row = dataOf(read)?.items?.[0];
  if (row) {
    const age = daysText(row.stage_age_days);
    return (
      <Link to={`/admin/formation/cases/${encodeURIComponent(row.uid)}`} className={BTN_P} data-testid="formation-open-oldest">
        Open oldest waiting on HQ{age ? ` · ${age}` : ''}
      </Link>
    );
  }
  const why = isLoading(read) ? 'Reading…' : isFailed(read) ? 'The oldest case could not be read' : 'No case waits on HQ';
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button type="button" className={BTN_P} disabled aria-describedby="formation-open-oldest-why" data-testid="formation-open-oldest">Open oldest waiting on HQ</button>
      <span id="formation-open-oldest-why" className={SUB} data-testid="formation-open-oldest-why">{why}</span>
    </span>
  );
}

function Filters({ filters, rows, forms, onChange }) {
  const countries = filterChoices([...forms.map((f) => f.jurisdiction?.country), ...rows.map((r) => r.country)], filters.country);
  const partners = filterChoices(rows.map((r) => r.partner_id), filters.partner);
  const any = (label, options) => [{ value: '', label: `${label}: any` }, ...options];
  return (
    <div role="group" aria-label="Filters" className="flex flex-wrap gap-2" data-testid="formation-filters">
      <Select label="Country" value={filters.country} onChange={(v) => onChange({ country: v })} testId="formation-filter-country"
        options={any('Country', countries.map((c) => ({ value: c, label: countryText(c) })))} />
      <Select label="Partner" value={filters.partner} onChange={(v) => onChange({ partner: v })} testId="formation-filter-partner"
        options={any('Partner', partners.map((p) => ({ value: p, label: partnerText(rows.find((r) => String(r.partner_id) === p) || { partner_id: p }) })))} />
      <Select label="Route" value={filters.route} onChange={(v) => onChange({ route: v })} testId="formation-filter-route"
        options={any('Route', Object.entries(ROUTES).map(([value, label]) => ({ value, label })))} />
      <Select label="Track" value={filters.track} onChange={(v) => onChange({ track: v })} testId="formation-filter-track"
        options={any('Track', Object.entries(TRACKS).map(([value, label]) => ({ value, label })))} />
      {Object.values(filters).some(Boolean) ? (
        <button type="button" className={BTN} onClick={() => onChange({ country: '', partner: '', route: '', track: '' })} data-testid="formation-filters-clear">Clear filters</button>
      ) : null}
    </div>
  );
}

const COLS = [
  { key: 'case', label: 'Case' }, { key: 'form', label: 'Country · form' }, { key: 'stage', label: 'Stage' },
  { key: 'waiting', label: 'Waiting on' }, { key: 'age', label: 'Age in this stage' }, { key: 'owner', label: 'HQ owner' },
  { key: 'partner', label: 'Partner' }, { key: 'open', label: 'Open' },
];

function QueueBody({ rows, view, filtered, forms, phone, onRetry, onPage }) {
  if (isLoading(rows)) return <div className="p-4" data-testid="formation-queue-loading"><DataState size="block" state="loading" /></div>;
  if (isFailed(rows)) {
    return (
      <div className="p-4" data-testid="formation-queue-unavailable">
        <DataState size="block" state="unavailable" what="The formation cases"
          claim="This is not a claim that none are waiting." onRetry={onRetry} retryLabel="Try again" />
      </div>
    );
  }
  const reply = dataOf(rows).reply;
  const items = reply.items || [];
  const at = showing(reply);
  if (!items.length) {
    const none = view === 'all' && !filtered;
    return (
      <div className="px-4 py-6" data-testid="formation-queue-empty">
        <p className="m-0 text-[14px] font-bold text-axal-ink dark:text-gray-100">{none ? 'No formation cases yet' : `No case in ${viewLabel(view)}${filtered ? ' with these filters' : ''}`}</p>
        <p className={SUB}>{none ? 'A case opens when a founder starts an incorporation. This is a measured 0.' : 'This is a measured 0.'}</p>
      </div>
    );
  }
  return (
    <>
      {isStale(rows) ? (
        <p role="status" className="m-0 flex flex-wrap items-center gap-2 px-4 py-2.5 text-[12px] font-semibold text-amber-800 dark:text-amber-300" data-testid="formation-queue-stale">
          These cases could not be read again. What follows is from the last read. <button type="button" className={BTN} onClick={onRetry} data-testid="formation-queue-stale-retry">Try again</button>
        </p>
      ) : null}
      <div className="lg:overflow-x-auto">
        <Rows cols={COLS} rows={items.map((r) => ({ key: r.uid, testId: `formation-row-${r.uid}`, cells: cells(r, forms, reply.names_unreadable) }))} phone={phone}
          caption={`Formation cases · ${viewLabel(view)}`} testId="formation-queue-rows" />
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-axal-hairline px-4 py-2.5 dark:border-gray-700">
        <span className={SUB} data-testid="formation-queue-foot">
          Showing <span className={MONO}>{at.from}–{at.to}</span> of <span className={MONO}>{at.total}</span> · exact count · oldest case first
          {reply.truncated ? ` · only the first ${reply.read_cap} cases were read, so every count stops there` : ''}
        </span>
        {at.pages > 1 ? (
          <span className="flex items-center gap-2">
            <button type="button" className={BTN} disabled={at.page <= 1} onClick={() => onPage(at.page - 1)} data-testid="formation-queue-prev">Previous</button>
            <span className={SUB}>Page {at.page} of {at.pages}</span>
            <button type="button" className={BTN} disabled={at.page >= at.pages} onClick={() => onPage(at.page + 1)} data-testid="formation-queue-next">Next</button>
          </span>
        ) : null}
      </footer>
    </>
  );
}

const OWNER = { you: ['violet', '●', 'You'], assigned: ['muted', '●', 'Assigned'], unassigned: ['amber', '▲', 'Unassigned'] };

function cells(r, forms, unreadable) {
  const s = stageLine(r);
  const [tone, glyph, word] = OWNER[ownerState(r)];
  return {
    case: (
      <span className="flex flex-col gap-0.5">
        <CaseNames row={r} unreadable={unreadable} testId={`formation-names-${r.uid}`} />
        <Link to={`/admin/formation/cases/${encodeURIComponent(r.uid)}`} className="break-all text-[12.5px] font-semibold text-axal-violet hover:underline dark:text-violet-300">{r.uid}</Link>
        <span className={SUB}>{INTENTS[r.intent] || words(r.intent) || 'Subject not recorded'}</span>
        {r.legacy ? <span><Pill testId={`formation-legacy-${r.uid}`}>Legacy order</Pill></span> : null}
      </span>
    ),
    form: r.country || r.form_key
      ? <span className="flex flex-col"><span>{countryText(r.country) || <StateChip kind="not_recorded" label="Country not recorded" />}</span><span className={SUB}>{formName(r, forms) || 'Form not chosen'}</span></span>
      : <StateChip kind="not_recorded" label="Not chosen" />,
    stage: <span className="flex flex-col"><span className="font-semibold">{s.top}</span><span className={SUB}>{s.name}</span></span>,
    waiting: r.closed
      ? <span>Closed · {(words(r.close_reason) || 'reason not recorded').toLowerCase()}</span>
      : <span className="flex flex-col gap-0.5"><Glyph party={r.waiting_on}>{partyLabel(r.waiting_on)}</Glyph>{r.on_hold ? <span><Pill tone="amber" glyph="❚❚">On hold</Pill></span> : null}</span>,
    age: Number.isFinite(r.stage_age_days)
      ? <span className="flex flex-col items-start gap-1"><span className={MONO}>{daysText(r.stage_age_days)}</span>{r.closed ? null : <Band band={r.stage_age_band} />}</span>
      : <StateChip kind="not_recorded" />,
    owner: <Pill tone={tone} glyph={glyph}>{word}</Pill>,
    partner: r.legacy ? <StateChip kind="not_applicable" />
      : r.partner_id != null ? <span className="flex flex-col items-start gap-0.5"><CaseName row={r} kind="partner" unreadable={unreadable} /><span className={SUB}>Partner #{r.partner_id}</span></span>
        : r.partner_offer_returned ? <Pill tone="amber" glyph="↩">Offer returned</Pill> : <StateChip kind="not_recorded" label="None yet" />,
    open: <Link to={`/admin/formation/cases/${encodeURIComponent(r.uid)}`} aria-label={`Open case ${r.uid}`} className={BTN}>Open</Link>,
  };
}
