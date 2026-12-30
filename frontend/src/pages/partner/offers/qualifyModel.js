/**
 * D10654 part 3 (#10654): the pure rules the service comparison screens read: how a figure, a verdict and a fault are
 * worded, and how a form becomes the body the Worker reads. No price is worked out here; every figure is the Worker's.
 */
import { formatMinor, parseMinor, toMajorString } from '../../../lib/money.js';

export const COST_LINES = [['delivery', 'Delivery'], ['acquisition_losses', 'Acquisition losses'], ['infrastructure', 'Infrastructure'], ['support', 'Support'], ['follow_up', 'Follow-up']];
export const HOUR_INPUTS = [['baseline_hours', 'Labour per case today'], ['setup_hours', 'Setup, once']];
export const CASH_INPUTS = [['external_cash_now', 'External cash per case today'], ['external_cash_assisted', 'External cash per case with your service'], ['one_time_cash', 'One-time cash cost']];
const LABELS = Object.fromEntries([['case_count', 'Cases (N)'], ['hourly_value', 'Hourly value of buyer time'], ['retained', 'Review the buyer keeps'], ...HOUR_INPUTS, ...CASH_INPUTS, ...COST_LINES]);

/** A recorded day. The Worker's times are UTC with no zone, so only the date part is read. */
export function day(v) {
  const d = new Date(`${String(v || '').slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}
export const moneyCents = (cents, currency) => (cents == null ? null : formatMinor(cents, currency, { locale: 'en-US', trimWhole: true }).replace(/^-/, '−'));
export const hours = (n) => (n == null ? null : `${String(n).replace(/^-/, '−')} h`);
export const roomText = (room, currency) => (room ? `${moneyCents(room.from_cents, currency)}–${moneyCents(room.to_cents, currency)}` : null);
export const sourceLine = (v) => (v?.source || v?.date ? [v.source, v.date && day(v.date)].filter(Boolean).join(' · ') : null);

/** A verdict as a mark, a word and a tone; the words alone carry it. */
export function verdictOf({ verdict, faults, room, scope_label: label }, currency) {
  if (verdict === 'overlap') return { mark: '✓', word: 'Overlap', tone: 'ok', detail: roomText(room, currency) };
  if (verdict === 'narrow_scope') return { mark: '◐', word: 'Narrow scope', tone: 'warn', detail: [label, roomText(room, currency)].filter(Boolean).join(' · ') || null };
  if (verdict === 'no_viable_overlap') return { mark: '✕', word: 'No viable overlap', tone: 'danger', detail: null };
  const n = typeof faults === 'number' ? faults : faults?.length || 0;
  return { mark: '⊘', word: 'No recommendation', tone: 'neutral', detail: n ? `${n} ${n === 1 ? 'input' : 'inputs'}` : null };
}

/** One input at fault, named, with what fixes it. */
export function faultText(f, currency) {
  const step = f.field.startsWith('retained: ') ? f.field.slice(10) : null;
  const name = `${step ? `Review step “${step}”` : LABELS[f.field] || f.field}${f.scope === 'narrow' ? ' (smaller scope)' : ''}`;
  if (f.problem === 'zero') return { name, state: 'Zero', fix: 'Enter at least 1. Setup and one-time cash can’t be spread over zero cases.' };
  if (f.problem === 'currency') return { name, state: 'Two currencies', fix: `It is in ${f.currency}; the comparison is in ${currency}. StudioOS doesn’t convert currencies. Enter it in ${currency}, or move every amount to ${f.currency}.` };
  if (f.problem === 'source_missing') return { name, state: 'Source not recorded', fix: 'Say where the figure came from.' };
  if (f.problem === 'date_missing') return { name, state: 'Date not recorded', fix: 'Give the date it was measured or quoted.' };
  if (f.field === 'case_count') return { name, state: 'Not recorded', fix: 'Enter how many comparable cases the buyer expects.' };
  if (f.field === 'retained') return { name, state: 'Not recorded', fix: 'List the steps the buyer’s team still does. If there are none, add one step of 0 hours.' };
  return { name, state: 'Not recorded', fix: 'Enter 0 if there truly is none; a blank is not zero.' };
}

const plain = (n) => String(n).replace(/^-/, '−');
/** The worked formula with this version's own numbers. */
export function formulaText({ hourly_value: rate, case_count: n }, scope, figures, currency) {
  const cash = figures.cash_avoided_per_case_cents;
  return `${moneyCents(rate.cents, currency)} × (${plain(scope.baseline_hours.hours)} h − ${plain(figures.retained_hours_per_case)} h − ${plain(scope.setup_hours.hours)} h ÷ ${n.cases}) `
    + `${cash < 0 ? '−' : '+'} ${moneyCents(Math.abs(cash), currency)} − ${moneyCents(scope.one_time_cash.cents, currency)} ÷ ${n.cases}`;
}

const STATE_WORDS = { open: 'No decision yet', requested: 'Waiting for approval', approved: 'Approved', refused: 'Not approved', declined: 'Declined' };
export const stateText = (state) => STATE_WORDS[state] || 'Unknown';
const EVENT_WORDS = { requested: 'Approval requested', withdrawn: 'Request withdrawn', approved: 'Approved', refused: 'Not approved', declined: 'Declined' };
export const eventText = (e) => EVENT_WORDS[e.kind] || e.kind;

/** What a refused or failed write says. The Worker's own sentence only for a code listed here. */
const OWN_WORDS = ['invalid_input', 'comparison_changed', 'version_locked', 'nothing_waiting', 'already_decided', 'not_the_approver', 'cannot_approve_own', 'approver_not_in_firm',
  'no_verdict_to_approve', 'price_outside_room', 'sale_not_linked', 'no_pilot', 'pilot_cancelled', 'more_than_pilot', 'support_read_only', 'nothing_to_offer', 'too_many_versions', 'request_id_reused'];
export const refusalText = (e) => {
  const code = e?.data?.error || e?.code;
  const says = e?.data?.message || e?.message;
  return OWN_WORDS.includes(code) && typeof says === 'string' ? says : null;
};

/* ------------------------------------------------------------------ the form */

const blankMoney = (currency) => ({ amount: '', currency, source: '', date: '' });
const blankHours = () => ({ hours: '', source: '', date: '' });
export const blankStep = () => ({ step: '', who: '', ...blankHours() });
const blankScope = (currency) => ({
  ...Object.fromEntries(HOUR_INPUTS.map(([k]) => [k, blankHours()])), ...Object.fromEntries(CASH_INPUTS.map(([k]) => [k, blankMoney(currency)])), retained: [blankStep()],
});
const blankCosts = (currency) => Object.fromEntries(COST_LINES.map(([k]) => [k, blankMoney(currency)]));
export const blankNarrow = (currency) => ({ label: '', scope: blankScope(currency), costs: blankCosts(currency) });

export const blankDraft = (currency = 'USD') => ({
  service_name: '', buyer_name: '', currency, case_count: { cases: '', window: '', source: '', date: '' }, hourly_value: blankMoney(currency),
  scope: blankScope(currency), costs: blankCosts(currency), narrow: null, second: { criterion: '', hours_per_case: '', cases: '' },
});

const str = (v) => (v == null ? '' : String(v));
const moneyDraft = (m, currency) => ({ amount: m.cents == null ? '' : toMajorString(m.cents, m.currency), currency: m.currency || currency, source: str(m.source), date: str(m.date) });
const hoursDraft = (v) => ({ hours: str(v.hours), source: str(v.source), date: str(v.date) });
const costsDraft = (k, currency) => Object.fromEntries(COST_LINES.map(([f]) => [f, moneyDraft(k[f], currency)]));
const scopeDraft = (s, currency) => ({
  ...Object.fromEntries(HOUR_INPUTS.map(([f]) => [f, hoursDraft(s[f])])), ...Object.fromEntries(CASH_INPUTS.map(([f]) => [f, moneyDraft(s[f], currency)])),
  retained: s.retained.length ? s.retained.map((r) => ({ step: r.step, who: str(r.who), ...hoursDraft(r) })) : [blankStep()],
});

/** A saved version, back in the form. */
export function draftFrom(v) {
  const { inputs: i, costs: k, currency } = v;
  return {
    service_name: v.service_name, buyer_name: v.buyer_name, currency,
    case_count: { cases: str(i.case_count.cases), window: str(i.case_count.window), source: str(i.case_count.source), date: str(i.case_count.date) },
    hourly_value: moneyDraft(i.hourly_value, currency), scope: scopeDraft(i.full, currency), costs: costsDraft(k.full, currency),
    narrow: i.narrow ? { label: i.narrow.label, scope: scopeDraft(i.narrow, currency), costs: costsDraft(k.narrow, currency) } : null,
    second: { criterion: str(i.second_purchase?.criterion), hours_per_case: str(i.second_purchase?.hours_per_case), cases: str(i.second_purchase?.cases) },
  };
}

/** Moves the comparison's currency, taking with it every amount that was in the old one. An amount in a third stays. */
export function withCurrency(d, next) {
  const move = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v && typeof v === 'object' && 'amount' in v && v.currency === d.currency ? { ...v, currency: next } : v]));
  return { ...move(d), currency: next, scope: move(d.scope), costs: move(d.costs), narrow: d.narrow && { ...d.narrow, scope: move(d.narrow.scope), costs: move(d.narrow.costs) } };
}

const HOURS_RE = /^\d{1,6}([.,]\d{1,2})?$/;
const WHOLE_RE = /^\d{1,7}$/;

/**
 * The body the Worker reads, or the fields a person has to look at. A blank is sent as null, never as zero: the Worker
 * then stores the version and names what is missing.
 */
export function bodyFrom(d) {
  const errors = {};
  const words = (v) => v.trim() || null;
  const src = (v) => ({ source: words(v.source), date: v.date || null });
  const num = (raw, path, re, says) => {
    const t = raw.trim();
    if (!t) return null;
    if (!re.test(t)) { errors[path] = says; return null; }
    return Number(t.replace(',', '.'));
  };
  const hrs = (raw, path) => num(raw, path, HOURS_RE, 'Enter hours like 3 or 2.5.');
  const cash = (m, path) => {
    const t = m.amount.trim();
    let cents = null;
    if (t) {
      const p = parseMinor(t, m.currency);
      if (p.ok) cents = p.minor; else errors[path] = p.message;
    }
    return { cents, currency: cents === null ? null : m.currency, ...src(m) };
  };
  const scope = (s, at) => ({
    ...Object.fromEntries(HOUR_INPUTS.map(([f]) => [f, { hours: hrs(s[f].hours, `${at}.${f}`), ...src(s[f]) }])),
    ...Object.fromEntries(CASH_INPUTS.map(([f]) => [f, cash(s[f], `${at}.${f}`)])),
    retained: s.retained.flatMap((r, n) => {
      if (!Object.values(r).some((v) => v.trim())) return [];
      if (!r.step.trim()) errors[`${at}.retained.${n}`] = 'Name this step, or clear it.';
      return [{ step: r.step.trim(), who: words(r.who), hours: hrs(r.hours, `${at}.retained.${n}.hours`), ...src(r) }];
    }),
  });
  const costs = (k, at) => Object.fromEntries(COST_LINES.map(([f]) => [f, cash(k[f], `${at}.${f}`)]));

  if (!d.service_name.trim()) errors.service_name = 'Name the service.';
  if (!d.buyer_name.trim()) errors.buyer_name = 'Name the buyer.';
  if (d.narrow && !d.narrow.label.trim()) errors['narrow.label'] = 'Name the smaller scope.';
  const second = { criterion: d.second.criterion.trim(), hours_per_case: hrs(d.second.hours_per_case, 'second.hours_per_case'), cases: num(d.second.cases, 'second.cases', /^[1-9]\d{0,6}$/, 'Enter a whole number of 1 or more.') };
  if (!second.criterion && (second.hours_per_case !== null || second.cases !== null)) errors['second.criterion'] = 'Say what would justify a second purchase.';
  const body = {
    service_name: d.service_name.trim(), buyer_name: d.buyer_name.trim(), currency: d.currency,
    inputs: {
      case_count: { cases: num(d.case_count.cases, 'case_count', WHOLE_RE, 'Enter a whole number of cases.'), window: words(d.case_count.window), ...src(d.case_count) },
      hourly_value: cash(d.hourly_value, 'hourly_value'), full: scope(d.scope, 'scope'),
      narrow: d.narrow && { label: d.narrow.label.trim(), ...scope(d.narrow.scope, 'narrow.scope') }, second_purchase: second.criterion ? second : null,
    },
    costs: { full: costs(d.costs, 'costs'), narrow: d.narrow && costs(d.narrow.costs, 'narrow.costs') },
  };
  return { body, errors };
}

/** One id per decision as filled in, so a retry of the same one is the same request. */
export function requestIds(make = () => crypto.randomUUID()) {
  let last = null;
  return (body) => {
    const key = JSON.stringify(body);
    if (last?.key !== key) last = { key, id: make() };
    return last.id;
  };
}
