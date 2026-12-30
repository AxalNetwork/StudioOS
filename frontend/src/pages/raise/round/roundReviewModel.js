/**
 * D10647 part 3 (#10647): the round review's words, pure. Every figure, state and reason is the Worker's
 * (`/api/round-revisions`); nothing here works out a dilution, a runway or a total. It also turns the funding-goal
 * form into the one request a new revision takes.
 */
import { exponentOf, formatMicro, parseMinor, toMajorString } from '../../../lib/money.js';
import { amount, dayText, shortDay } from '../useoffunds/runwayBridgeModel.js';

export { amount, dayText };
export const NEW_MONEY = 'This round Investors';
export const count = (n) => Number(n).toLocaleString('en-US');
export const percent = (n) => (typeof n === 'number' && Number.isFinite(n) ? `${n.toFixed(2)}%` : null);
export const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
export const roundName = (round) => round?.name || 'This round';

/** Glyph, word and border of each state. A glyph repeats only across domains, never inside one (RRV-07). */
export const REVISION_CHIP = { draft: ['◔', 'Draft', 'violet'], in_review: ['◑', 'In review', 'amber'], withdrawn: ['◔', 'Draft · review withdrawn', 'violet'], superseded: ['⊖', 'Superseded', 'dotted'] };
export const GAP_CHIP = { open: ['○', 'Open', 'solid'], in_progress: ['◐', 'In progress', 'solid'], done: ['✓', 'Done', 'green'], unassigned: ['+', 'Unassigned', 'dashed'] };
export const gapState = (g) => (g.state === 'done' ? 'done' : g.assignee?.can_reach ? g.state : 'unassigned');
export const GAP_ORDER = ['done', 'in_progress', 'open', 'unassigned'];
/** How many rows show each chip, so the chips add up to the list. */
export const gapCounts = (items) => Object.fromEntries(GAP_ORDER.map((k) => [k, items.filter((g) => gapState(g) === k).length]));
export const openOf = (items) => { const open = items.filter((g) => g.state !== 'done').length; return `${count(open)} open of ${count(items.length)}`; };
export const personName = (p) => p?.name || (p ? `Member ${p.user_id}` : null);
export const ownerWords = (g) => (!g.assignee ? 'No owner' : g.assignee.can_reach ? personName(g.assignee) : `${g.assignee.name || 'A former member'}, who can no longer open this round`);

/** What stops a gap being marked done, before the Worker is asked. Null when nothing here does. */
export function doneBlock(gap, instruments, evidenceRef = gap.evidence?.state === 'attached' ? gap.evidence.ref : null) {
  if (gap.term) {
    if (instruments?.state !== 'ok') return 'The cap table could not be read, so whether the term is recorded is not known.';
    const term = instruments.items.find((i) => i.instrument_uid === gap.instrument_uid)?.terms.find((t) => t.term === gap.term);
    if (term && term.state !== 'recorded') return `Record the ${term.label.toLowerCase()} on the cap table first, then save a new revision. Done is never set by hand over a missing term.`;
  }
  return evidenceRef ? null : 'Attach the evidence first. A gap is never marked done without it.';
}

const PART = { period: 'the dates', milestones: 'the milestones', evidence: 'the required evidence' };
/** Why this revision exists: what its terms changed from the one before. Empty when that is not in hand. */
export function changedWords(r, before) {
  if (r.returned_from) return `with the terms of r${r.returned_from}`;
  if (r.revision === 1) return 'as the first revision';
  if (!r.changed || !r.terms) return '';
  if (!r.changed.length) return 'when what is recorded of an instrument changed';
  const t = r.terms, b = before?.terms, cur = (x) => x.currency;
  const from = (label, f) => (b ? `${label} from ${f(b) ?? 'Not recorded'} to ${f(t) ?? 'Not recorded'}` : label);
  const say = {
    target: () => from('the target', (x) => amount(x.target_minor, cur(x))),
    price: () => from('the price per share', (x) => (x.price_per_share_micros === null ? null : formatMicro(x.price_per_share_micros, cur(x)))),
    pool: () => from('the option pool top-up', (x) => (x.pool_top_up_shares === null ? null : count(x.pool_top_up_shares))),
  };
  return `changing ${r.changed.map((k) => (say[k] ? say[k]() : PART[k] || k)).join(', ')}`;
}

export const periodText = (t) => (t.period_start && t.period_end ? `${(t.period_start.slice(0, 4) === t.period_end.slice(0, 4) ? shortDay : dayText)(t.period_start)} – ${dayText(t.period_end)}`
  : t.period_start ? `From ${dayText(t.period_start)}` : t.period_end ? `Until ${dayText(t.period_end)}` : null);

const TYPE = { option_pool: 'Option pool', safe: 'Converts in this round', options: 'Options', preferred: 'Preferred', common: 'Common' };
/**
 * One row per holder, before and after. A holder on one side only says why: it converts in the round, or it is the new
 * money. Holders are never dropped, and a row with no figure never shows 0%.
 */
export function ownershipRows(before, after, round) {
  const key = (h) => `${h.type} ${h.holder}`;
  const a = before?.holders ?? [], b = after?.holders ?? [];
  return [...new Set([...a, ...b].map(key))].map((k) => {
    const x = a.find((h) => key(h) === k), y = b.find((h) => key(h) === k), h = x ?? y;
    const fresh = h.holder === NEW_MONEY && !x;
    const pool = h.type === 'option_pool';
    return {
      key: k, label: pool ? 'Option pool' : fresh ? `${roundName(round)} investors` : h.holder,
      note: pool ? (after?.pool_top_up_shares ? `after a ${count(after.pool_top_up_shares)} top-up` : null) : fresh ? 'new money' : TYPE[h.type] || null,
      before: x ? percent(x.pct) : fresh ? '–' : h.type === 'safe' ? 'converts' : '–', after: y ? percent(y.pct) : after ? '–' : null,
    };
  });
}

/** One line per use of the plan, its amount and its share of the plan's own total. */
export const useRows = (uses) => (uses?.lines ?? []).filter((l) => l.minor > 0).map((l) => ({ ...l, share: uses.total_minor > 0 ? `${Math.round((l.minor / uses.total_minor) * 100)}%` : null }));

// ───────────────────────────────────────────────────────────── the funding-goal form

export const ABOUT_WORDS = [['other', 'Something else'], ['instrument', 'A term of a SAFE or note'], ['target', 'The target'], ['period', 'The dates'], ['price', 'The price per share'],
  ['pool', 'The option pool'], ['milestones', 'A milestone'], ['evidence', 'Required evidence'], ['costs', 'Planned costs'], ['cash', 'Opening cash']];

let made = 0;
/** A row's own key, new against the keys already used. */
export const newKey = (prefix, used) => { let k; do { made += 1; k = `${prefix}-${made}`; } while (used.includes(k)); return k; };

/** The form a revision opens with: the latest terms, or the round's settings when there is no revision yet. */
export function goalForm(terms, round) {
  const t = terms || {}, cur = t.currency || round?.currency || 'USD';
  const micros = t.price_per_share_micros;
  return {
    name: round?.name || '', currency: cur, target: t.target_minor != null ? toMajorString(t.target_minor, cur) : round?.target_amount != null ? String(round.target_amount) : '',
    period_start: t.period_start || '', period_end: t.period_end || '', close_on: t.close_on || round?.close_date || '',
    price: micros != null ? String(micros / 1_000_000) : '', pool: t.pool_top_up_shares != null ? String(t.pool_top_up_shares) : '',
    milestones: (t.milestones || []).map((m) => ({ key: m.key, label: m.label, evidence: m.evidence || '', due_on: m.due_on || '' })),
    required_evidence: (t.required_evidence || []).map((e) => ({ ...e })),
  };
}

/** "1.20" as 1,200,000 millionths, exactly: text to digits, never through a float. */
export function parseMicros(text) {
  const t = String(text ?? '').trim();
  if (!t) return { ok: true, value: null };
  const m = /^(\d{1,7})(?:\.(\d{1,6}))?$/.exec(/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(t) ? t.replace(/,/g, '') : t);
  const value = m ? Number(m[1] + (m[2] || '').padEnd(6, '0')) : 0;
  return m && value > 0 ? { ok: true, value } : { ok: false, message: 'Write the price per share as a number above 0 with up to six decimals, such as 1.20.' };
}
const wholeShares = (text) => {
  const t = String(text ?? '').trim();
  if (!t) return { ok: true, value: null };
  const n = /^(\d+|\d{1,3}(,\d{3})+)$/.test(t) ? Number(t.replace(/,/g, '')) : NaN;
  return Number.isSafeInteger(n) ? { ok: true, value: n } : { ok: false, message: 'Write the option pool top-up as a whole number of shares.' };
};

/** The request a form makes, or the first thing wrong with it and the field it is in. Every term is sent, so nothing is carried unseen. */
export function goalBody(f) {
  const no = (field, message) => ({ ok: false, field, message });
  const target = parseMinor(f.target, f.currency);
  if (!target.ok) return no('target', target.reason === 'empty' ? 'Set the target.' : target.message);
  if (target.minor < 1) return no('target', 'The target is an amount above 0.');
  if (f.period_start && f.period_end && f.period_end < f.period_start) return no('period_end', 'The raise ends before it starts.');
  const price = parseMicros(f.price), pool = wholeShares(f.pool);
  if (!price.ok) return no('price', price.message);
  if (!pool.ok) return no('pool', pool.message);
  if (f.milestones.some((m) => !m.label.trim())) return no('milestones', 'Name each milestone, or remove it.');
  if (f.required_evidence.some((e) => !e.label.trim())) return no('required_evidence', 'Name each piece of evidence, or remove it.');
  return {
    ok: true,
    body: {
      target_minor: target.minor, currency: f.currency, period_start: f.period_start || null, period_end: f.period_end || null, close_on: f.close_on || null,
      price_per_share_micros: price.value, pool_top_up_shares: pool.value,
      milestones: f.milestones.map((m) => ({ key: m.key, label: m.label.trim(), evidence: m.evidence.trim() || null, due_on: m.due_on || null })),
      required_evidence: f.required_evidence.map((e) => ({ key: e.key, label: e.label.trim() })),
    },
  };
}
/** The round's settings a first revision starts, in the currency's own units, as the round's own form sends them. */
export const roundBody = (projectId, f, terms) => ({ project_id: projectId, name: f.name.trim() || null, target_amount: Number(toMajorString(terms.target_minor, terms.currency)), currency: terms.currency, close_date: terms.close_on });
export const currencyStep = (currency) => (exponentOf(currency) === 0 ? 'numeric' : 'decimal');

/** One key for one request: the same body keeps it, so a second press never saves twice; a changed body takes a new one. */
export function keyKeeper(make = () => globalThis.crypto.randomUUID()) {
  let held = null;
  return (body) => { const text = JSON.stringify(body); if (held?.text !== text) held = { text, key: make() }; return held.key; };
}
