/**
 * D10640 part 7 (#10640, COR-01, COR-09, COR-19) — what the pipeline says about each opportunity: the word, glyph and
 * tone of its five dated states, the four totals, and how a file becomes import rows. Pure, so tests read it directly.
 */
import { formatMinorOrCount } from '../../lib/money.js';
import { normalizeCsvDate, parseCsv } from '../../lib/revenueLedger.js';

export const STAGE_WORDS = { lead: 'Lead', qualified: 'Qualified lead', paid_pilot: 'Paid pilot', customer: 'Customer', lost: 'Lost' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A calendar day as written, never moved by the reader's time zone. */
export function day(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? ''));
  return m && MONTHS[Number(m[2]) - 1] ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : null;
}
export const money = (cents, currency) => formatMinorOrCount(cents, String(currency || '').toUpperCase(), { locale: 'en-US', trimWhole: true });
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Amounts in several currencies stand side by side; they are never added. */
const amounts = (totals, key) => (totals || []).filter((t) => t[key] !== 0).map((t) => money(t[key], t.currency)).join(' + ');

const chip = (tone, glyph, word) => ({ tone, glyph, word });
const HIDDEN = chip('denied', '⊘', 'Not shown to you');
const NOT_RECORDED = chip('unrecorded', '○', 'Not recorded');

function scopeCell(s) {
  if (s.state === 'none') return { chips: [chip('plain', '–', 'No proposal')] };
  const first = { sent: chip('sent', '↦', `Sent v${s.version}`), signed: chip('good', '✓', `Signed v${s.version}`), withdrawn: chip('plain', '⊘', 'Withdrawn') }[s.state];
  return { chips: [first, ...(s.waiting_version ? [chip('sent', '↦', `v${s.waiting_version} sent, not signed`)] : [])], on: day(s.on) };
}
function deliveryCell(d) {
  if (d.state === 'not_started') return { chips: [chip('plain', '–', 'Not started')] };
  if (d.state === 'accepted') return { chips: [chip('good', '✓', `${d.accepted} of ${d.total} accepted`)], on: day(d.on) };
  return { chips: [chip(d.sent ? 'part' : 'plain', d.sent ? '◐' : '–', `${d.sent} of ${d.total} sent`), ...(d.disputed ? [chip('bad', '?', `${d.disputed} disputed`)] : [])], on: day(d.on) };
}
function collectionCell(c) {
  if (c.state === 'denied') return { chips: [HIDDEN], note: c.reason };
  if (c.state === 'not_invoiced') return { chips: [chip('plain', '–', 'Not invoiced')] };
  const first = {
    late: chip('bad', '!', `Late ${amounts(c.totals, 'late_cents')}`), on_hold: chip('bad', '?', `On hold ${amounts(c.totals, 'on_hold_cents')}`),
    open: chip('sent', '↦', 'Invoiced, not yet due'), paid: chip('good', '✓', 'Paid'),
  }[c.state];
  const got = amounts(c.totals, 'collected_cents');
  return { chips: [first, ...(c.state === 'late' && c.on_hold ? [chip('bad', '?', `On hold ${amounts(c.totals, 'on_hold_cents')}`)] : [])], note: got ? `${got} collected` : 'Nothing collected yet', on: day(c.on) };
}
function renewalCell(r) {
  if (r.state === 'denied') return { chips: [HIDDEN], note: r.reason };
  const due = day(r.due_on) ? `due ${day(r.due_on)}` : null;
  return {
    not_due: { chips: [chip('plain', '–', 'Not due')] }, not_recorded: { chips: [NOT_RECORDED], note: 'No decision yet' },
    later: { chips: [chip('part', '◷', 'Decide later')], on: due }, due: { chips: [chip('bad', '!', 'Decision due')], on: due },
    renewed: { chips: [chip('good', '✓', 'Renewed')], on: due && `next ${due}` }, not_renewing: { chips: [chip('bad', '✕', 'Not renewed')], note: r.reason, on: day(r.on) },
  }[r.state];
}

/** One opportunity as the table's row and the phone's card both draw it. */
export function rowOf(o) {
  const lost = o.stage === 'lost';
  const next = o.next_action ? { text: o.next_action, on: day(o.next_action_on) || 'No date recorded' }
    : lost ? { text: 'No next action: lost', on: day(o.lost_on), quiet: true }
      : o.next_action_reason && o.next_action_reason !== 'Not recorded' ? { chip: HIDDEN, note: o.next_action_reason } : { chip: NOT_RECORDED, on: day(o.next_action_on) };
  const criterion = o.buyer_criterion ? { text: o.buyer_criterion }
    : { chip: NOT_RECORDED, note: o.stage === 'lead' ? 'Not qualified until a criterion is recorded' : null };
  return {
    uid: o.uid, name: o.name, who: `${STAGE_WORDS[o.stage]} · ${o.owner ? o.owner.name || 'Unnamed member' : 'No owner'}`,
    next, criterion, scope: scopeCell(o.scope), deliverables: deliveryCell(o.deliverables), collection: collectionCell(o.collection), renewal: renewalCell(o.renewal),
  };
}

/** Sums within each currency. No amount at all is a real zero, which has no currency to show. */
function sum(rows) {
  const by = new Map();
  for (const { currency, cents } of rows) by.set(currency, (by.get(currency) ?? 0) + cents);
  const parts = [...by].filter(([, cents]) => cents !== 0).sort(([a], [b]) => (a < b ? -1 : 1)).map(([currency, cents]) => money(cents, currency));
  return parts.length ? parts.join(' + ') : '0';
}
const withHidden = (note, hidden) => (hidden ? `${note} · ${hidden} not shown to you` : note);
const tile = (key, label, value, note, hidden, all) => (hidden && hidden === all ? { key, label, value: null, note: 'Not shown to you' } : { key, label, value, note: withHidden(note, hidden) });

/** COR-01's four totals. A signed proposal is scope, never cash; collected is paid less refunded. */
export function totalsOf(items) {
  const signed = items.filter((o) => o.scope.state === 'signed');
  const priced = signed.filter((o) => o.scope.price_cents != null);
  const billed = items.filter((o) => o.collection.state !== 'denied'), noCash = items.length - billed.length;
  const cash = (key) => sum(billed.flatMap((o) => (o.collection.totals || []).map((t) => ({ currency: t.currency, cents: t[key] }))));
  const late = billed.filter((o) => o.collection.late > 0), lateInvoices = late.reduce((n, o) => n + o.collection.late, 0);
  const decided = items.filter((o) => o.renewal.state !== 'denied');
  const due = decided.filter((o) => o.renewal.state === 'due').length, unrecorded = decided.filter((o) => o.renewal.state === 'not_recorded').length;
  return [
    tile('scope', 'Signed scope', sum(priced.map((o) => ({ currency: o.scope.currency, cents: o.scope.price_cents }))), `${plural(signed.length, 'signed proposal')} · not cash`, signed.length - priced.length, signed.length),
    tile('collected', 'Collected, net of refunds', cash('collected_cents'), 'Recorded payments only', noCash, items.length),
    tile('late', 'Late', cash('late_cents'), lateInvoices ? `${plural(lateInvoices, 'invoice')} past due · ${late.length === 1 ? late[0].name : plural(late.length, 'customer')}` : 'No invoice is past due', noCash, items.length),
    tile('renewals', 'Renewal decisions due', String(due + unrecorded), `${due} past the date · ${unrecorded} never recorded`, items.length - decided.length, items.length),
  ];
}

// ── Import ──────────────────────────────────────────────────────────────────

/** The Worker takes this many rows in one call. */
export const IMPORT_CHUNK = 200;
export const IMPORT_FIELDS = [
  { key: 'name', label: 'Customer', required: true, hints: ['customer', 'company', 'account', 'organisation', 'organization', 'client', 'deal', 'name'] },
  { key: 'contact_name', label: 'Contact name', hints: ['contact', 'person'] },
  { key: 'contact_email', label: 'Contact email', hints: ['email', 'e-mail'] },
  { key: 'next_action', label: 'Next action', hints: ['next action', 'next step', 'action'] },
  { key: 'next_action_on', label: 'Next action date', hints: ['next action date', 'action date', 'due', 'date'] },
  { key: 'buyer_criterion', label: 'Buyer criterion', hints: ['criterion', 'criteria', 'success'] },
  { key: 'external_id', label: 'Source id', hints: ['id', 'record id', 'deal id'] },
];
/** A first guess at which column feeds which field: an exact name first, then a name that contains it. Each column is used once. */
export function guessColumns(headers) {
  const names = headers.map((h) => String(h).trim().toLowerCase()); const map = {}, used = new Set();
  const take = (f, test) => {
    if (map[f.key] != null) return;
    const at = f.hints.map((hint) => names.findIndex((n, i) => !used.has(i) && test(n, hint))).find((i) => i >= 0);
    if (at != null) { map[f.key] = at; used.add(at); }
  };
  const order = ['next_action_on', 'next_action', 'contact_email', 'contact_name', 'buyer_criterion', 'name', 'external_id'].map((k) => IMPORT_FIELDS.find((f) => f.key === k));
  for (const f of order) take(f, (n, hint) => n === hint);
  // "id" inside another word ("paid", "video") says nothing, so a source id is only ever matched whole.
  for (const f of order) if (f.key !== 'external_id') take(f, (n, hint) => n.includes(hint));
  return map;
}
export function readFile(text) {
  const [headers, ...rows] = parseCsv(text);
  if (!headers || !rows.length) return { error: 'This file has no rows under its header line.' };
  return { headers, rows, columns: guessColumns(headers) };
}
export function importRowsOf(rows, columns) {
  return rows.map((r) => Object.fromEntries(IMPORT_FIELDS.filter((f) => columns[f.key] != null).map((f) => {
    const cell = String(r[columns[f.key]] ?? '').trim();
    return [f.key, f.key === 'next_action_on' ? normalizeCsvDate(cell) : cell];
  })));
}

/** Sends the rows in the file's order, a call at a time. A call that fails stops it, and says how far it got. */
export async function runImport(rows, send, onStep = () => {}) {
  const total = { read: 0, created: 0, matched: 0, skipped: [], rows: rows.length, error: null };
  for (let at = 0; at < rows.length; at += IMPORT_CHUNK) {
    let r;
    try { r = await send(rows.slice(at, at + IMPORT_CHUNK)); } catch (e) { return { ...total, error: e?.message || 'The import stopped.' }; }
    total.read += r.read; total.created += r.created; total.matched += r.matched;
    // Row 1 of the file is its header line.
    for (const x of r.rows) if (x.outcome === 'conflict' || x.outcome === 'refused') total.skipped.push({ line: at + x.row + 1, reason: x.reason });
    onStep(total.read);
  }
  return total;
}
/** COR-21's sentence, read out once when an import ends. */
export function importSentence(r) {
  const start = r.error ? `Import stopped after ${r.read} of ${plural(r.rows, 'row')}.` : 'Import finished.';
  return `${start} ${r.created} new, ${r.matched} merged into existing opportunities${r.skipped.length ? `, ${r.skipped.length} not imported` : ''}. No messages sent.`;
}
