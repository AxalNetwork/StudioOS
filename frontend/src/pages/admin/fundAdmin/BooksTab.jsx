import { useCallback, useEffect, useRef, useState } from 'react';
import { FundLedgerView } from '../../investor/FundLedgerPanel';
import { BTN, INPUT } from '../../account/AccountCenter';
import { bpsPercent } from '../../../lib/bps.js';
import { Line, Note, Panel, Section, TAP } from './parts';
import { useRead } from './useRead';
import { money } from './fundAdminModel';
import { ACCOUNT_CATEGORIES, CLOSED, booksGate } from './booksModel';
import BooksActionDialog from './BooksActionDialog';
import BooksProposals from './BooksProposals';

const collection = (data, sentence) => {
  if (!Array.isArray(data?.items)) throw new Error(sentence);
  return data;
};
const ledgerItem = (item) => {
  if (!Number.isSafeInteger(item?.id) || !Array.isArray(item.periods)
    || ((item.full_read ?? item.can_manage) && (!Array.isArray(item.journal) || !Array.isArray(item.trial_balance)))) throw new Error('The Books record is unavailable. Reload to try again.');
  return item;
};

/** D9811: Books controls consume S07's client; the standalone ledger keeps its existing controls. */
export function BooksTab({ apis, access, selectedFund, onFund = () => {}, onProposals }) {
  const list = useRead(async () => {
    const data = collection(await apis.ledger.list(), 'The fund ledgers could not be read.');
    data.items.forEach(ledgerItem);
    return data;
  }, [apis]);
  const [period, setPeriod] = useState(null);
  const [view, setView] = useState('journal');
  const [action, setAction] = useState(null);
  const chartRef = useRef(null);
  const entryOpener = useRef(null);
  const items = list.data?.items || [];
  const fund = items.find((f) => String(f.id) === String(selectedFund)) || items[0];
  const fundId = fund?.id;
  const detail = useRead(async () => {
    const item = await apis.ledger.read(fundId, period);
    if (!item || String(item.id) !== String(fundId) || String(item.period?.id) !== String(period)) throw new Error('The selected accounting period could not be read.');
    return ledgerItem(item);
  }, [apis, fundId, period], { enabled: Boolean(fund && period) });
  const current = detail.data || fund;
  const full = Boolean(current?.full_read ?? current?.can_manage);
  const accounts = useRead(async () => collection(await apis.ledger.accounts(fundId), 'The chart could not be read.'), [apis, fundId], { enabled: Boolean(fundId && full) });
  const terms = useRead(async () => collection(await apis.ledger.feeTerms(fundId), 'Books fee terms could not be read.'), [apis, fundId], { enabled: Boolean(fundId && full) });
  const history = useRead(async () => collection(await apis.ledger.history(fundId), 'Period history could not be read.'), [apis, fundId], { enabled: Boolean(fundId && full) });
  const feesReference = useRead(async () => {
    const data = await apis.fees.state(fundId);
    if (!Array.isArray(data?.terms)) throw new Error('The Fees reference could not be read.');
    return data;
  }, [apis, fundId], { enabled: Boolean(fundId && action?.kind === 'terms') });
  const rows = accounts.data?.items || [];
  const gate = booksGate(access, current);
  const ledgerReady = list.status === 'ready' && (!period || detail.status === 'ready');
  const allow = gate.allowed && ledgerReady;
  const reload = useCallback(async () => {
    await Promise.all([list.reload(), ...(period ? [detail.reload()] : []), accounts.reload(), terms.reload(), history.reload()]);
  }, [list.reload, detail.reload, accounts.reload, terms.reload, history.reload, period]);
  const openChart = useCallback(() => setView('chart'), []);
  useEffect(() => { if (view === 'chart') chartRef.current?.focus?.(); }, [view]);
  const data = detail.data ? items.map((f) => String(f.id) === String(detail.data.id) ? detail.data : f) : items;
  const needAccounts = ['journal', 'expense', 'accrual'].includes(action?.kind);
  const actionAllowed = allow && (!needAccounts || accounts.status === 'ready');
  const actionReason = !allow ? gate.reason || 'The ledger could not be verified. Reload before recording changes.' : accounts.status !== 'ready' ? 'The chart is unavailable. Reload before preparing account lines.' : null;
  return <Section title="Books" testId="banking-books" sub="The recorded journal, accounting periods and trial balance. No opening balance or bank agreement is inferred."
    aside={<div className="flex flex-wrap gap-2"><button type="button" className={`${BTN.ghost} ${TAP}`} onClick={reload}>Reload Books</button>
      {current && <EntryMenu disabled={!allow || !current.period || !!current.period.closed} onAction={setAction} opener={entryOpener} />}
      {current?.period && <button type="button" className={`${BTN.ghost} ${TAP}`} disabled={!allow} onClick={() => setAction({ kind: current.period.closed ? 'reopen' : 'close' })}>{current.period.closed ? 'Reopen…' : 'Close period…'}</button>}
    </div>}>
    {current && !gate.allowed && <p role="status" className="m-0 text-[13px] text-axal-muted dark:text-gray-400" data-testid="books-permissions">{gate.reason}</p>}
    {items.length > 0 && <label className="flex flex-wrap items-center gap-2 text-[13px] font-semibold">For<select aria-label="Books fund" className={`${INPUT} min-h-11 max-w-full`} value={String(fundId)} onChange={(e) => { setPeriod(null); setAction(null); onFund(e.target.value); }}>{items.map((f) => <option key={f.id} value={String(f.id)}>{f.name}</option>)}</select></label>}
    {full && <nav className="flex flex-wrap gap-2" aria-label="Books views">{[['summary', 'Summary'], ['journal', 'Journal'], ['fees', 'Fees'], ['chart', 'Chart of accounts']].map(([key, label]) => <button type="button" key={key} aria-pressed={view === key} className={`${view === key ? BTN.primary : BTN.ghost} ${TAP}`} data-testid={`books-view-${key}`} onClick={() => setView(key)}>{label}</button>)}</nav>}
    <div className="grid min-w-0 items-start gap-4 [overflow-wrap:anywhere] lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-4">
        {view === 'chart' && full ? <div ref={chartRef} tabIndex={-1}><Chart read={accounts} current={current} allow={allow} onAction={setAction} /></div> : <FundLedgerView items={fund ? data : []} scoped loading={list.status === 'loading' || Boolean(period && detail.status === 'loading')}
          error={list.status === 'unreadable' || detail.status === 'unreadable' ? 'The books could not be read. Try again.' : null}
          reload={reload} fundId={fundId} periodId={period} view={view} layout="admin" onPeriodChange={setPeriod} onViewChange={setView} />}
        {current && full && <>
          {view === 'journal' && current.journal?.length > 0 && <Panel label="Posted entries · corrections preserve the original">{current.journal.map((entry) => <Line key={entry.uid || entry.id} a={entry.description || 'Description not recorded'} b={`${entry.entry_date || 'Date not recorded'} · Recorded by ${entry.recorded_by_name || 'Not recorded'} · ${entry.created_at || 'Time not recorded'}`} action={<button className={`${BTN.ghost} ${TAP}`} disabled={!allow || !!current.period?.closed} onClick={() => setAction({ kind: 'journal', entry })}>Post a reversing entry</button>} />)}</Panel>}
          <BooksProposals key={fundId} fund={current} emptyChart={accounts.status === 'ready' && rows.length === 0} chartVisible={view === 'chart'} terms={terms} allow={allow} ledger={apis.ledger} onAction={setAction} onChart={openChart} onRecorded={reload} onList={onProposals} />
        </>}
      </div>
      <aside className="flex min-w-0 flex-col gap-4">
        <Panel label="Periods" testId="books-periods" aside={<button className={`${BTN.ghost} ${TAP}`} disabled={!allow} onClick={() => setAction({ kind: 'period' })}>New period</button>}>
          {list.status === 'loading' ? <Note>Reading…</Note> : list.status === 'unreadable' ? <Note>Unavailable: accounting periods could not be read.</Note> : !fund?.periods?.length ? <Note>Not recorded: no accounting period was read.</Note> : fund.periods.map((p) => <Line key={p.id} a={p.label} b={`${p.start_date || 'Start not recorded'} to ${p.end_date || 'End not recorded'} · ${p.closed ? 'Closed' : 'Open'}`} action={<button type="button" className={`${BTN.ghost} ${TAP}`} data-testid={`books-period-${p.id}`} onClick={() => setPeriod(p.id)}>Open</button>} />)}
          {current?.period?.closed && <Note>Closed by {current.period.closed_by || 'Not recorded'} · {current.period.closed_at || 'Not recorded'}</Note>}
          {history.status === 'unreadable' ? <Note>Period history unavailable.</Note> : history.data?.items?.map((item) => <Line key={item.id} a={`Reopened ${item.period_label}`} b={`${item.reason || 'Reason not recorded'} · ${item.reopened_by || 'Name not recorded'} · ${item.created_at || 'Time not recorded'}`} />)}
        </Panel>
        <Panel label="Line reconcile" testId="books-reconcile">
          {list.status === 'loading' || detail.status === 'loading' ? <Note>Reading…</Note> : !ledgerReady ? <Note>Unavailable: journal lines could not be read.</Note> : !full ? <Note>This ledger grants summary access only.</Note> : !(current?.journal || []).some((e) => e.lines?.length) ? <Note>Not recorded: no journal line was read for this period.</Note> : current.journal.flatMap((entry) => (entry.lines || []).map((line) => <Line key={line.id} a={`${line.code} · ${line.name}`} figure={money(line.debit_cents - line.credit_cents)} b={line.reconciled_by == null ? 'Not recorded: no statement tie.' : `Reconciled · ${line.statement_reference || 'Reference not recorded'} / ${line.statement_line_reference || 'Line not recorded'} · ${line.reconciled_by_name || 'Name not recorded'} · ${line.reconciled_at || 'Time not recorded'}`} action={<button className={`${BTN.ghost} ${TAP}`} disabled={!allow || !!current.period?.closed} title={current.period?.closed ? CLOSED : undefined} onClick={() => setAction({ kind: line.reconciled_by == null ? 'tie' : 'undo', line })}>{line.reconciled_by == null ? 'Tie to statement…' : 'Undo tie…'}</button>} />))}
        </Panel>
        {full && <Panel label="Books fee terms" aside={<button className={`${BTN.ghost} ${TAP}`} disabled={!allow} onClick={() => setAction({ kind: 'terms' })}>Record terms</button>}>
          {terms.status === 'loading' ? <Note>Reading…</Note> : terms.status !== 'ready' ? <Note>Unavailable: Books fee terms could not be read.</Note> : terms.data.items.length === 0 ? <Note>Not recorded: no Books fee terms.</Note> : terms.data.items.map((term) => <Line key={term.id} a={`${bpsPercent(term.annual_bps) ?? 'Not recorded'} · ${money(term.basis_cents) ?? 'Not recorded'}`} b={`From ${term.effective_date} · ${term.source || 'Source not recorded'} · ${term.recorded_by_name || 'Name not recorded'} · ${term.created_at || 'Time not recorded'}`} />)}
        </Panel>}
      </aside>
    </div>
    {action && current && <BooksActionDialog key={`${action.kind}-${action.account?.id || action.line?.id || action.entry?.id || ''}`} action={action} fund={current} accounts={rows} terms={terms} feesReference={feesReference} allow={actionAllowed} reason={actionReason} ledger={apis.ledger} returnFocusTo={action.returnFocusTo} onClose={() => setAction(null)} onRecorded={reload} onReload={reload} onAction={setAction} />}
  </Section>;
}

function Chart({ read, current, allow, onAction }) {
  const rows = read.data?.items || [];
  return <Panel label="Chart of accounts" testId="books-chart" aside={<button className={`${BTN.primary} ${TAP}`} disabled={!allow} onClick={() => onAction({ kind: 'account' })}>Add account</button>}>
    {read.status === 'loading' ? <Note>Reading chart…</Note> : read.status !== 'ready' ? <p role="alert" className="p-4">Unavailable: the chart could not be read. Reload to try again.</p> : rows.length === 0 ? <Note>Not recorded: no accounts. Add the first account or review the starter chart.</Note> : ACCOUNT_CATEGORIES.map((category) => <div key={category}>
      <h3 className="m-0 bg-gray-50 px-4 py-2 text-[12px] font-bold capitalize dark:bg-gray-950">{category} · {rows.filter((a) => a.category === category).length}</h3>
      {rows.filter((a) => a.category === category).map((account) => {
        const used = current.trial_balance?.find((line) => line.account_id === account.id);
        return <Line key={account.id} a={`${account.code} · ${account.name}${account.retired_at ? ' · Retired' : ''}`} b={used ? `Used this period · Debit ${money(used.debit_cents)} · Credit ${money(used.credit_cents)}` : 'No posting in this period’s recorded trial balance'} action={<>
          <button className={`${BTN.ghost} ${TAP}`} disabled={!allow} onClick={() => onAction({ kind: 'rename', account })}>Rename</button><button className={`${BTN.ghost} ${TAP}`} disabled={!allow || !!account.retired_at} onClick={() => onAction({ kind: 'retire', account })}>Retire</button>
        </>} />;
      })}
    </div>)}
  </Panel>;
}

function EntryMenu({ disabled, onAction, opener }) {
  const box = useRef(null);
  const choose = (kind) => { box.current?.removeAttribute('open'); onAction({ kind, returnFocusTo: opener }); };
  return <details ref={box} className="relative" onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); box.current?.removeAttribute('open'); box.current?.querySelector('summary')?.focus(); } }}>
    <summary ref={opener} aria-disabled={disabled} className={`${BTN.primary} cursor-pointer list-none ${TAP}`} data-testid="books-new-entry">New entry ▾</summary>
    <div className="absolute right-0 z-20 mt-1 flex min-w-52 flex-col rounded-axal-sm border border-axal-hairline bg-white p-2 shadow-lg dark:border-gray-700 dark:bg-gray-900">{[['journal', 'Journal entry'], ['expense', 'Expense'], ['accrual', 'Management fee accrual']].map(([kind, label]) => <button key={kind} type="button" disabled={disabled} className={`${BTN.ghost} justify-start ${TAP}`} data-testid={`books-new-${kind}`} onClick={() => choose(kind)}>{label}</button>)}</div>
  </details>;
}
