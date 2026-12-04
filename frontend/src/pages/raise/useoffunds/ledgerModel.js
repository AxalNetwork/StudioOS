/**
 * D5836 part 2 (#5836, Raise v2 boards RA-41 to RA-45): pure helpers for "From your ledger" on Use of funds Home,
 * its Reconcile sheet and its Sync sheet. Every amount stays the Worker's exact text: it is grouped by string, never
 * parsed into a number, so a figure past 2^53 keeps every digit, and nothing is summed, rounded or converted.
 */

/** U+2212, the minus the canvas draws; a hyphen reads as a dash. */
export const MINUS = '−';

/** "-1234567.50" → "−1,234,567.50". Null for anything that is not a canonical decimal string. */
export function exactAmount(text) {
  if (typeof text !== 'string') return null;
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) return null;
  const whole = m[2].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${m[1] ? MINUS : ''}${whole}${m[3] != null ? `.${m[3]}` : ''}`;
}
export const isNegative = (text) => typeof text === 'string' && text.startsWith('-') && /[1-9]/.test(text);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const parts = (iso) => { const m = ISO.exec(String(iso || '')); return m ? { y: +m[1], mo: +m[2], d: +m[3] } : null; };

/** "2026-10-31" → "31 Oct 2026". */
export function dayText(iso) {
  const p = parts(iso);
  return p ? `${p.d} ${MONTHS[p.mo - 1]} ${p.y}` : null;
}
/** A stored timestamp ("2026-11-24 16:40:02" or ISO) → "24 Nov 2026, 16:40", as stored (UTC). */
export function stampText(ts, { year = true } = {}) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String(ts || ''));
  if (!m) return null;
  return `${+m[3]} ${MONTHS[+m[2] - 1]}${year ? ` ${m[1]}` : ''}, ${m[4]}:${m[5]}`;
}
/** "24 Nov", for Corrected and the revision switcher. */
export const shortDay = (ts) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ts || '')); return m ? `${+m[3]} ${MONTHS[+m[2] - 1]}` : null; };

/** A period, long: "1 Oct – 31 Oct 2026" or "as of 31 Oct 2026". */
export function periodLong(p) {
  if (!p) return null;
  if (p.as_of) return `as of ${dayText(p.as_of)}`;
  const a = parts(p.start), b = parts(p.end);
  if (!a || !b) return null;
  return a.y === b.y ? `${a.d} ${MONTHS[a.mo - 1]} – ${b.d} ${MONTHS[b.mo - 1]} ${b.y}` : `${dayText(p.start)} – ${dayText(p.end)}`;
}
/** A period, short: "1–31 Oct 2026", "as of 31 Oct 2026". */
export function periodShort(p) {
  if (!p) return null;
  if (p.as_of) return `as of ${dayText(p.as_of)}`;
  const a = parts(p.start), b = parts(p.end);
  if (!a || !b) return null;
  if (a.y === b.y && a.mo === b.mo) return `${a.d}–${b.d} ${MONTHS[b.mo - 1]} ${b.y}`;
  return periodLong(p);
}
const lastDay = (y, mo) => new Date(Date.UTC(y, mo, 0)).getUTCDate();
const iso = (y, mo, d) => `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
/** "October 2026" for a whole calendar month; otherwise the short period. */
export function periodName(p) {
  if (!p) return null;
  if (p.as_of) return `as of ${dayText(p.as_of)}`;
  const a = parts(p.start), b = parts(p.end);
  if (a && b && a.y === b.y && a.mo === b.mo && a.d === 1 && b.d === lastDay(b.y, b.mo)) return `${LONG_MONTHS[a.mo - 1]} ${a.y}`;
  return periodShort(p);
}

export const REPORT_TITLE = { profit_and_loss: 'Profit and loss', balance_sheet: 'Balance sheet' };
const REPORT_SHORT = { profit_and_loss: 'P&L', balance_sheet: 'Balance sheet' };
export const BASIS_WORD = { accrual: 'Accrual', cash: 'Cash', unknown: 'Basis not stated' };
export const basisWord = (b) => BASIS_WORD[b] ?? 'Basis not stated';
/** The figure each supported total is, in the canvas's words (from the contract's own keys, so a team member sees it too). */
export const FIGURE_WORD = { cash_balance: 'Cash', revenue: 'Revenue', profit: 'Net income' };
export const PROVIDER_NAME = { quickbooks: 'QuickBooks Online', xero: 'Xero' };
export const providerName = (p) => PROVIDER_NAME[p] ?? 'The accounting provider';

/** What a statement's own period is: the returned one when the provider gave one, else the one asked for. */
export const periodOf = (s) => s?.returned ?? s?.requested ?? null;

/** "1 Oct – 31 Oct 2026 · Accrual · USD · Revision 2 of 2". */
export function statementMeta(s, { short = false } = {}) {
  const period = short ? periodShort(periodOf(s)) : periodLong(periodOf(s));
  const rev = s.revisions ? (short ? `Rev. ${s.revision} of ${s.revisions}` : `Revision ${s.revision} of ${s.revisions}`) : `Revision ${s.revision}`;
  return [period, basisWord(s.basis), s.currency, rev].filter(Boolean).join(' · ');
}
/** "Total Income · P&L 1–31 Oct 2026 · Accrual · USD · Rev. 2/2": where a supported figure was read. */
export function figureProvenance(s, f) {
  return [f?.label, `${REPORT_SHORT[s.report]} ${periodShort(periodOf(s))}`, basisWord(s.basis), s.currency,
    s.revisions ? `Rev. ${s.revision}/${s.revisions}` : `Rev. ${s.revision}`].filter(Boolean).join(' · ');
}

/** A correction: only a revision after the first is one. "Corrected 24 Nov". */
export const correctedLabel = (s) => (s && s.revision > 1 ? `Corrected ${shortDay(s.imported_at) ?? ''}`.trim() : null);

/** The supported figures this statement gives, in order; a figure the report cannot support is not listed. */
export function supportedRows(s) {
  const out = [];
  for (const key of ['revenue', 'profit', 'cash_balance']) {
    const f = s?.figures?.[key];
    if (!f || f.state === 'not_supported') continue;
    out.push({ key, word: FIGURE_WORD[key], figure: f, provenance: figureProvenance(s, f.state === 'recorded' ? f : null) });
  }
  return out;
}

const TOTAL = /^(Total\b|Gross Profit$|Net Income$)/;
/** The lines grouped by section, in the provider's order; a total is a provider total kind or a total's own name. */
export function sectionGroups(s) {
  const groups = [];
  for (const l of s?.lines ?? []) {
    const name = l.section || REPORT_TITLE[s.report];
    if (!groups.length || groups[groups.length - 1].section !== name) groups.push({ section: name, lines: [] });
    groups[groups.length - 1].lines.push({ ...l, total: l.kind !== 'other' && l.kind !== 'cash_account' ? true : TOTAL.test(l.label || '') });
  }
  return groups;
}

/** A line's state word, the one its accessible name and chip carry. */
export function lineWord(l) {
  if (l.state === 'zero') return 'Zero';
  if (l.state === 'absent') return 'Not recorded';
  if (l.state === 'unreadable') return 'Unreadable';
  return isNegative(l.amount) ? 'Negative' : 'Value';
}
/** The line button's name: "Exchange gain or loss, minus 112.40, Negative". */
export function lineName(l) {
  const word = lineWord(l);
  if (l.state === 'absent' || l.state === 'unreadable') return `${l.label}, ${word}`;
  const shown = exactAmount(l.amount) ?? '';
  return `${l.label}, ${shown.replace(MINUS, 'minus ')}${word === 'Value' ? '' : `, ${word}`}`;
}

/**
 * The periods "Showing" can choose: each profit and loss period, newest first; with no profit and loss, each balance
 * sheet date. Each choice names the statements drawn for it: that P&L, and the balance sheet dated on its last day,
 * else the newest balance sheet dated on or before it (its own date is drawn on its card, so nothing is implied).
 */
export function showingChoices(items) {
  const pl = (items || []).filter((s) => s.report === 'profit_and_loss');
  const bs = (items || []).filter((s) => s.report === 'balance_sheet');
  const endOf = (s) => periodOf(s)?.end ?? periodOf(s)?.as_of ?? '';
  const byEnd = (a, b) => (endOf(b) > endOf(a) ? 1 : endOf(b) < endOf(a) ? -1 : 0);
  if (!pl.length) return bs.slice().sort(byEnd).map((b) => ({ key: b.uid, label: periodName(periodOf(b)), pl: null, bs: b }));
  return pl.slice().sort(byEnd).map((p) => {
    const end = endOf(p);
    // Newest first, so a sheet dated on the P&L's last day comes first.
    const sheets = bs.filter((b) => endOf(b) <= end).sort(byEnd);
    return { key: p.uid, label: periodName(periodOf(p)), pl: p, bs: sheets[0] ?? null };
  });
}

/**
 * Owner's Q2 A (2026-12-03): Sync now opens on the last full month's profit and loss and the balance sheets as of the
 * month-ends either side of it, Accrual; every row stays editable. `today` is an ISO date.
 */
export function syncDefaults(today) {
  const t = parts(today);
  if (!t) return { statements: [], basis: 'accrual' };
  const prev = t.mo === 1 ? { y: t.y - 1, mo: 12 } : { y: t.y, mo: t.mo - 1 };
  const before = prev.mo === 1 ? { y: prev.y - 1, mo: 12 } : { y: prev.y, mo: prev.mo - 1 };
  const end = iso(prev.y, prev.mo, lastDay(prev.y, prev.mo));
  return {
    basis: 'accrual',
    statements: [
      { report: 'profit_and_loss', start: iso(prev.y, prev.mo, 1), end },
      { report: 'balance_sheet', as_of: iso(before.y, before.mo, lastDay(before.y, before.mo)) },
      { report: 'balance_sheet', as_of: end },
    ],
  };
}
export const MAX_STATEMENTS = 6;

/** The sync request body, or the sentence that says why it cannot be sent yet. */
export function syncRequest(projectId, rows, basis) {
  if (!rows.length) return { reason: 'Choose at least one statement.' };
  if (rows.length > MAX_STATEMENTS) return { reason: 'Choose up to six statements.' };
  const statements = [];
  for (const r of rows) {
    if (r.report === 'balance_sheet') {
      if (!parts(r.as_of)) return { reason: 'Give each balance sheet a date.' };
      statements.push({ report: 'balance_sheet', period: { as_of: r.as_of } });
    } else {
      if (!parts(r.start) || !parts(r.end)) return { reason: 'Give each profit and loss a start and an end date.' };
      if (r.start > r.end) return { reason: 'A profit and loss must start before it ends.' };
      statements.push({ report: 'profit_and_loss', period: { start: r.start, end: r.end } });
    }
  }
  if (basis !== 'cash' && basis !== 'accrual') return { reason: 'Choose cash or accrual.' };
  return { body: { project_id: Number(projectId), statements, basis } };
}
/** "Reads 3 statements from QuickBooks." */
export const readsLine = (n) => `Reads ${n} statement${n === 1 ? '' : 's'} from QuickBooks. Nothing in QuickBooks changes.`;
/** "Profit and loss 1–31 Oct 2026" for a sent statement, for the incomplete sync's Kept and Not read lists. */
export function sentName(st) {
  const p = st.period ?? st;
  return `${REPORT_TITLE[st.report] ?? 'Statement'} ${periodShort(p.as_of ? { as_of: p.as_of } : { start: p.start, end: p.end })}`;
}

/**
 * Which part the viewer sees, from the three reads (`undefined` = still loading; `{ error }` = failed):
 *   refused      the statements read answered 404: an advisor, an investor or a stranger (no figure, no count)
 *   unavailable  the statements read failed
 *   loading
 *   not_offered  nothing read, no connection, and QuickBooks is not offered (Axal VC's Intuit app is not approved)
 *   connect      nothing read and no connection of the viewer's own
 *   nothing_yet  nothing read; the viewer's own connection is bound here
 *   elsewhere    nothing read; the viewer's own connection is bound to another venture
 *   statements   statements to draw
 * and the viewer's sync standing: `own` (own active connection bound to this venture, so Sync now), `elsewhere`, `none`,
 * or `unknown` (the connection read failed).
 */
export function ledgerState({ statements, connection, offered, projectId }) {
  if (statements === undefined) return { part: 'loading' };
  if (statements?.error) return { part: statements.error.status === 404 ? 'refused' : 'unavailable' };
  const items = statements.items ?? [];
  const conn = connection?.error ? undefined : connection?.connection;
  const sync = connection === undefined || connection?.error ? 'unknown'
    : !conn || conn.status !== 'active' ? 'none'
    : Number(conn.project_id) === Number(projectId) && conn.realm_bound ? 'own' : 'elsewhere';
  if (items.length) return { part: 'statements', sync, conn };
  if (sync === 'own') return { part: 'nothing_yet', sync, conn };
  if (sync === 'elsewhere') return { part: 'elsewhere', sync, conn };
  if (offered === false) return { part: 'not_offered', sync, conn };
  return { part: 'connect', sync, conn };
}

/** Whether QuickBooks is offered to this viewer: false when its catalogue entry is missing or Axal holds no approved app. */
export function quickbooksOffered(available) {
  if (!available || available.error) return undefined;
  const list = Array.isArray(available) ? available : available.items ?? available.providers ?? available.connectors ?? [];
  const qb = list.find((p) => (p.key ?? p.provider_name) === 'quickbooks');
  if (!qb) return false;
  return qb.configured === false ? false : true;
}

/** The connector page, with the venture, so connecting binds the right one. */
// D5836 part 3: `from=raise` gives the page its Back to Use of funds, and its sign-in comes back here (`quickbooks_raise`).
export const connectHref = (projectId) => `/account/connectors/quickbooks?project_id=${encodeURIComponent(projectId)}&from=raise`;

/** Each revision's own amount for one line, oldest first (`chain` is the revisions read, newest first). */
export function revisionOptions(chain, sourceKey) {
  return (chain || []).slice().reverse().map((s) => {
    const line = (s.lines || []).find((l) => l.source_key === sourceKey) ?? null;
    return { uid: s.uid, revision: s.revision, day: shortDay(s.imported_at), latest: !s.superseded_by, line };
  }).reverse();
}
