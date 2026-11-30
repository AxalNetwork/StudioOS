// D6130 part 3 (#6130): Documents and notices as one shelf with filters —
// canvas `Axal VC Fund v2 and LP Workspace`, VF-08 (desktop), VF-17A (the
// phone list) and VF-17B (the phone filter sheet). Notices, statements,
// reports and the booklet, newest first, from `lib/fundShelfModel.js`. The
// LPA, the K-1 and the audited statements are rows that say "Not issued on
// the platform yet", never an empty list. A notice's PDF is its kept PDF
// (GET /api/fund-notices/mine/:uid/pdf); every other row opens the section
// that reads it, where its own PDF or form lives.
import React, { useMemo, useState } from 'react';
import Sheet from '../../../ui/Sheet';
import { Unreadable } from '../../../ui';
import { formatCents } from '../fundCallsModel';
import { openNoticePdf } from '../../SpinoutLabLpNotices';
import { SHELF_FILTERS, NOT_ISSUED, shelfRows, filterShelf, showLabel } from '../../../lib/fundShelfModel';
import { CARD, LBL, MONO } from './FundWorkspaceSupport';

const SUB = `${MONO} block text-[11px] text-gray-500 dark:text-gray-400`;
const ACT = 'inline-flex min-h-[44px] items-center justify-center rounded-lg border border-gray-200 bg-white px-3 text-[12.5px] font-bold text-gray-800 disabled:opacity-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100';
const NA = 'inline-flex items-center gap-1 rounded-full border border-gray-200 bg-gray-50 px-2 py-0.5 text-[11px] font-semibold text-gray-600 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300';

/** The filter as native radios: arrow keys move within it, and the count is read with the label. */
function FilterRadios({ shelf, value, onChange, name }) {
  return (
    <div role="radiogroup" aria-label="Filter documents" className="flex flex-wrap gap-2">
      {SHELF_FILTERS.map((f) => (
        <label key={f.key} className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border border-gray-200 px-3 text-[12.5px] font-semibold text-gray-700 has-[:checked]:border-violet-600 has-[:checked]:text-violet-700 dark:border-gray-700 dark:text-gray-200 dark:has-[:checked]:text-violet-300">
          <input type="radio" name={name} value={f.key} checked={value === f.key} onChange={() => onChange(f.key)} className="accent-violet-600" data-testid={`shelf-filter-${f.key}`} />
          {f.label}
          <span className={`${MONO} text-[11px] text-gray-500 dark:text-gray-400`}>{f.issued ? (shelf.counts[f.key] ?? 0) : <span aria-label="not issued on the platform">◇</span>}</span>
        </label>
      ))}
    </div>
  );
}

function RowAction({ item, pdf, onPdf }) {
  if (item.kind === 'Notice' && item.uid) {
    return (
      <button type="button" className={ACT} onClick={() => onPdf(item.uid)} disabled={pdf.busy === item.uid} data-testid={`shelf-pdf-${item.uid}`}>
        {pdf.busy === item.uid ? 'Opening…' : 'PDF'}
      </button>
    );
  }
  return <a href={item.href} className={ACT}>{item.action}</a>;
}

export default function FundDocumentsShelf({ portal, notices, booklet, onRetryNotices, onRetryBooklet, initialFilter = 'all' }) {
  const shelf = useMemo(() => shelfRows({ portal, notices, booklet }), [portal, notices, booklet]);
  const [filter, setFilter] = useState(initialFilter);
  const [sheet, setSheet] = useState(false);
  const [pdf, setPdf] = useState({ busy: null, error: '' });
  const shown = filterShelf(shelf, filter);
  const label = SHELF_FILTERS.find((f) => f.key === filter)?.label || 'All';

  const onPdf = async (uid) => {
    setPdf({ busy: uid, error: '' });
    try { await openNoticePdf(uid); setPdf({ busy: null, error: '' }); }
    catch (e) { setPdf({ busy: null, error: e?.message || 'The notice PDF could not be opened.' }); }
  };

  return (
    <div className="space-y-3" data-testid="documents-shelf">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className={LBL}>Documents and notices</h3>
        <span className={SUB}>newest first{shelf.loading ? ' · reading…' : ''}</span>
      </div>
      <div className="hidden sm:block">
        <FilterRadios shelf={shelf} value={filter} onChange={setFilter} name="shelf-filter" />
      </div>
      <div className="flex items-center justify-between gap-2 sm:hidden">
        <b className="text-[13px] text-gray-900 dark:text-gray-100">{shown.items.length} document{shown.items.length === 1 ? '' : 's'}</b>
        <button type="button" className={ACT} onClick={() => setSheet(true)} aria-haspopup="dialog" data-testid="shelf-filter-open">Filter · {label} ▾</button>
      </div>

      {shelf.unreadable.map((what) => (
        <div key={what} data-testid={`shelf-unreadable-${what.replace(/\s+/g, '-').toLowerCase()}`}>
          <Unreadable what={what} claim="This is not a claim that nothing was issued."
            onRetry={what === 'Notices' ? onRetryNotices : what === 'Subscription booklet' ? onRetryBooklet : undefined} />
        </div>
      ))}
      {pdf.error && <p role="alert" className="text-[12px] text-red-700 dark:text-red-400">{pdf.error}</p>}

      <ul className={`${CARD} divide-y divide-gray-100 overflow-hidden dark:divide-gray-800`} aria-label={`${label} documents`}>
        {shown.items.length === 0 && shown.notIssued.length === 0 && (
          <li className="px-4 py-3 text-[12.5px] text-gray-500 dark:text-gray-400" data-testid="shelf-empty">
            {shelf.loading ? 'Reading your documents…' : `No ${label.toLowerCase()} issued to you yet.`}
          </li>
        )}
        {shown.items.map((it) => (
          <li key={it.key} className="grid min-h-[52px] grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-2.5 sm:grid-cols-[110px_minmax(0,1fr)_170px_120px_auto]" data-testid={`shelf-row-${it.key}`}>
            <span className="hidden text-[12px] font-semibold text-gray-600 sm:block dark:text-gray-300">{it.kind}</span>
            <span className="min-w-0">
              <span className="block truncate text-[13.5px] font-bold text-gray-900 dark:text-gray-100">{it.title}</span>
              <span className={`${SUB} sm:hidden`}>{[it.kind, it.date, formatCents(it.amount_cents)].filter(Boolean).join(' · ')}</span>
              {it.reference && <span className={`${SUB} hidden sm:block`}>reference {it.reference}</span>}
              {it.extra && <span className={`${SUB} hidden sm:block`}>{it.extra.replace(/^ · /, '')}</span>}
            </span>
            <span className={`${SUB} hidden sm:block`}>{it.date}</span>
            <span className={`${MONO} hidden text-[12.5px] text-gray-900 sm:block dark:text-gray-100`}>{formatCents(it.amount_cents) || '—'}</span>
            <RowAction item={it} pdf={pdf} onPdf={onPdf} />
          </li>
        ))}
        {shown.notIssued.map((r) => (
          <li key={r.key} className="grid min-h-[52px] grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-2.5 sm:grid-cols-[110px_minmax(0,1fr)_auto]" data-testid={`shelf-not-issued-${r.key}`}>
            <span className="hidden text-[12px] font-semibold text-gray-600 sm:block dark:text-gray-300">{r.kind === 'Tax' ? 'Tax and audit' : r.kind}</span>
            <span className="min-w-0">
              <span className="block text-[13.5px] font-bold text-gray-900 dark:text-gray-100">{r.title}</span>
              <span className={SUB}>{r.note}</span>
            </span>
            <span className={NA}><span aria-hidden="true">◇</span>{NOT_ISSUED}</span>
          </li>
        ))}
      </ul>
      <p className="text-[11.5px] text-gray-500 dark:text-gray-400">
        Counts cover issued documents. The ◇ rows are not issued on the platform yet and are never drawn as an empty list.
      </p>

      {sheet && (
        <Sheet eyebrow="Documents" title="Filter documents" onClose={() => setSheet(false)} width={480} phone="sheet" testId="shelf-filter-sheet"
          footer={<button type="button" className={`${ACT} w-full`} onClick={() => setSheet(false)}>{showLabel(shelf, filter)}</button>}>
          <div className="px-5 py-4">
            <FilterRadios shelf={shelf} value={filter} onChange={setFilter} name="shelf-filter-phone" />
          </div>
        </Sheet>
      )}
    </div>
  );
}
