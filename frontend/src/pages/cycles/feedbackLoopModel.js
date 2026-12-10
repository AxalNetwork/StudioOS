/**
 * D6865 (#6865) — the words and shapes of Grow › Feedback's counts, a theme's
 * weight and Close the loop (the #6099 canvas, GR-21, GR-23, GR-26, GR-28),
 * from the Worker's `parts.counts`, `GET /feedback/weight` and
 * `POST /feedback/told`. Pure, so the page and its tests read the same rules:
 * zero, Not recorded and Unreadable never look alike, and no score is drawn.
 */
import { formatMinor } from '../../lib/money.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** The tab's three counts, each saying what it counts; null (a failed read) is Unreadable, never zeros. */
export function countsStrip(counts) {
  if (!counts || typeof counts !== 'object') return { state: 'unreadable', line: 'Counts unreadable: the feedback could not be counted. This is not a claim that there is none.' };
  return {
    state: 'ok',
    tiles: [
      { key: 'open', value: Number(counts.open_items) || 0, label: 'open items' },
      { key: 'themes', value: Number(counts.themes) || 0, label: Number(counts.themes) === 1 ? 'theme' : 'themes' },
      { key: 'told', value: Number(counts.shipped_not_told) || 0, label: 'shipped and not yet told' },
    ],
    period: `Across ${plural(Number(counts.items) || 0, 'item', 'items')}: ${counts.period || 'all feedback recorded on this venture'}`,
  };
}

/** Themes ranked by item count (then by name), as GR-21 lists them. */
export function rankThemes(themes) {
  return (Array.isArray(themes) ? themes : []).filter((t) => t && typeof t.theme === 'string')
    .slice().sort((a, b) => (Number(b.feedback) || 0) - (Number(a.feedback) || 0) || a.theme.localeCompare(b.theme));
}

/** Recurring revenue in the window, one line per currency; none recorded is said in words, never "$0". */
export function revenueLines(revenue) {
  const list = Array.isArray(revenue?.by_currency) ? revenue.by_currency : [];
  const days = Number(revenue?.window_days) || 60;
  if (!list.length) return { amounts: [], line: `Not recorded: no recurring revenue on the ledger names the askers’ companies in the last ${days} days` };
  const amounts = list.map((m) => formatMinor(Number(m.cents), String(m.currency).toUpperCase(), { trimWhole: true }) ?? `${m.cents} ${m.currency}`);
  const of = `${Number(revenue.companies_with_revenue) || 0} of ${Number(revenue.companies_named) || 0} askers’ companies`;
  return { amounts, line: `Recurring revenue in the last ${days} days from ${of} · ledger` };
}

/** Who asked, as GR-23 states it. */
export function peopleLine(w) {
  const people = Number(w?.distinct_people) || 0; const unnamed = Number(w?.not_named) || 0;
  return `${plural(people, 'person', 'people')} asked${unnamed ? ` · ${plural(unnamed, 'item names', 'items name')} nobody` : ''}`;
}

/** D6865-p3: the one word for a person with no name, on the item rows and in Close the loop alike. */
export const NO_NAME = 'No name recorded';

/**
 * D6865-p3: what a failed Mark told shows, in the Platform States words (ST-00).
 * A 4xx is the server's answer (no write access, an item it will not mark): Refused, with its
 * own sentence and no retry. Anything else (5xx, offline, a timeout) is Unavailable with Try again.
 * Either way nothing was changed.
 */
export function markToldError(e) {
  const status = Number(e?.status) || 0;
  const said = typeof e?.message === 'string' && e.message.trim() ? e.message.trim() : '';
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
    return { state: 'refused', claim: `${said || 'Mark told was refused.'} Nothing was changed.`, access: status === 401 || status === 403 };
  }
  return { state: 'unavailable', claim: 'Mark told could not be saved. Nothing was changed.' };
}

const VIA = { email: 'email', call: 'call', message: 'message', in_person: 'in person' };

/**
 * One Close the loop row: its told state in words, and whether it can be chosen. D6865-p4 (GR-26): `contact` is
 * the address (the read is a writer's), else "No email recorded"; `mailto` is a Due row's Write email draft only.
 */
export function loopRow(r) {
  const contact = typeof r?.email === 'string' && r.email ? r.email : r?.has_email ? 'Email recorded' : 'No email recorded';
  if (r?.state === 'told') return { selectable: false, word: 'Told', detail: [r.told_at ? String(r.told_at).slice(0, 10) : null, VIA[r.told_via] ?? r.told_via].filter(Boolean).join(' · '), contact, mailto: null };
  if (r?.state === 'due') return { selectable: true, word: 'Due', detail: null, contact, mailto: typeof r.mailto === 'string' && r.mailto.startsWith('mailto:') ? r.mailto : null };
  return { selectable: false, word: r?.reason || 'Cannot be told', detail: null, contact, mailto: null };
}

/** D6865-p4 (GR-26): "N of M told", M being everyone on the theme who asked to be told. */
export function toldCount(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const asked = list.filter((r) => r?.asked === true || r?.state === 'told' || r?.state === 'due');
  return `${asked.filter((r) => r.state === 'told').length} of ${asked.length} told`;
}

const money = (list) => (Array.isArray(list) && list.length
  ? list.map((m) => formatMinor(Number(m.cents), String(m.currency).toUpperCase(), { trimWhole: true }) ?? `${m.cents} ${m.currency}`).join(' + ')
  : null);
const capital = (v) => { const t = String(v ?? '').replace(/_/g, ' ').trim(); return t ? t[0].toUpperCase() + t.slice(1) : ''; };

/**
 * D6865-p4 (GR-23): Who asked, one row per person: their name or No name recorded, company or No company, the
 * customer record as "Audience · Status" or Not linked, how many items, and their company's recurring revenue in
 * the window per currency, or Not recorded (never 0).
 */
export function askerRows(w) {
  return (Array.isArray(w?.people) ? w.people : []).map((p) => ({
    name: p?.name || p?.email || NO_NAME,
    company: p?.company || 'No company',
    record: p?.record ? [capital(p.record.audience), capital(p.record.status)].filter(Boolean).join(' · ') || 'Linked' : 'Not linked',
    linked: !!p?.record,
    items: Number(p?.items) || 0,
    revenue: money(p?.revenue) ?? 'Not recorded',
    recorded: !!money(p?.revenue),
  }));
}

/** D6865-p4 (GR-23): one line per company with recurring revenue in the window, its currencies apart. */
export function companyRevenue(revenue) {
  return (Array.isArray(revenue?.by_company) ? revenue.by_company : []).map((c) => ({ company: String(c.company), amount: money(c.amounts) ?? 'Not recorded' }));
}

/** D6865-p4 (GR-23): the roadmap items it led to, with their Build column and item count; a missing column says so. */
export function roadmapRows(w) {
  return (Array.isArray(w?.roadmap_items) ? w.roadmap_items : []).map((r) => ({
    id: r.id, label: String(r.label ?? ''), state: r.state || 'No column recorded', items: Number(r.items) || 0,
    href: typeof r.href === 'string' && r.href.startsWith('/build/product-roadmap/') ? r.href : null,
  }));
}

/** The sentence after Mark told: how many, and every row that was not marked, by name. */
export function toldResult(out) {
  const told = Array.isArray(out?.told) ? out.told : [];
  const refused = Array.isArray(out?.refused) ? out.refused : [];
  const noEmail = told.filter((t) => t.no_email).map((t) => t.name || NO_NAME);
  const lines = [`Marked ${plural(told.length, 'person', 'people')} told${out?.told_via ? ` (${VIA[out.told_via] ?? out.told_via})` : ''}.`];
  if (noEmail.length) lines.push(`No email recorded for ${noEmail.join(', ')}: tell them another way.`);
  // A refused row that was found but has no name is a person: No name recorded. Only an item not found is "An item".
  for (const r of refused) lines.push(`${r.name || (r.reason === 'Not found' ? 'An item' : NO_NAME)}: ${r.reason}.`);
  return lines;
}

export const TOLD_VIA = Object.entries(VIA).map(([value, label]) => ({ value, label: label[0].toUpperCase() + label.slice(1) }));
