/** D9811: Books prepares ledger requests; fee amounts always come from the Worker receipt. */
import { actRow } from './fundAdminModel.js';
import { parseMinor, toMajorString } from '../../../lib/money.js';
import { percentToBps } from '../../../lib/bps.js';

export const ACCOUNT_CATEGORIES = ['asset', 'liability', 'equity', 'income', 'expense'];
export const CLOSED = 'This accounting period is closed. Reopen it with a reason before posting.';
export const OVERLAP = 'These dates overlap a recorded accounting period. Choose a separate period.';

export function cents(raw, { signed = false } = {}) {
  const parsed = parseMinor(raw, 'USD', { allowNegative: signed });
  return parsed.ok ? parsed.minor : null;
}

export function decimal(c) {
  return toMajorString(c, 'USD') ?? '';
}

export function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function periodDays(period) {
  return validDate(period?.start_date) && validDate(period?.end_date) && period.start_date <= period.end_date
    ? (Date.parse(`${period.end_date}T00:00:00Z`) - Date.parse(`${period.start_date}T00:00:00Z`)) / 86400000 + 1 : null;
}

/** No missing act row or missing ledger scope is taken as permission. */
export function booksGate(access, fund) {
  if (!access || !actRow(access, 'fund_ledger.write')) return { allowed: false, reason: 'Permissions could not be verified. Reload before recording Books changes.' };
  const act = actRow(access, 'fund_ledger.write');
  if (act.allowed !== true) return { allowed: false, reason: act.sentence || 'This act is not open to you.' };
  if (fund?.can_manage !== true) return { allowed: false, reason: 'This ledger grants summary access only.' };
  return { allowed: true, reason: null };
}

export const blankLine = () => ({ account_id: '', debit: '', credit: '' });
const positiveId = (value) => /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;
const text = (value, max = 500) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;

export function journalCheck(form, period, accounts) {
  const errors = {};
  if (!period || period.closed) errors.period = period?.closed ? CLOSED : 'Choose an accounting period.';
  if (!validDate(form.entry_date) || form.entry_date < period?.start_date || form.entry_date > period?.end_date) errors.entry_date = 'Choose a date within this accounting period.';
  if (!text(form.description)) errors.description = 'Record a description of up to 500 characters.';
  if (!Array.isArray(form.lines) || form.lines.length < 2 || form.lines.length > 50) errors.lines = 'An entry needs between two and fifty account lines.';
  const active = new Set((accounts || []).filter((a) => a.retired_at == null).map((a) => a.id));
  const lines = (form.lines || []).map((line, i) => {
    const account_id = positiveId(line.account_id);
    const debit_cents = line.debit === '' ? 0 : cents(line.debit);
    const credit_cents = line.credit === '' ? 0 : cents(line.credit);
    if (!active.has(account_id)) errors[`account_${i}`] = 'Choose an active account in this fund.';
    if (debit_cents == null || credit_cents == null || (debit_cents > 0 && credit_cents > 0)) errors[`amount_${i}`] = 'Use whole cents on only one side of a line.';
    return { account_id, debit_cents, credit_cents };
  });
  const known = lines.every((l) => l.debit_cents != null && l.credit_cents != null);
  const debit = known ? lines.reduce((n, l) => n + l.debit_cents, 0) : null;
  const credit = known ? lines.reduce((n, l) => n + l.credit_cents, 0) : null;
  const balanced = known && Number.isSafeInteger(debit) && Number.isSafeInteger(credit) && debit > 0 && debit === credit;
  if (!balanced) errors.balance = 'Debits must equal credits above $0.00, in whole cents.';
  return { errors, valid: Object.keys(errors).length === 0, debit, credit, balanced,
    body: { entry_date: form.entry_date, description: form.description?.trim(), lines } };
}

export function periodCheck(form, periods) {
  const errors = {};
  if (!text(form.label, 100)) errors.label = 'Record a period label of up to 100 characters.';
  if (!validDate(form.start_date)) errors.start_date = 'Record a valid start date.';
  if (!validDate(form.end_date) || form.end_date < form.start_date) errors.end_date = 'Record a valid end date on or after the start.';
  if (!errors.start_date && !errors.end_date && periods.some((p) => p.start_date <= form.end_date && p.end_date >= form.start_date)) errors.start_date = OVERLAP;
  return { errors, valid: Object.keys(errors).length === 0, body: { label: form.label?.trim(), start_date: form.start_date, end_date: form.end_date } };
}

export function simpleCheck(kind, form, { period, accounts = [], line } = {}) {
  const errors = {};
  let body;
  const account = (key, categories) => {
    const id = positiveId(form[key]);
    if (!accounts.some((a) => a.id === id && a.retired_at == null && categories.includes(a.category))) errors[key] = 'Choose an active account in the required category.';
    return id;
  };
  if (kind === 'account') {
    if (!ACCOUNT_CATEGORIES.includes(form.category)) errors.category = 'Choose a category.';
    if (!/^[A-Za-z0-9_-]{1,30}$/.test(form.code || '')) errors.code = 'Use an account code of up to 30 letters, digits, _ or -.';
    if (!text(form.name, 100)) errors.name = 'Record a name of up to 100 characters.';
    body = { category: form.category, code: form.code, name: form.name?.trim() };
  } else if (kind === 'terms') {
    const annual_bps = percentToBps(form.rate);
    const basis_cents = cents(form.basis);
    if (!validDate(form.effective_date)) errors.effective_date = 'Record a valid effective date.';
    if (annual_bps == null || annual_bps > 10000) errors.rate = 'Choose an annual rate from 0 to 100%, with up to two decimals.';
    if (basis_cents == null) errors.basis = 'Record the basis in whole cents, including zero if recorded.';
    if (!text(form.source)) errors.source = 'Record a source of up to 500 characters.';
    body = { effective_date: form.effective_date, annual_bps, basis_cents, source: form.source?.trim() };
  } else if (kind === 'expense') {
    const expense_account_id = account('expense_account_id', ['expense']);
    const credit_account_id = account('credit_account_id', ['asset', 'liability']);
    const amount_cents = cents(form.amount);
    if (!amount_cents) errors.amount = 'Record an amount above $0.00 in whole cents.';
    if (!validDate(form.entry_date) || form.entry_date < period?.start_date || form.entry_date > period?.end_date) errors.entry_date = 'Choose a date within this accounting period.';
    if (!text(form.description)) errors.description = 'Record a description of up to 500 characters.';
    body = { expense_account_id, credit_account_id, amount_cents, entry_date: form.entry_date, description: form.description?.trim() };
  } else if (kind === 'accrual') {
    body = { expense_account_id: account('expense_account_id', ['expense']), payable_account_id: account('payable_account_id', ['liability']) };
  } else if (kind === 'reopen') {
    if (!text(form.reason)) errors.reason = 'Record the reason for reopening, up to 500 characters.';
    body = { closed: false, reason: form.reason?.trim() };
  } else if (kind === 'tie') {
    if (!text(form.statement_reference, 100)) errors.statement_reference = 'Record the statement reference, up to 100 characters.';
    if (!text(form.statement_line_reference, 100)) errors.statement_line_reference = 'Record the statement line reference, up to 100 characters.';
    if (!validDate(form.statement_date)) errors.statement_date = 'Record a valid statement date.';
    const amount = Number.isSafeInteger(line?.debit_cents) && Number.isSafeInteger(line?.credit_cents) ? line.debit_cents - line.credit_cents : null;
    if (!Number.isSafeInteger(amount)) errors.line = 'The ledger line amount is unavailable. Reload before tying it.';
    body = { statement_reference: form.statement_reference?.trim(), statement_line_reference: form.statement_line_reference?.trim(), statement_date: form.statement_date, statement_amount_cents: amount };
  } else if (kind === 'rename') {
    if (!text(form.name, 100)) errors.name = 'Record a name of up to 100 characters.';
    body = { name: form.name?.trim() };
  } else if (kind === 'close') {
    if (!period || period.closed) errors.period = 'Choose an open accounting period.';
    body = { closed: true };
  }
  else body = {};
  if (kind === 'reopen' && (!period || !period.closed)) errors.period = 'Choose a closed accounting period to reopen.';
  if (['expense', 'accrual', 'tie', 'undo'].includes(kind) && (!period || period.closed)) errors.period = period?.closed ? CLOSED : 'Choose an accounting period.';
  return { errors, valid: Object.keys(errors).length === 0, body };
}

export function reversingForm(entry) {
  return { entry_date: '', description: `Reverses: ${entry.description || entry.uid || entry.id}`.slice(0, 500), lines: (entry.lines || []).map((l) => ({ account_id: String(l.account_id), debit: decimal(l.credit_cents), credit: decimal(l.debit_cents) })) };
}
