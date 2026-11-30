// D6130 part 3 (#6130): the documents shelf (VF-08, VF-17A/B), the dated
// history (VF-12, VF-17E) and the capital call sheet (VF-07) of the Axal VC
// Fund workspace, as pure functions over the reads the page already makes:
// GET /api/funds/lp-portal, GET /api/fund-notices/mine and
// GET /api/fund-booklets/mine. A source that could not be read is named in
// `unreadable`, so a short list is never mistaken for everything there is.
import { issuedItems, isoDay, dayLabel, daysUntil } from './fundFirstScreenModel.js';
import { formatCents } from '../pages/investor/fundCallsModel.js';

/** The shelf's filters, in the canvas's order. `issued: false` is a ◇ group: nothing is issued on the platform. */
export const SHELF_FILTERS = Object.freeze([
  { key: 'all', label: 'All', issued: true },
  { key: 'Notice', label: 'Notices', issued: true },
  { key: 'Booklet', label: 'Booklet', issued: true },
  { key: 'Statement', label: 'Statements', issued: true },
  { key: 'Report', label: 'Reports', issued: true },
  { key: 'Agreement', label: 'Agreements', issued: false },
  { key: 'Tax', label: 'Tax and audit', issued: false },
]);

export const NOT_ISSUED = 'Not issued on the platform yet';
export const NOT_TRACKED = 'Not tracked yet: receipts by date, documents viewed, requests made.';

const BOOKLET_WORD = { open: 'in progress', submitted: 'submitted', withdrawn: 'withdrawn' };

/** The booklet's shelf row, or null when there is none on the platform. */
function bookletRow(booklet) {
  if (booklet?.status !== 'ready' || !booklet.view) return null;
  const v = booklet.view;
  const on = isoDay(v.submitted_at);
  return {
    key: 'booklet', kind: 'Booklet', title: `Subscription booklet · ${BOOKLET_WORD[v.status] || v.status || 'state not recorded'}`,
    on, date: on ? `submitted ${dayLabel(on)}` : 'not submitted yet', amount_cents: null, href: '#subscription-booklet', action: 'Open',
  };
}

/** The documents that are not issued on the platform: drawn as rows, never as an empty list. */
function notIssuedRows(portal) {
  const signed = (Array.isArray(portal?.performance) ? portal.performance : []).find((p) => p?.lpa_signed);
  const lpaNote = signed
    ? `signed ${dayLabel(signed.lpa_signed_at) || 'on a date not recorded'} is recorded; the document itself is not`
    : 'the document is not kept on the platform';
  return [
    { key: 'lpa', kind: 'Agreement', title: 'Limited partnership agreement', note: lpaNote },
    { key: 'k1', kind: 'Tax', title: 'Schedule K-1', note: 'no expected date is recorded' },
    { key: 'audit', kind: 'Tax', title: 'Audited statements', note: 'no expected date is recorded' },
  ].map((r) => ({ ...r, notIssued: true }));
}

/**
 * The shelf (VF-08): every issued document, newest first, then the three not
 * issued. `counts` holds each filter's number of issued documents; a ◇ group
 * has none. `loading` while the notices or the booklet are still read.
 */
export function shelfRows({ portal, notices, booklet } = {}) {
  const issued = issuedItems({ portal, notices });
  const items = [...issued.items];
  const b = bookletRow(booklet);
  if (b) {
    const at = items.findIndex((it) => !it.on || (b.on && it.on < b.on));
    items.splice(at === -1 ? items.length : at, 0, b);
  }
  const unreadable = [...issued.unreadable];
  if (booklet?.status === 'unreadable') unreadable.push('Subscription booklet');
  const counts = { all: items.length };
  for (const f of SHELF_FILTERS) if (f.key !== 'all') counts[f.key] = f.issued ? items.filter((it) => it.kind === f.key).length : null;
  return {
    items, notIssued: notIssuedRows(portal), counts, unreadable,
    loading: issued.loading || booklet?.status === 'loading',
  };
}

/** The rows one filter shows: issued documents of that kind, and a ◇ group's not-issued rows. */
export function filterShelf(shelf, key = 'all') {
  if (key === 'all') return { items: shelf.items, notIssued: shelf.notIssued };
  return { items: shelf.items.filter((it) => it.kind === key), notIssued: shelf.notIssued.filter((r) => r.kind === key) };
}

/** The phone sheet's button: "Show 8 documents". */
export function showLabel(shelf, key = 'all') {
  const n = filterShelf(shelf, key).items.length;
  return `Show ${n} document${n === 1 ? '' : 's'}`;
}

const callName = (c) => (c?.call_number != null ? `Capital call #${c.call_number}` : 'Capital call');

/**
 * The history (VF-12): a dated list built only from records that exist,
 * newest first, each linked to where its record is read. An event whose
 * date is not recorded is left out rather than given one.
 */
export function historyRows({ portal, notices, booklet, application } = {}) {
  const out = [];
  const add = (on, mark, text, href, action) => { const d = isoDay(on); if (d) out.push({ on: d, mark, text, href, action }); };
  const unreadable = [];

  if (portal?.capital_calls_recorded === false || (portal && !Array.isArray(portal.capital_calls))) unreadable.push('Capital calls');
  for (const c of Array.isArray(portal?.capital_calls) ? portal.capital_calls : []) {
    const owed = formatCents(c?.owed_cents);
    add(c?.created_at, '↗', `${callName(c)} issued${owed ? ` · ${owed}` : ''}`, '#my-commitment', 'Call');
    if (c?.status === 'paid') add(c?.paid_date, '✓', `${callName(c)} recorded paid`, '#my-commitment', 'Call');
  }
  const issued = issuedItems({ portal, notices });
  for (const u of issued.unreadable) unreadable.push(u);
  for (const it of issued.items) add(it.on, it.kind === 'Notice' ? '✉' : '▤', `${it.title} issued`, it.href, it.kind === 'Notice' ? 'Notice' : 'Open');
  for (const p of Array.isArray(portal?.performance) ? portal.performance : []) {
    if (p?.lpa_signed) add(p.lpa_signed_at, '✎', 'LPA signed', '#my-commitment', 'Commitment');
  }
  if (booklet?.status === 'unreadable') unreadable.push('Subscription booklet');
  if (booklet?.status === 'ready' && booklet.view) {
    const v = booklet.view;
    add(v.submitted_at, '✎', 'Booklet submitted', '#subscription-booklet', 'Booklet');
    add(v.signing?.signed_at, '✎', 'Booklet signed by you', '#subscription-booklet', 'Booklet');
    add(v.signing?.accepted_at, '✎', 'Booklet accepted by the GP', '#subscription-booklet', 'Booklet');
  }
  if (application) {
    add(application.created_at, '→', 'Application sent', '#apply', 'Answers');
    if (application.status && application.status !== 'pending') add(application.reviewed_at, '✓', `Application reviewed · ${application.status}`, '#apply', 'Answers');
  }

  const rows = out.map((r, i) => ({ r, i }))
    .sort((a, b) => (a.r.on !== b.r.on ? (a.r.on > b.r.on ? -1 : 1) : a.i - b.i))
    .map(({ r }) => ({ ...r, date: dayLabel(r.on) }));
  const groups = [];
  for (const r of rows) {
    const month = r.date.split(' ').slice(1).join(' ');
    if (!groups.length || groups[groups.length - 1].month !== month) groups.push({ month, rows: [] });
    groups[groups.length - 1].rows.push(r);
  }
  return { rows, groups, unreadable, loading: issued.loading || booklet?.status === 'loading' };
}

/**
 * The capital call sheet (VF-07) for one line from `commitmentsByFund`.
 * `state` is the canvas's: paid, part received, overdue, due, or no due date.
 * `wire` is true only for an unpaid line the portal gave instructions for
 * (available or refused); a paid line never shows where to wire.
 */
export function callSheetView(line, today) {
  if (!line) return null;
  const n = daysUntil(line.due_date, today);
  const paid = line.state === 'paid';
  let word;
  if (paid) word = line.paid_date ? `Paid · ${dayLabel(line.paid_date)}` : 'Paid';
  else if (line.state === 'overdue') word = n == null ? 'Overdue' : `Overdue · ${-n} day${n === -1 ? '' : 's'}`;
  else if (!line.due_date) word = 'No due date recorded';
  else if (line.state === 'part_received') word = 'Part received';
  else word = n === 0 ? 'Due · today' : `Due · in ${n} day${n === 1 ? '' : 's'}`;
  return {
    title: callName(line),
    owed: formatCents(line.owed_cents),
    received: formatCents(paid ? line.settled_cents : line.received_cents),
    stillOwed: !paid && line.received_cents > 0 && line.owed_cents != null ? formatCents(line.outstanding_cents) : null,
    issued: dayLabel(line.issued_on),
    due: dayLabel(line.due_date),
    paidOn: paid ? dayLabel(line.paid_date) : null,
    word,
    tone: paid ? 'ok' : line.state === 'overdue' ? 'bad' : 'warn',
    wire: !paid && !!line.pay_instructions,
    reference: line.pay_instructions?.available ? line.pay_instructions.reference || null : null,
  };
}

/** The issued notice for a call line, matched on fund, LP and call number, or null. */
export function noticeForLine(notices, line) {
  if (notices?.status !== 'ready' || !Array.isArray(notices.list) || line?.call_number == null) return null;
  return notices.list.find((n) => n?.type === 'capital_call_notice' && !n.superseded
    && String(n.call_number) === String(line.call_number)
    && (n.fund_id == null || Number(n.fund_id) === Number(line.fund_id))
    && (n.limited_partner_id == null || Number(n.limited_partner_id) === Number(line.limited_partner_id))) || null;
}
