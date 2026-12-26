/**
 * D10639 part 2 (#10639): the runway forecast's words, pure. Every figure, date,
 * state and reason is the Worker's (`/api/runway-bridge`); nothing here adds,
 * rounds or works out a runway. The one exception says so: a phone's bridge is
 * in thousands, and the exact amounts are in its sources.
 */
import { exponentOf, formatMinor, plainAmount } from '../../../lib/money.js';
import { HOME_PATH } from './useOfFundsModel.js';

export const BOOKS = 'books';
const PROVIDERS = { quickbooks: 'QuickBooks', xero: 'Xero' };
/** The import names no company, only its id, so the id is what is shown. */
export const entityLabel = (e) => `${PROVIDERS[e.provider] || e.provider} · ${e.entity_key} · ${e.currency}`;
export const providerLabel = (p) => PROVIDERS[p] || p;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-11-30…" read as its own text, so a reader's time zone never moves a day. */
const parts = (v) => { const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(String(v ?? '')); return m ? { y: m[1], m: MONTHS[Number(m[2]) - 1], d: Number(m[3]) } : null; };
export const dayText = (v) => { const p = parts(v); return p ? `${p.d} ${p.m} ${p.y}` : ''; };
export const shortDay = (v) => { const p = parts(v); return p ? `${p.d} ${p.m}` : ''; };
export const monthText = (v) => { const p = parts(v); return p ? `${p.m} ${p.y}` : ''; };
export const monthShort = (v) => parts(v)?.m ?? '';

const signed = (text, minor) => (text === null ? null : `${minor < 0 ? '−' : ''}${text}`);
/** "$815,000", "−$84,000"; null when there is no amount, so a caller must say why. */
export const amount = (minor, currency) => (minor === null || minor === undefined ? null : signed(formatMinor(Math.abs(minor), currency, { trimWhole: true }), minor));
/** The same without the symbol, for a table whose caption names the currency. */
export const plain = (minor, currency) => (minor === null || minor === undefined ? null : signed(plainAmount(Math.abs(minor), currency, { trimWhole: true }), minor));
/** Whole thousands for a phone's bridge, rounded once for the eye; the sources hold the exact amount. */
export const thousands = (minor, currency) => {
  if (minor === null || minor === undefined) return null;
  const n = Math.round(Math.abs(minor) / 10 ** (exponentOf(currency) + 3));
  return `${minor < 0 && n ? '−' : ''}${n.toLocaleString('en-US')}`;
};
/** A difference from base: "= no change" for none, else its sign and amount. */
export const difference = (minor, currency) => (minor === 0 ? '= no change' : `${minor > 0 ? '+' : ''}${plain(minor, currency)}`);
export const monthsDifference = (n) => (n === null || n === undefined ? null : n === 0 ? '= no change' : `${n > 0 ? '+' : '−'}${Math.abs(n)}`);

export const STATE_WORD = { missing: ['not_recorded', 'Not recorded'], unreadable: ['unavailable', 'Unavailable'], unsupported: ['partial', 'Unresolved'] };
export const lineChip = (line) => STATE_WORD[line?.state] || ['unavailable', 'Unavailable'];

/** What the runway card says. No months and no infinity unless the Worker returned months. */
export function runwayWords(r) {
  if (r?.state === 'runway') return { value: `${r.read.months} months`, chip: null, note: r.cash_out_around ? `Cash out around ${r.cash_out_around}` : null };
  if (r?.state === 'not_applicable') return { value: null, chip: ['not_applicable', 'Not applicable'], note: r.reason };
  return { value: null, chip: ['partial', 'Unresolved'], note: r?.reason || null };
}

export const RULE_WORDS = {
  latest_cash_over_latest_burn: 'Default rule: unrestricted cash at the latest closed period ÷ that month’s net burn. Burn of zero or less shows the cash trend instead.',
  forward_three_month_average: 'Forward burn: the same cash ÷ the planned average of the next three months.',
};

export const NOT_CASH = [
  { key: 'intentions', label: 'Investor intentions', note: 'Not money received · never added' },
  { key: 'invoices', label: 'Unpaid invoices', note: 'Counted when collected, on their dates' },
  { key: 'credits', label: 'Benefit credits', note: 'Not cash · never added' },
];

export const periodsLine = (periods) => (periods.every((p) => p.state === 'resolved')
  ? 'Opening plus collections less outflows equals closing in all three periods.'
  : `${periods.filter((p) => p.state === 'resolved').length} of ${periods.length} periods balance. The others keep their figures and say what is missing.`);

/** Which entity and which revision the address asks for, else the first entity and its latest revision, else its books as imported. */
export function selection(data, params) {
  const entities = data?.entities || [];
  const entity = entities.find((e) => e.id === params.get('entity')) || entities[0] || null;
  const revisions = (data?.revisions || []).filter((r) => r.entity === entity?.id).sort((a, b) => b.revision - a.revision);
  const asked = params.get('revision');
  const revision = asked === BOOKS ? null : revisions.find((r) => r.uid === asked) || revisions[0] || null;
  return { entity, revisions, revision };
}

/** Whether Choose for board pack works, and if not, why: the owner first, then the pack, the revision and its balance. */
export function chooseState(data, revision) {
  if (!data?.viewer?.owner) return { ok: false, reason: data?.viewer?.reason || 'Only the venture owner chooses the board pack’s revision.' };
  if (!data.pack?.next) return { ok: false, reason: 'No board meeting is coming up, so there is no pack to choose for. Add the meeting to your calendar in Grow first.' };
  if (!revision) return { ok: false, reason: 'A board pack uses a saved revision. Save this as a revision first.' };
  if (revision.blocked) return { ok: false, reason: revision.blocked.message, code: revision.blocked.code };
  return { ok: true, reason: null };
}

export const shortPrint = (f) => String(f || '').slice(0, 8);

/** An address on one of the two pages that keeps the venture, the entity and the revision. */
export function runwayHref(page, search, { entity, revision, view } = {}) {
  const from = new URLSearchParams(search);
  const q = new URLSearchParams();
  for (const k of ['project_id', 'project']) if (from.get(k)) q.set(k, from.get(k));
  if (page === 'compare' && from.get('ids')) q.set('ids', from.get('ids'));
  if (entity) q.set('entity', entity);
  if (revision) q.set('revision', revision);
  if (view) q.set('view', view);
  const s = q.toString();
  return `${HOME_PATH}${page === 'compare' ? '/scenarios/compare' : '/runway/forecast'}${s ? `?${s}` : ''}`;
}
