import { useEffect, useMemo, useState } from 'react';
import { BTN, INPUT } from '../../account/AccountCenter';
import { ACCOUNT_CATEGORIES } from './booksModel';
import { Panel, TAP } from './parts';
import { refusalText } from './fundAdminModel';

const STARTER = [
  ['1000', 'Cash', 'asset'], ['1100', 'Capital called receivable', 'asset'], ['1200', 'Investments', 'asset'],
  ['2000', 'Management fee payable', 'liability'], ['3000', 'Partners’ capital', 'equity'],
  ['4000', 'Realised gain', 'income'], ['5000', 'Management fee expense', 'expense'], ['5100', 'Fund expenses', 'expense'],
];

/** Rules over recorded Books state. Accept prepares an accrual or adds the explicitly reviewed chart rows. */
export default function BooksProposals({ fund, emptyChart, chartVisible, terms, allow, ledger, onAction, onChart, onRecorded, onList }) {
  const [rows, setRows] = useState(null);
  const [dismissed, setDismissed] = useState(false);
  const [feeDismissed, setFeeDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (emptyChart && !rows && !dismissed) setRows(STARTER.map(([code, name, category], id) => ({ id, code, name, category, state: 'proposed' })));
  }, [emptyChart, rows, dismissed]);
  const pendingAccounts = rows?.filter((row) => row.state !== 'added').length || 0;
  const starterPending = pendingAccounts > 0;
  const feePending = !feeDismissed && !!fund.period && !fund.period.closed && terms.status === 'ready' && terms.data.items.length > 0 && !(fund.journal || []).some((entry) => entry.kind === 'fee_accrual');
  const proposals = useMemo(() => [
    ...(starterPending && !dismissed ? [{ key: 'books-chart', label: `Starter chart · ${pendingAccounts} accounts to review`, onReview: onChart }] : []),
    ...(feePending ? [{ key: 'books-accrual', label: 'Run the fee accrual, then review the close', onReview: () => onAction({ kind: 'accrual' }) }] : []),
  ], [starterPending, pendingAccounts, dismissed, feePending, onChart, onAction]);
  useEffect(() => { onList?.(proposals); return () => onList?.([]); }, [onList, proposals]);
  const setRow = (id, patch) => setRows((old) => old.map((row) => row.id === id ? { ...row, ...patch } : row));
  const acceptChart = async () => {
    if (!allow || busy) return;
    setBusy(true);
    for (const row of rows.filter((r) => r.state !== 'added')) {
      try {
        const receipt = await ledger.addAccount(fund.id, { category: row.category, code: row.code, name: row.name });
        setRow(row.id, { state: 'added', receipt: receipt?.uid || receipt?.id || 'Recorded', error: null });
      } catch (error) { setRow(row.id, { state: 'refused', error: refusalText(error, 'This account could not be recorded.') }); }
    }
    setBusy(false);
    await onRecorded();
  };
  return <div className="flex min-w-0 flex-col gap-3" data-testid="books-proposals">
    {feePending && <Panel label="Eadwyn proposes · from the recorded period" testId="books-fee-proposal">
      <div className="flex flex-col gap-3 p-4"><p className="m-0 text-[13px]">Run the fee accrual for {fund.period.label}, then review the close. The recorded journal has no fee-accrual entry. The amount is shown on the posting receipt.</p>
        <p className="m-0 text-[12px] text-axal-muted dark:text-gray-400">A rule over these records · no model run. Accept opens Review; nothing posts or closes here.</p>
        <div className="flex flex-wrap gap-2"><button className={`${BTN.primary} ${TAP}`} disabled={!allow} onClick={() => onAction({ kind: 'accrual' })}>Accept</button><button className={`${BTN.ghost} ${TAP}`} onClick={() => onAction({ kind: 'accrual' })}>Edit</button><button className={`${BTN.ghost} ${TAP}`} onClick={() => setFeeDismissed(true)}>Discard</button></div>
      </div>
    </Panel>}
    {chartVisible && rows && !dismissed && <Panel label="Eadwyn proposes · starter chart" testId="books-starter-chart">
      <div className="flex min-w-0 flex-col gap-3 p-4"><p className="m-0 text-[13px]">Review each account, edit it or remove it. Accept adds the remaining rows one by one to this fund’s chart.</p>
        {rows.map((row) => <div key={row.id} className="grid min-w-0 gap-2 rounded-axal-sm border border-axal-hairline p-3 sm:grid-cols-[1fr_1fr_2fr_auto] dark:border-gray-700" data-testid={`books-starter-${row.id}`}>
          <label className="text-[12px]">Category<select className={`${INPUT} min-h-11`} disabled={busy || row.state === 'added'} value={row.category} onChange={(e) => setRow(row.id, { category: e.target.value })}>{ACCOUNT_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></label>
          <label className="text-[12px]">Code<input className={`${INPUT} min-h-11`} disabled={busy || row.state === 'added'} value={row.code} onChange={(e) => setRow(row.id, { code: e.target.value })} /></label>
          <label className="text-[12px]">Name<input className={`${INPUT} min-h-11`} disabled={busy || row.state === 'added'} value={row.name} onChange={(e) => setRow(row.id, { name: e.target.value })} /></label>
          {row.state === 'added' ? <span role="status" className="self-center text-[12px] text-emerald-800 dark:text-emerald-300">Added · {row.receipt}</span> : <button className={`${BTN.ghost} ${TAP}`} disabled={busy} onClick={() => setRows((old) => old.filter((r) => r.id !== row.id))}>Remove</button>}
          {row.error && <p role="alert" className="text-[12px] text-red-700 dark:text-red-300 sm:col-span-4">{row.error}</p>}
        </div>)}
        <div className="flex flex-wrap gap-2"><button className={`${BTN.primary} ${TAP}`} disabled={!allow || busy || !starterPending} data-testid="books-starter-accept" onClick={acceptChart}>{busy ? 'Adding…' : 'Accept reviewed accounts'}</button><button className={`${BTN.ghost} ${TAP}`} disabled={busy} onClick={() => setDismissed(true)}>{starterPending ? 'Discard proposal' : 'Done'}</button></div>
      </div>
    </Panel>}
    <p className="m-0 text-[12px] text-axal-muted dark:text-gray-400">◇ Model-backed Books proposals are not available yet.</p>
  </div>;
}
