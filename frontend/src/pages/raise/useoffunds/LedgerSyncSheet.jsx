import { useMemo, useState } from 'react';
import Sheet from '../../../ui/Sheet.jsx';
import { userFacingRaiseError } from '../../../lib/raiseErrors.js';
import { quickbooksApi } from '../../../lib/api/quickbooks.js';
import { MAX_STATEMENTS, REPORT_TITLE, readsLine, syncDefaults, syncRequest } from './ledgerModel.js';

/**
 * D5836 part 2 (#5836, Raise v2 RA-38 B, RA-45 B): Sync statements, from Use of funds' "From your ledger". It opens on
 * the owner's Q2 A default (2026-12-03): the last full month's profit and loss and the balance sheets as of the
 * month-ends either side of it, Accrual, every row editable, up to six. It sends one POST to the viewer's own
 * connection (routes/quickbooks.ts); the Worker refuses a connection bound to another venture.
 */
const FIELD = 'min-h-[34px] rounded-lg border border-axal-hairline bg-white px-2 text-[12.5px] text-axal-ink max-lg:min-h-[44px] dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100';
const BTN = 'inline-flex min-h-[34px] items-center justify-center rounded-lg bg-axal-violet px-3 text-[12.5px] font-bold text-white disabled:opacity-50 max-lg:min-h-[44px] dark:bg-violet-400 dark:text-gray-950';
const BTN2 = 'inline-flex min-h-[34px] items-center justify-center rounded-lg border border-axal-hairline bg-white px-3 text-[12.5px] font-bold text-axal-ink disabled:opacity-50 max-lg:min-h-[44px] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100';
const todayIso = () => new Date().toISOString().slice(0, 10);

export default function LedgerSyncSheet({ projectId, connection, onClose, onSynced, today = todayIso() }) {
  const start = useMemo(() => syncDefaults(today), [today]);
  const [rows, setRows] = useState(start.statements);
  const [basis, setBasis] = useState(start.basis);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const req = syncRequest(projectId, rows, basis);
  const set = (i, patch) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const add = (report) => setRows((rs) => (rs.length >= MAX_STATEMENTS ? rs
    : [...rs, report === 'balance_sheet' ? { report, as_of: start.statements[2]?.as_of ?? '' } : { report, start: start.statements[0]?.start ?? '', end: start.statements[0]?.end ?? '' }]));
  const send = async () => {
    if (!req.body || !connection?.id) return;
    setBusy(true); setError(null);
    try {
      const result = await quickbooksApi.sync(connection.id, req.body);
      onSynced({ ...result, sent: req.body.statements });
    } catch (e) {
      // The Worker's own refusal sentence when it gave one (D5070); otherwise the taxonomy's.
      setError(userFacingRaiseError(e, { scope: 'ledger:sync', fallback: 'QuickBooks could not be reached.' }));
      setBusy(false);
    }
  };
  return (
    <Sheet title="Sync statements" eyebrow="QuickBooks Online · Sync now" onClose={onClose} width={560} testId="ledger-sync-sheet"
      footer={(
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <span className="text-[12px] text-axal-muted dark:text-gray-400" data-testid="ledger-sync-reads">{readsLine(rows.length)}</span>
          <div className="flex gap-2 max-lg:w-full">
            <button type="button" className={`${BTN2} max-lg:flex-1`} onClick={onClose} disabled={busy}>Cancel</button>
            <button type="button" className={`${BTN} max-lg:flex-1`} onClick={send} disabled={busy || !req.body} aria-describedby={req.reason ? 'ledger-sync-why' : undefined} data-testid="ledger-sync-send">
              {busy ? 'Syncing…' : 'Sync'}
            </button>
          </div>
        </div>
      )}>
      <div className="flex flex-col gap-4">
        <p className="m-0 text-[12.5px] text-axal-ink dark:text-gray-200">This venture · the venture your QuickBooks is connected to</p>
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="mb-1 text-[12.5px] font-bold text-axal-ink dark:text-gray-100">
            Statements <span className="font-normal italic text-axal-muted dark:text-gray-400">up to six · {rows.length} of {MAX_STATEMENTS}</span>
          </legend>
          {rows.map((r, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 rounded-lg border border-axal-hairline px-2.5 py-2 dark:border-gray-800" data-testid={`ledger-sync-row-${i}`}>
              <b className="min-w-[120px] text-[12.5px] text-axal-ink dark:text-gray-100">{REPORT_TITLE[r.report]}</b>
              {r.report === 'balance_sheet' ? (
                <label className="flex items-center gap-1.5 text-[12px] text-axal-muted dark:text-gray-400">As of
                  <input type="date" className={FIELD} value={r.as_of} onChange={(e) => set(i, { as_of: e.target.value })} aria-label={`Balance sheet ${i + 1} date`} />
                </label>
              ) : (
                <span className="flex flex-wrap items-center gap-1.5 text-[12px] text-axal-muted dark:text-gray-400">
                  <label className="flex items-center gap-1.5">From <input type="date" className={FIELD} value={r.start} onChange={(e) => set(i, { start: e.target.value })} aria-label={`Profit and loss ${i + 1} start`} /></label>
                  <label className="flex items-center gap-1.5">to <input type="date" className={FIELD} value={r.end} onChange={(e) => set(i, { end: e.target.value })} aria-label={`Profit and loss ${i + 1} end`} /></label>
                </span>
              )}
              <button type="button" className="ml-auto inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-md text-axal-muted hover:bg-axal-ground max-lg:min-h-[44px] max-lg:min-w-[44px] dark:text-gray-400 dark:hover:bg-gray-800"
                aria-label={`Remove ${REPORT_TITLE[r.report]}`} onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>✕</button>
            </div>
          ))}
          {rows.length < MAX_STATEMENTS && (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={BTN2} onClick={() => add('profit_and_loss')} data-testid="ledger-sync-add-pl">+ Add a profit and loss</button>
              <button type="button" className={BTN2} onClick={() => add('balance_sheet')} data-testid="ledger-sync-add-bs">+ Add a balance sheet</button>
            </div>
          )}
        </fieldset>
        <div role="radiogroup" aria-label="Basis" className="flex flex-col gap-1.5">
          <span className="text-[12.5px] font-bold text-axal-ink dark:text-gray-100">Basis</span>
          <div className="grid grid-cols-2 gap-2 sm:flex">
            {[['cash', 'Cash'], ['accrual', 'Accrual']].map(([v, word]) => (
              <button key={v} type="button" role="radio" aria-checked={basis === v} onClick={() => setBasis(v)} data-testid={`ledger-sync-basis-${v}`}
                className={`inline-flex min-h-[34px] items-center justify-center rounded-lg border px-3 text-[12.5px] font-semibold max-lg:min-h-[44px] ${basis === v
                  ? 'border-violet-600 bg-violet-50 text-violet-800 dark:border-violet-400 dark:bg-violet-400/10 dark:text-violet-200'
                  : 'border-axal-hairline bg-white text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100'}`}>{word}</button>
            ))}
          </div>
        </div>
        <p className="m-0 text-[12px] text-axal-muted dark:text-gray-400">Default: last full month, accrual.</p>
        {req.reason && <p id="ledger-sync-why" className="m-0 text-[12px] text-axal-muted dark:text-gray-400" data-testid="ledger-sync-why">{req.reason}</p>}
        {busy && <p role="status" className="m-0 text-[12.5px] text-axal-ink dark:text-gray-200">Syncing {rows.length} statement{rows.length === 1 ? '' : 's'}… Each one is saved as it arrives.</p>}
        {error !== null && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12.5px] text-red-800 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-200" data-testid="ledger-sync-error">
            <b>The sync was not sent.</b>
            <div>{error} Your choices are kept. Try again.</div>
          </div>
        )}
      </div>
    </Sheet>
  );
}
