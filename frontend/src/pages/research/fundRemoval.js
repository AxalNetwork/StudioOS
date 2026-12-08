/**
 * D9803 (#9803) — Remove from My funds: the readings the confirm, the list and
 * the dossier share, written to run in Node (canvas D7033-p3, FND-S20 to FND-S25).
 *
 * THE CONFIRM SAYS WHAT GOES BEFORE IT GOES. Every field on the entry is listed,
 * "Not recorded" where it is empty, never left out; the quarterly reports are
 * named by period and counted, because migration 230 deletes them with the
 * entry (`ON DELETE CASCADE`). The report count is its own read: while it loads
 * it says so, and when it fails it says Unreadable and that any there go too.
 * Neither blocks the remove: the count is information, not a gate.
 *
 * WHAT STAYS IS SAID TOO. A catalogue-linked entry's vehicle stays in the Funds
 * directory; an own or legacy entry has nothing that stays. A Super Admin with
 * a linked Google Sheet keeps the sheet's row, and `fundSheets.ts` refuses to
 * import a uid that is no longer in their funds, so a later import does not
 * bring it back.
 *
 * COUNTS ARE RE-READ, NEVER SUBTRACTED. After a remove the list reads
 * `GET /api/research/funds` again; nothing here lowers a count by one.
 *
 * A 404 IS "ALREADY GONE". `DELETE /funds/:uid` is owner-scoped and answers 404
 * when no row matched: removed in another tab, or never this account's.
 *
 * EADWYN PROPOSES FROM A RULE, NOT A MODEL. Entries whose status is Passed and
 * whose `updated_at` is over 90 days old. `updated_at` moves on any edit, and
 * when an entry became Passed is not recorded, so the words say "last edited",
 * never "passed for 90 days". It never removes anything: Accept opens one
 * confirm per entry.
 */

import { formatMinor } from '../../lib/money.js';

export const REMOVE_LABEL = 'Remove from My funds';
export const CANNOT_UNDO = 'This cannot be undone.';
/** A proposal names entries last edited before this many days ago. */
export const STALE_DAYS = 90;
const DAY = 24 * 60 * 60 * 1000;

const STAGE = { right: 'Right stage', wrong: 'Wrong stage' };
const ROUTE = { warm: 'Warm path', cold: 'No route in' };

// lib/money.js converts minor units (D5373); en-GB writes the dollar as US$, as the canvas does.
const usd = (cents) => formatMinor(Number(cents), 'USD', { locale: 'en-GB', trimWhole: true });
const blank = (v) => v === null || v === undefined || String(v).trim() === '';

/** The cheque range as the confirm writes it, or null when neither end is recorded. */
export function chequeText(row) {
  const lo = blank(row?.cheque_min_cents) ? null : usd(row.cheque_min_cents);
  const hi = blank(row?.cheque_max_cents) ? null : usd(row.cheque_max_cents);
  if (lo && hi) return lo === hi ? lo : `${lo}–${hi}`;
  if (lo) return `from ${lo}`;
  if (hi) return `up to ${hi}`;
  return null;
}

/**
 * Every field that goes with the entry, in the canvas's order. `value` is null
 * where nothing is recorded, and the confirm then reads Not recorded. Stage fit
 * is never null: an unassessed stage is a reading of its own.
 */
export function goesFields(row) {
  const r = row || {};
  const passed = r.status === 'passed';
  return [
    { key: 'thesis', label: 'Your thesis', value: blank(r.thesis) ? null : `“${String(r.thesis).trim()}”` },
    { key: 'note', label: 'Your note', value: blank(r.note) ? null : String(r.note).trim() },
    { key: 'stage_fit', label: 'Stage fit', value: STAGE[r.stage_fit] || 'Not assessed' },
    { key: 'path', label: 'Route in', value: ROUTE[r.path] || null },
    { key: 'cheque', label: 'Cheque range', value: chequeText(r) },
    { key: 'source_url', label: 'Source link', value: blank(r.source_url) ? null : String(r.source_url).trim() },
    {
      key: 'status',
      label: 'Status',
      value: passed ? 'Passed' : 'Researching',
      // A pass carries its reason, or says it has none.
      reason: passed ? (blank(r.pass_reason) ? null : `“${String(r.pass_reason).trim()}”`) : undefined,
    },
    { key: 'intended_allocation', label: 'Intended allocation', value: blank(r.intended_allocation_cents) ? null : usd(r.intended_allocation_cents) },
  ];
}

/**
 * The quarterly reports line from its own read, `GET /funds/:uid/reports`.
 * `read` is `{ phase: 'loading' | 'error' | 'ready', items }`.
 */
export function reportsLine(read) {
  const phase = read?.phase || 'loading';
  if (phase === 'loading') return { kind: 'loading', text: 'Counting reports…' };
  if (phase === 'error') return { kind: 'unreadable', text: 'Quarterly reports saved on it could not be read. Any there are go too.' };
  const periods = (read.items || []).map((r) => r?.period).filter(Boolean);
  const count = (read.items || []).length;
  if (!count) return { kind: 'none', count: 0, periods: [], text: 'No quarterly reports saved on it.' };
  return {
    kind: 'some',
    count,
    periods,
    text: `${count} quarterly ${count === 1 ? 'report' : 'reports'} saved on this entry`,
  };
}

/** What stays: the directory line for a linked entry, otherwise that nothing does. */
export function staysLine(row) {
  if (row?.catalogue_uid) {
    return {
      kind: 'linked',
      text: `${row.name || 'This fund'} stays in the Funds directory. Save it again to start a fresh entry with no notes.`,
    };
  }
  return { kind: 'none', text: 'This entry is not linked to a catalogue vehicle, so nothing of it stays.' };
}

/**
 * The Super Admin's sheet line, from `GET /funds/sheet/status`, or null: no
 * linked sheet, not a Super Admin, or the status unread. A tab with no stored
 * title is named as not recorded rather than guessed.
 */
export function sheetLine(status) {
  if (!status || !status.spreadsheet_id) return null;
  const tab = status.sheet_title ? `tab ${status.sheet_title}` : 'tab (name not recorded)';
  return { title: `Your Google Sheet ${tab} keeps its row.`, text: 'A later import will not bring it back.' };
}

/** The date and the days since, from an ISO or SQLite stamp; null when unreadable. */
export function lastEdited(stamp, now = Date.now()) {
  if (!stamp) return null;
  const s = String(stamp);
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(' ', 'T')}Z`);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  const date = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const days = Math.max(0, Math.floor((now - t) / DAY));
  return { date, days, at: t };
}

/** The line under the confirm's title: uid, status and the last edit. */
export function confirmSubLine(row, now = Date.now()) {
  const parts = [row?.uid, row?.status === 'passed' ? 'Passed' : 'Researching'];
  const e = lastEdited(row?.updated_at, now);
  parts.push(e ? `last edited ${e.date}, ${e.days} ${e.days === 1 ? 'day' : 'days'} ago` : 'last edit not recorded');
  return parts.filter(Boolean).join(' · ');
}

export const confirmTitle = (name) => `Remove ${name || 'this fund'} from My funds?`;
export const removedText = (name) => `${name || 'The fund'} removed from My funds.`;
export const failedText = (name) => `${name || 'The fund'} was not removed. It is still on your list.`;
export const GONE_TITLE = 'This fund is not on your list any more.';
export const GONE_TEXT = 'It may have been removed in another tab.';

/** A failed remove's reading: 404 is "already gone", anything else failed and changed nothing. */
export function removeOutcome(err) {
  return Number(err?.status) === 404 ? 'gone' : 'failed';
}

/**
 * Where focus goes once a row has left the list: the next row's fund link, or,
 * when the removed row was the last one, the list heading (null).
 * `uids` is the list as it stood when the remove started.
 */
export function focusAfterRemoval(uids, removed) {
  const list = Array.isArray(uids) ? uids : [];
  const at = list.indexOf(removed);
  if (at < 0) return null;
  return list[at + 1] || null;
}

/**
 * The unsaved-edits guard's words on the dossier, from the dirty field labels
 * (`DRAFT_FIELDS[k].label`). Null when nothing is unsaved.
 */
export function unsavedGuard(labels) {
  const l = (labels || []).filter(Boolean);
  if (!l.length) return null;
  const title = l.length === 1 ? `You have an unsaved ${l[0]}.` : `You have unsaved changes to your ${l.join(', ')}.`;
  return { title, text: 'Removing deletes it too.' };
}

/**
 * Eadwyn's rule: entries with status Passed whose last edit is over
 * `STALE_DAYS` days old, most recently edited first (the order the list and
 * the canvas use). An entry with no readable `updated_at` is never named.
 */
export function staleProposal(items, now = Date.now()) {
  const cutoff = now - STALE_DAYS * DAY;
  return (items || [])
    .filter((r) => r?.status === 'passed')
    .map((r) => ({ row: r, edited: lastEdited(r.updated_at, now) }))
    .filter((x) => x.edited && x.edited.at < cutoff)
    .sort((a, b) => b.edited.at - a.edited.at)
    .map((x) => x.row);
}

/** The proposal's sentence for `n` entries, or null with none. */
export function proposalLead(n) {
  if (!n) return null;
  return n === 1
    ? '1 entry is Passed and was last edited over 90 days ago:'
    : `${n} entries are Passed and were last edited over 90 days ago:`;
}

/**
 * The review queue the proposal opens: the ticked uids, in the card's order.
 * Accept with nothing unticked reviews them all.
 */
export function reviewQueue(rows, ticked) {
  const keep = ticked instanceof Set ? ticked : new Set(ticked || (rows || []).map((r) => r.uid));
  return (rows || []).filter((r) => keep.has(r.uid)).map((r) => r.uid);
}
