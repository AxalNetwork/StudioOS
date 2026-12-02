import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Search } from 'lucide-react';
import { Card } from '../../ui';
import { Unreadable } from '../../ui/Honesty';
import { researchMarketsApi } from '../../lib/api/researchMarkets.js';
import { exportView } from '../../lib/csvExport.js';
import { ACCENT, accentLinkClass } from '../../workspaces/shellConfig.js';
import ZoneToolbar from '../../workspaces/ZoneToolbar.jsx';
import { useRead } from './MarketDirectoryZone';

/**
 * Research · Geographies (`/research/geographies`), to the Geography canvas
 * (`design/incoming/Research · Geography.dc.html`, D546). Issue #1080, D533.
 *
 * The countries the directories place a company or a fund in, with both
 * counts, from `GET /api/research/geographies`. A country is placed by the
 * crosswalk (`services/researchTaxonomy.ts`), by rule or by hand, never
 * guessed; what it cannot place is counted and said, not dropped.
 */

export const GEO_SORTS = [
  { value: 'company_count', label: 'Companies, most first' },
  { value: 'fund_count', label: 'Funds, most first' },
  { value: 'name', label: 'Name, A to Z' },
];

const fmt = (n) => Number(n).toLocaleString('en-US');
const LIMIT = 100;
const DEFAULT_SORT = GEO_SORTS[0].value;
const CSV_HEADER = ['Country', 'Code', 'Region', 'Companies', 'Funds'];

function readView(params) {
  const sort = params.get('sort');
  return {
    q: (params.get('q') || '').slice(0, 120),
    sort: GEO_SORTS.some((option) => option.value === sort) ? sort : DEFAULT_SORT,
    region: (params.get('region') || '').trim(),
  };
}

function writeView(params, view) {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(view)) {
    if (!value || (key === 'sort' && value === DEFAULT_SORT)) next.delete(key);
    else next.set(key, value);
  }
  return next;
}

function readRegionPages(total) {
  // The country catalogue is bounded. Read it without search or region so
  // that choosing a filter does not remove the other choices.
  const pages = [];
  for (let offset = LIMIT; offset < total && offset < 300; offset += LIMIT) {
    pages.push(researchMarketsApi.geographies({ sort: DEFAULT_SORT, limit: LIMIT, offset }));
  }
  return Promise.all(pages);
}

/** The country table for each state of its read. */
export function GeographiesList({ geos, filtered = false, onClear, reload, role }) {
  if (geos.status === 'loading') return <p className="text-[12px] text-axal-muted" role="status">Loading the countries…</p>;
  if (geos.status !== 'ready') return <Unreadable what="The countries" claim="This is not a sign the directories hold none." onRetry={reload} />;
  if (!geos.data?.total && filtered) return (
    <div className="flex items-center gap-3 text-[12.5px] text-axal-muted">
      <p>No country matches.</p>
      <button type="button" className={`${accentLinkClass(role)} font-semibold underline`} onClick={onClear}>Clear search</button>
    </div>
  );
  if (!geos.data?.total) return <p data-testid="geographies-empty" className="text-[12.5px] text-axal-muted">No directory company or fund has a country that maps yet.</p>;
  return (
    <>
      <p className="text-[12.5px] text-axal-muted">
        {fmt(geos.data.total)} {filtered ? 'countries match the filters.' : 'countries hold a directory company or fund.'}
        {' '}{fmt(geos.data.companies_unmapped)} companies and {fmt(geos.data.funds_unmapped)} funds name no country the crosswalk can place, so they are counted here and in no country.
      </p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[520px] text-left text-[12.5px]">
          <thead>
            <tr className="border-b border-axal-hairline text-[10.5px] font-bold uppercase tracking-[.07em] text-axal-faint dark:border-gray-800">
              <th className="py-2 pr-3">Country</th><th className="py-2 pr-3">Region</th>
              <th className="py-2 pr-3 text-right">Directory companies</th><th className="py-2 text-right">Funds headquartered</th>
            </tr>
          </thead>
          <tbody>
            {geos.data.items.map((k) => (
              <tr key={k.code} className="border-b border-axal-hairline/60 dark:border-gray-800">
                <td className="py-2 pr-3"><Link to={`/research/geographies/${k.code}`} className={`font-semibold hover:underline ${accentLinkClass(role)}`}>{k.name}</Link></td>
                <td className="py-2 pr-3 text-axal-muted">{k.region}</td>
                <td className="py-2 pr-3 text-right font-mono">{fmt(k.company_count)}</td>
                <td className="py-2 text-right font-mono">{fmt(k.fund_count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-[11px] text-axal-faint">research_company_directory · research_fund_directory · HQ as the fund lists wrote it</p>
    </>
  );
}

function GeographyResults({ geos, filtered, onClear, reload, role, zoneActions }) {
  const [exportFailed, setExportFailed] = useState(false);
  const visible = geos.status === 'ready' ? geos.data.items : [];
  const scoped = {
    label: visible.length ? `Export this view · ${visible.length} ${visible.length === 1 ? 'row' : 'rows'}` : 'Export this view',
    disabled: !visible.length,
    busy: geos.status === 'loading',
    onClick: () => {
    const rows = visible.map((country) => [country.name, country.code, country.region, country.company_count, country.fund_count]);
    try {
      setExportFailed(!exportView({ zone: 'geographies', header: CSV_HEADER, rows }));
    } catch {
      setExportFailed(true);
    }
    },
  };
  return (
    <div className="mt-4">
    {zoneActions && <ZoneToolbar role={role} className="mb-3" actions={zoneActions(scoped)} />}
    {exportFailed && <p role="status" className="mb-3 text-[12px] text-axal-muted">The CSV could not be written.</p>}
    <GeographiesList geos={geos} filtered={filtered} onClear={onClear} reload={reload} role={role} />
    </div>
  );
}

function FilteredResults({ q, sort, region, ...props }) {
  const [geos, reload] = useRead(() => researchMarketsApi.geographies({ q: q || undefined, sort, region: region || undefined, limit: LIMIT }));
  return <GeographyResults {...props} geos={geos} reload={reload} />;
}

export default function GeographiesZone({ role = 'founder', zoneActions }) {
  const [params, setParams] = useSearchParams();
  const view = readView(params);
  const { q, sort, region } = view;
  const [catalogue, reload] = useRead(() => researchMarketsApi.geographies({ sort: DEFAULT_SORT, limit: LIMIT }));
  const total = catalogue.data?.total || 0;
  const [laterPages] = useRead(() => readRegionPages(total), total);
  const countries = [...(catalogue.data?.items || []), ...(laterPages.data || []).flatMap((page) => page.items)];
  const regions = [...new Set([...countries.map((country) => country.region), region].filter(Boolean))].sort();
  const filtered = !!(q.trim() || region);
  const results = {
    role,
    zoneActions,
    filtered,
    onClear: () => update({ q: '', region: '' }),
  };
  function update(patch) {
    setParams((current) => writeView(current, { ...readView(current), ...patch }), { replace: true });
  }
  const accent = ACCENT[role] || ACCENT.founder;
  const control = 'min-h-[40px] w-full rounded-lg border border-axal-hairline bg-white text-[13px] text-axal-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-[color:var(--geography-accent)] dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100';

  return (
    <div data-testid="geographies" className="space-y-4" style={{ '--geography-accent': accent.ink }}>
      <div>
        {/* #9038: the shell (WorkspaceShell) draws the page h1; this is the section heading under it. */}
        <h2 className="text-xl font-extrabold tracking-tight text-axal-ink dark:text-gray-100">Geographies</h2>
        <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-axal-muted">
          Where the directory’s companies are based and where its funds are headquartered. Market intelligence is worldwide only, so no country carries a demand reading.
        </p>
      </div>
      <Card>
        <div className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr] sm:items-end">
          <label className="block">
            <span className="mb-1.5 block text-[12px] font-semibold text-axal-ink dark:text-gray-200">Search countries</span>
            <span className="relative block">
              <Search size={14} className="pointer-events-none absolute left-3 top-3 text-axal-faint" />
              <input aria-label="Search countries" value={q} onChange={(e) => update({ q: e.target.value })} placeholder="Germany, BR…" maxLength={120}
                className={`${control} py-2 pl-9 pr-3`} />
            </span>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[12px] font-semibold text-axal-ink dark:text-gray-200">Sort countries by</span>
            <select aria-label="Sort countries by" value={sort} onChange={(e) => update({ sort: e.target.value })}
              className={`${control} px-3`}>
              {GEO_SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[12px] font-semibold text-axal-ink dark:text-gray-200">Region</span>
            <select aria-label="Region" value={region} onChange={(e) => update({ region: e.target.value })} className={`${control} px-3`}>
              <option value="">All regions</option>
              {regions.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
        </div>
        {!filtered && sort === DEFAULT_SORT
          ? <GeographyResults {...results} geos={catalogue} reload={reload} />
          : <FilteredResults key={JSON.stringify(view)} {...view} {...results} />}
      </Card>
    </div>
  );
}
