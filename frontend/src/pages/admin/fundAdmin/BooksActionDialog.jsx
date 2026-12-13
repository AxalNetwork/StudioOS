import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Lightbox } from '../../../ui';
import { bpsPercent } from '../../../lib/bps.js';
import { BTN, INPUT } from '../../account/AccountCenter';
import { Effects } from './MoneyFlow';
import { LABEL } from './FundTabs';
import { money, refusalText } from './fundAdminModel';
import { NUM, TAP } from './parts';
import { ACCOUNT_CATEGORIES, blankLine, decimal, journalCheck, periodCheck, periodDays, reversingForm, simpleCheck } from './booksModel';

const TITLES = { journal: 'Post a journal entry', expense: 'Record an expense', accrual: 'Run the fee accrual', account: 'Add account', period: 'New period', terms: 'Record books fee terms', close: 'Close period', reopen: 'Reopen period', tie: 'Tie line to statement', undo: 'Undo statement tie', rename: 'Rename account', retire: 'Retire account' };
const ACTS = { journal: 'Post entry', expense: 'Record expense', accrual: 'Accrue management fee', account: 'Add account', period: 'Record period', terms: 'Record books terms', close: 'Close period', reopen: 'Reopen period', tie: 'Tie line to statement', undo: 'Undo statement tie', rename: 'Rename account', retire: 'Retire account' };
const NOTE = 'm-0 rounded-axal-sm border border-axal-hairline bg-gray-50 px-3 py-2 text-[12.5px] text-axal-ink dark:border-gray-700 dark:bg-gray-950 dark:text-gray-200';

function initial(action) {
  if (action.form) return action.form;
  if (action.kind === 'journal') return action.entry ? reversingForm(action.entry) : { entry_date: '', description: '', lines: [blankLine(), blankLine()] };
  return { category: action.category || 'asset', code: '', name: action.account?.name || '', label: '', start_date: '', end_date: '', effective_date: '', rate: '', basis: '', source: '', expense_account_id: '', credit_account_id: '', payable_account_id: '', entry_date: '', description: '', amount: '', reason: '', statement_reference: '', statement_line_reference: '', statement_date: '' };
}

/** Prepare → Review → explicit act → server receipt. No money-moving authentication step or fee preview. */
export default function BooksActionDialog({ action, fund, accounts, terms, feesReference, allow, reason, ledger, returnFocusTo, onClose, onRecorded, onReload, onAction }) {
  const kind = action.kind;
  const period = fund.period;
  const id = useId();
  const [form, setForm] = useState(() => initial(action));
  const [step, setStep] = useState(['close', 'retire', 'undo'].includes(kind) ? 'review' : 'prepare');
  const [touched, setTouched] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [serverFields, setServerFields] = useState({});
  const [conflict, setConflict] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const checked = kind === 'journal' ? journalCheck(form, period, accounts)
    : kind === 'period' ? periodCheck(form, fund.periods || [])
      : simpleCheck(kind, form, { period, accounts, line: action.line });
  const errors = { ...checked.errors, ...serverFields };
  const change = (key, value) => {
    setForm((old) => ({ ...old, [key]: value }));
    setTouched((old) => ({ ...old, [key]: true }));
    setServerFields((old) => { const next = { ...old }; delete next[key]; return next; });
    setError('');
  };
  const activeAccounts = accounts.filter((a) => a.retired_at == null);
  const field = (key, label, { type = 'text', options = null, hint = null, readOnly = false, value = form[key] ?? '' } = {}) => {
    const message = (touched[key] || serverFields[key]) && errors[key];
    const attrs = { id: `${id}-${key}`, value, disabled: busy, readOnly, 'aria-invalid': message ? 'true' : undefined,
      'aria-describedby': message ? `${id}-${key}-error` : undefined, 'data-testid': `books-${key}`, className: `${INPUT} mt-1 min-h-11`,
      onChange: (e) => change(key, e.target.value) };
    return <label className={LABEL} key={key} htmlFor={attrs.id}>{label}
      {options ? <select {...attrs}><option value="">Choose…</option>{options.map(([v, name]) => <option key={v} value={v}>{name}</option>)}</select> : <input {...attrs} type={type} />}
      {hint && <span className="mt-1 block text-[12px] font-normal text-axal-muted dark:text-gray-400">{hint}</span>}
      {message && <span id={`${id}-${key}-error`} role="alert" className="mt-1 block text-[12px] text-red-700 dark:text-red-300">{message}</span>}
    </label>;
  };
  const accountField = (key, label, categories) => field(key, label, { options: activeAccounts.filter((a) => !categories || categories.includes(a.category)).map((a) => [String(a.id), `${a.code} · ${a.name}`]) });
  const accountName = (value) => { const row = accounts.find((a) => a.id === value); return row ? `${row.code} · ${row.name}` : 'Not recorded'; };
  const returnTo = (next) => onAction({ ...next, returnAction: { ...action, form } });
  const review = () => { if (checked.valid && allow) { setStep('review'); setError(''); } };
  const record = async () => {
    if (!checked.valid || !allow || busy) return;
    setBusy(true); setError(''); setConflict(false);
    try {
      const body = checked.body;
      let out;
      if (kind === 'journal') out = await ledger.postEntry(fund.id, period.id, body);
      else if (kind === 'expense') out = await ledger.recordExpense(fund.id, period.id, body);
      else if (kind === 'accrual') out = await ledger.accrueFee(fund.id, period.id, body);
      else if (kind === 'account') out = await ledger.addAccount(fund.id, body);
      else if (kind === 'period') out = await ledger.createPeriod(fund.id, body);
      else if (kind === 'terms') out = await ledger.recordFeeTerms(fund.id, body);
      else if (kind === 'close' || kind === 'reopen') out = await ledger.setPeriodState(fund.id, period.id, body);
      else if (kind === 'tie') out = await ledger.reconcile(fund.id, action.line.id, body);
      else if (kind === 'undo') out = await ledger.undoReconciliation(fund.id, action.line.id);
      else if (kind === 'rename') out = await ledger.renameAccount(fund.id, action.account.id, body.name);
      else if (kind === 'retire') out = await ledger.retireAccount(fund.id, action.account.id);
      else throw new Error('This Books act is unavailable.');
      setReceipt(out || {}); setStep('receipt');
      await onRecorded();
    } catch (cause) {
      const sentence = refusalText(cause, 'The Books record could not be saved.');
      setError(sentence); setConflict(cause?.status === 409);
      if (cause?.status === 400) {
        const key = /date|period label/i.test(sentence) ? (kind === 'terms' ? 'effective_date' : kind === 'period' ? 'start_date' : 'entry_date')
          : /account/i.test(sentence) ? 'lines' : /description/i.test(sentence) ? 'description' : null;
        if (key) setServerFields({ [key]: sentence });
      }
    } finally { setBusy(false); }
  };
  const rows = kind === 'journal' ? [
    ['Period', `${period?.label || 'Not recorded'} · ${form.entry_date}`], ['Description', form.description],
    ['Debits', money(checked.debit) ?? 'Not recorded'], ['Credits', money(checked.credit) ?? 'Not recorded'], ['Balance', checked.balanced ? 'Balanced' : 'Out of balance'],
  ] : kind === 'accrual' ? [
    ['Period', `${period?.label || 'Not recorded'} · ${period?.start_date || 'Not recorded'} to ${period?.end_date || 'Not recorded'} · ${periodDays(period) ?? 'Not recorded'} days`],
    ['Rule', `Basis × annual rate × ${periodDays(period) ?? 'recorded'} days ÷ 365, rounded to the cent`],
    ['Terms', 'Books terms effective on or before the period end; they must apply from its start.'],
    ['Dated', period?.end_date || 'Not recorded'], ['Description', `Management fee: ${period?.label || 'Not recorded'}`],
    ['Fee', 'Shown on the posting receipt. One accrual per period.'],
  ] : kind === 'close' ? [
    ['Period', period?.label || 'Not recorded'], ['Posted entries read', String(fund.journal?.length ?? 'Not recorded')],
    ['Balance check', (fund.journal || []).every((e) => e.debit_cents === e.credit_cents) ? 'Recorded posted entries balance' : 'Out of balance'],
    ['Final check', 'Unposted entries and balance are checked again before closing.'],
  ] : kind === 'expense' ? [['Period', period?.label || 'Not recorded'], ['Date', form.entry_date], ['Description', form.description], ['Debit', `${accountName(checked.body.expense_account_id)} · ${money(checked.body.amount_cents) ?? 'Not recorded'}`], ['Credit', `${accountName(checked.body.credit_account_id)} · ${money(checked.body.amount_cents) ?? 'Not recorded'}`]]
    : kind === 'account' ? [['Category', form.category], ['Code', form.code], ['Name', form.name]]
      : kind === 'period' ? [['Period', form.label], ['From', form.start_date], ['To', form.end_date]]
        : kind === 'terms' ? [['Effective date', form.effective_date], ['Annual rate', bpsPercent(checked.body.annual_bps) ?? 'Not recorded'], ['Basis', money(checked.body.basis_cents) ?? 'Not recorded'], ['Source', form.source], ['Effect', 'Record Books accrual terms. Fees billing keeps its separate terms.']]
          : kind === 'reopen' ? [['Period', period?.label || 'Not recorded'], ['Reason', form.reason], ['Effect', 'Allow new postings in this period and record the reason for reopening.']]
            : kind === 'tie' ? [['Line', `${action.line.code} · ${action.line.name}`], ['Statement amount', money(checked.body.statement_amount_cents) ?? 'Unavailable'], ['Statement', form.statement_reference], ['Statement line', form.statement_line_reference], ['Statement date', form.statement_date], ['Effect', 'Record this statement tie. Keep the ledger line and amount.']]
              : kind === 'rename' ? [['Account', `${action.account.code} · ${action.account.name}`], ['New name', form.name]]
                : kind === 'undo' ? [['Line', `${action.line.code} · ${action.line.name}`], ['Effect', 'Clear this statement tie and attribution. Keep the ledger line and its amount.']]
    : kind === 'retire' ? [['Account', `${action.account.code} · ${action.account.name}`], ['Effect', 'Keep historical ledger rows. Refuse new postings to this account.']]
      : [];
  const actLabel = kind === 'journal' && checked.valid ? `Post ${money(checked.debit)} entry`
    : kind === 'expense' && checked.valid ? `Record ${money(checked.body.amount_cents)} expense`
      : kind === 'accrual' ? `Accrue ${period?.label || 'this period'} management fee` : ACTS[kind];
  const errorBlock = error && <div role="alert" className="rounded-axal-sm border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200" data-testid="books-save-error">
    {error} <span>Your edit is kept here.</span>{conflict && <button type="button" className={`ml-2 underline ${TAP}`} onClick={async () => { await onReload(); setStep('prepare'); }}>Reload</button>}
  </div>;
  return <Lightbox label={TITLES[kind]} title={step === 'receipt' ? 'Recorded in Books' : TITLES[kind]} sub={`${fund.name} · ${period?.label || 'No period selected'}`} width={kind === 'journal' ? 760 : 620} returnFocusTo={returnFocusTo} onClose={busy ? () => {} : onClose} testId="books-action-dialog">
    <div className="flex min-w-0 flex-col gap-4 px-5 py-4 [overflow-wrap:anywhere]">
      <ol aria-label="Books recording steps" className="m-0 flex list-none flex-wrap gap-3 p-0 text-[12px] text-axal-muted dark:text-gray-400">
        {['prepare', 'review', 'receipt'].map((item, i) => <li key={item} aria-current={step === item ? 'step' : undefined} className={step === item ? 'font-bold text-axal-ink dark:text-gray-100' : ''}>{i + 1} · {item.charAt(0).toUpperCase() + item.slice(1)}</li>)}
      </ol>
      {step === 'receipt' ? <>
        <p role="status" className={NOTE} data-testid="books-receipt">{kind === 'accrual' ? `Accrued ${Number.isSafeInteger(receipt.fee_cents) ? money(receipt.fee_cents) : 'Unavailable'} · fee terms ${receipt.fee_terms_id ?? 'Not recorded'}` : 'Recorded in Books.'}</p>
        <Effects rows={Object.entries(receipt).map(([key, value]) => [key.replaceAll('_', ' '), value == null ? 'Not recorded' : key.endsWith('_cents') ? money(value) ?? 'Unavailable' : String(value)])} />
        {kind === 'close' && <p className={NOTE}>Closed by {fund.period?.closed_by || 'Not recorded'} · {fund.period?.closed_at || 'Not recorded'}</p>}
        {kind === 'reopen' && <p className={NOTE}>Reopened · Reason: {form.reason}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          {action.returnAction && <button className={`${BTN.ghost} ${TAP}`} onClick={() => onAction(action.returnAction)}>Back to {TITLES[action.returnAction.kind]}</button>}
          {kind === 'accrual' && <button className={`${BTN.ghost} ${TAP}`} onClick={() => onAction({ kind: 'close' })}>Review the close</button>}
          <button className={`${BTN.primary} ${TAP}`} onClick={onClose}>Back to Books</button>
        </div>
      </> : <>
        {!allow && <p role="status" className={NOTE} data-testid="books-act-refused">{reason}</p>}
        {errorBlock}
        {step === 'prepare' && <div className="flex min-w-0 flex-col gap-3" data-testid="books-prepare">
          {action.entry && <p className={NOTE}>The original entry stays. Each debit and credit starts swapped; review every value and choose a date before posting.</p>}
          {kind === 'account' && <>{field('category', 'Category', { options: ACCOUNT_CATEGORIES.map((c) => [c, c]) })}{field('code', 'Code')}{field('name', 'Name')}</>}
          {kind === 'rename' && field('name', 'Name')}
          {kind === 'period' && <>{field('label', 'Period label')}{field('start_date', 'Start date', { type: 'date' })}{field('end_date', 'End date', { type: 'date' })}<p className={NOTE}>{(fund.periods || []).map((p) => `${p.label}: ${p.start_date} to ${p.end_date}`).join(' · ') || 'No recorded period.'}</p></>}
          {kind === 'reopen' && field('reason', 'Reason for reopening', { hint: 'Required · up to 500 characters' })}
          {kind === 'terms' && <>
            <p className={NOTE}>Books accrue from these terms. The Fees tab bills LPs from its own separate records. <Link to={`/admin/fund-admin/fees?fund=${fund.id}`} className="underline">Open Fees</Link></p>
            <p className={NOTE}>Fees tab reference: {feesReference.status === 'ready' ? (feesReference.data?.terms || []).filter((t) => t.status === 'confirmed').map((t) => `${bpsPercent(t.annual_bps) ?? 'Not recorded'} · ${t.effective_from || 'Not recorded'}`).join(' · ') || 'Not recorded' : feesReference.status === 'unreadable' ? 'Unavailable' : 'Reading…'}</p>
            {field('effective_date', 'Effective date', { type: 'date' })}{field('rate', 'Annual rate (%)', { hint: '0 to 100%, up to two decimal places' })}{field('basis', 'Basis amount ($)')}{field('source', 'Source')}
          </>}
          {(kind === 'journal' || kind === 'expense') && <>{field('entry_date', 'Date', { type: 'date', hint: `${period?.start_date || 'Not recorded'} to ${period?.end_date || 'Not recorded'}` })}{field('description', 'Description', { hint: 'Up to 500 characters' })}</>}
          {kind === 'journal' && <>
            {(form.lines || []).map((line, i) => <fieldset key={i} className="grid min-w-0 gap-2 rounded-axal-sm border border-axal-hairline p-3 sm:grid-cols-[2fr_1fr_1fr_auto] dark:border-gray-700"><legend className="text-[12px]">Line {i + 1}</legend>
              <label className={LABEL}>Account<select className={`${INPUT} min-h-11`} value={line.account_id} data-testid={`books-line-${i}-account`} onChange={(e) => change('lines', form.lines.map((l, n) => n === i ? { ...l, account_id: e.target.value } : l))}><option value="">Choose…</option>{activeAccounts.map((a) => <option key={a.id} value={String(a.id)}>{a.code} · {a.name}</option>)}</select></label>
              {['debit', 'credit'].map((side) => <label key={side} className={LABEL}>{side === 'debit' ? 'Debit ($)' : 'Credit ($)'}<input inputMode="decimal" className={`${INPUT} min-h-11 ${NUM}`} value={line[side]} data-testid={`books-line-${i}-${side}`} onChange={(e) => change('lines', form.lines.map((l, n) => n === i ? { ...l, [side]: e.target.value } : l))} /></label>)}
              <button type="button" className={`${BTN.ghost} ${TAP}`} disabled={form.lines.length <= 2} onClick={() => change('lines', form.lines.filter((_, n) => n !== i))}>Remove line {i + 1}</button>
              {(errors[`account_${i}`] || errors[`amount_${i}`]) && touched.lines && <p role="alert" className="text-[12px] text-red-700 dark:text-red-300 sm:col-span-4">{errors[`account_${i}`] || errors[`amount_${i}`]}</p>}
            </fieldset>)}
            {serverFields.lines && <p role="alert" className="text-red-700 dark:text-red-300">{serverFields.lines}</p>}
            <button type="button" className={`${BTN.ghost} ${TAP}`} disabled={form.lines.length >= 50} onClick={() => change('lines', [...form.lines, blankLine()])}>Add line</button>
            <p className={`sticky bottom-0 ${NOTE} ${NUM}`} data-testid="books-entry-balance">Debits {money(checked.debit) ?? 'Not recorded'} · Credits {money(checked.credit) ?? 'Not recorded'} · {checked.balanced ? 'Balanced' : checked.debit != null && checked.credit != null ? `Out of balance by ${money(Math.abs(checked.debit - checked.credit))}` : 'Amounts not recorded'}</p>
          </>}
          {kind === 'expense' && <>{accountField('expense_account_id', 'Expense account', ['expense'])}{accountField('credit_account_id', 'Paid from or owed on', ['asset', 'liability'])}{field('amount', 'Amount ($)', { hint: 'Above $0.00, whole cents' })}
            {!activeAccounts.some((a) => a.category === 'expense') && <p className={NOTE}>Add an expense account first. <button className={`underline ${TAP}`} onClick={() => returnTo({ kind: 'account', category: 'expense' })}>Add expense account</button></p>}
          </>}
          {kind === 'accrual' && <>{accountField('expense_account_id', 'Fee expense account', ['expense'])}{accountField('payable_account_id', 'Fee payable account', ['liability'])}
            <p className={NOTE}>Recorded books terms: {terms.status === 'ready' ? terms.data.items.map((t) => `${bpsPercent(t.annual_bps) ?? 'Not recorded'} from ${t.effective_date}`).join(' · ') || 'Not recorded' : terms.status === 'unreadable' ? 'Unavailable' : 'Reading…'}</p>
            <button type="button" className={`${BTN.ghost} ${TAP}`} onClick={() => returnTo({ kind: 'terms' })}>Record books terms</button>
          </>}
          {kind === 'tie' && <><p className={NOTE}>{action.line.code} · {action.line.name} · {money(action.line.debit_cents - action.line.credit_cents)} · ledger amount locked</p>{field('statement_reference', 'Statement reference')}{field('statement_line_reference', 'Statement line reference')}{field('statement_date', 'Statement date', { type: 'date' })}{field('statement_amount', 'Statement amount ($)', { readOnly: true, value: decimal(action.line.debit_cents - action.line.credit_cents) })}</>}
          {checked.errors.period && <p role="alert" className={NOTE}>{checked.errors.period}</p>}
          {!checked.valid && <p className="text-[12px] text-axal-muted dark:text-gray-400">Complete the required fields{kind === 'journal' ? ' and balance the entry above $0.00' : ''} before Review.</p>}
        </div>}
        {step === 'review' && <div className="flex flex-col gap-3" data-testid="books-review"><Effects rows={rows} /><p className={NOTE}>Authenticate: not required. This Admin act moves no money.</p></div>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={`${BTN.ghost} ${TAP}`} disabled={busy} onClick={step === 'review' && !['close', 'retire', 'undo'].includes(kind) ? () => setStep('prepare') : onClose}>{step === 'review' && !['close', 'retire', 'undo'].includes(kind) ? 'Back to edit' : 'Cancel'}</button>
          <button type="button" className={`${BTN.primary} ${TAP}`} data-testid={step === 'prepare' ? 'books-review-go' : 'books-record-go'} disabled={busy || !allow || !checked.valid} onClick={step === 'prepare' ? review : record}>{busy ? 'Saving…' : step === 'prepare' ? 'Review' : actLabel}</button>
        </div>
      </>}
    </div>
  </Lightbox>;
}
