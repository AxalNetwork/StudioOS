/**
 * D9804 (#9804) — remove a market reading, take a reading off a proposal, and
 * withdraw an Ours note on Client prep: the words and rules the three confirms
 * share, written to run in Node (canvas D7039-p3, RMP-15 to RMP-21).
 *
 * EACH CONFIRM SAYS WHAT GOES AND WHAT STAYS, AND ENDS "This cannot be undone."
 * (Q1 A: no Undo). What stays is the service line, the proposal (quote) and
 * every row the client recorded: none of them is ever offered for removal.
 *
 * A READING TAKES ITS PROPOSAL LINKS WITH IT. `DELETE /market-readings/:uid`
 * clears that reading's `research_attachments` rows in the same batch (S08's
 * clean-up, D9804), so the confirm names the proposals it comes off. Those
 * names come from `GET /market-readings/:uid`; while that read is in flight
 * the confirm says so, and if it fails it says so. Neither blocks the remove:
 * the list is information, not a gate (RMP-19).
 *
 * WHICH READING TAKES OVER IS NOT KNOWN BEFORE THE REMOVE. No route on main
 * lists a line's older runs, so the confirm says "the next-newest reading for
 * this line, or Not recorded" and the list says which, after it re-reads.
 *
 * A 404 IS "ALREADY GONE". All three deletes are owner-scoped and answer 404
 * when nothing matched: removed in another tab, or never this account's.
 *
 * EADWYN PROPOSES FROM A RULE, NOT A MODEL: a reading with no service line
 * behind it. It never removes anything; Accept opens this reading's confirm.
 */

import { ageBand, daysSince, rangeLine } from './marketReadingRead.js';
import { NOT_RECORDED } from '../../lib/absence.js';

export { NOT_RECORDED };

export const CANNOT_UNDO = 'This cannot be undone.';
export const REMOVE_READING = 'Remove this reading';
export const REMOVE_FROM_PROPOSAL = 'Remove from this proposal';
export const REMOVE_NOTE = 'Remove note';
export const FAILED_TITLE = 'Nothing was removed.';
/** Client prep after the client ends the grant (RMP-19, Q4 A). */
export const GRANT_ENDED = 'This client’s brief is no longer shared with you.';
export const GRANT_ENDED_DETAIL = 'Your notes on this client stay stored but are not shown, and cannot be removed from here. A renewed grant shows them again.';
/** What a Client prep draft reads (`research.ts`: `ORDER BY id ASC LIMIT 60`). */
export const DRAFT_READS = 'Drafts read your notes on this client (up to 60, oldest first). A removed note is not read.';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "12 Oct 2026" from an ISO or SQLite stamp, or null when unreadable. */
export function dayText(stamp) {
  const day = String(stamp || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const at = new Date(`${day}T00:00:00Z`);
  if (!Number.isFinite(at.getTime())) return null;
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}`;
}

const BAND = { current: 'Current', ageing: 'Ageing', stale: 'Stale' };

/** A proposal's name as the confirm writes it: never invented for a quote with no title. */
export const proposalText = (a) => (a?.proposal_name ? a.proposal_name : 'a proposal not named on the quote');

/** The list of proposals in a sentence: "[A], [B]". */
export function proposalList(attachments) {
  return (attachments || []).map(proposalText).join(', ');
}

// ---- Remove a reading (RMP-15, RMP-15C) --------------------------------------

export const readingTitle = (item) => `Remove the reading for ${item?.metric || 'this line'}?`;

/** "Ran 12 Oct 2026 · 48 d old · Ageing". */
export function readingSubLine(item) {
  const days = daysSince(item?.ran_at);
  const ran = dayText(item?.ran_at);
  const parts = [ran ? `Ran ${ran}` : 'Run date not recorded'];
  if (days != null) parts.push(`${days} d old`, BAND[ageBand(days)]);
  return parts.join(' · ');
}

/**
 * The reading line of What goes: "$4,250.00 – $6,800.00 from 7 comparables,
 * ran 12 Oct 2026, scope [Seed SaaS, EU]". A missing scope reads Not recorded.
 */
export function readingGoes(item) {
  const n = Number(item?.comparable_count);
  return {
    range: rangeLine(item) || NOT_RECORDED,
    rest: `from ${n} comparable${n === 1 ? '' : 's'}, ran ${dayText(item?.ran_at) || 'on a date not recorded'}`,
    scope: item?.scope ? String(item.scope) : null,
  };
}

/**
 * The proposals line of What goes, from its own read. `read` is
 * `{ phase: 'loading' | 'error' | 'ready', items }`, items being the reading's
 * `attachments[]`.
 */
export function proposalsLine(read) {
  const phase = read?.phase || 'loading';
  if (phase === 'loading') return { kind: 'loading', text: 'Reading attachments…' };
  if (phase === 'error') return { kind: 'unreadable', text: 'Its proposal links could not be read. Any there are come off too.' };
  const items = read.items || [];
  if (!items.length) return { kind: 'none', count: 0, text: 'Not attached to a proposal.' };
  const n = items.length;
  return {
    kind: 'some',
    count: n,
    text: `It comes off ${n} proposal${n === 1 ? '' : 's'}: ${proposalList(items)}.`,
  };
}

/** What stays when a reading goes. A line not in the catalog has no service line to keep. */
export function readingStays(item) {
  if (item?.offering_uid) {
    return `The service line ${item.metric} stays in your catalog. The card will show the next-newest reading for this line, or Not recorded if there is none. The proposals themselves do not change.`;
  }
  return `${item?.metric || 'This reading'} is not a service line, so nothing in your catalog changes. The proposals themselves do not change.`;
}

/** The failed line under "Nothing was removed." */
export function readingStillThere(read) {
  const n = read?.phase === 'ready' ? (read.items || []).length : null;
  if (n == null) return 'The reading and its range are still in place.';
  if (!n) return 'The reading and its range are still in place.';
  return `The reading, its range and its ${n} proposal link${n === 1 ? '' : 's'} are still in place.`;
}

export const readingRemovedText = (item) => `Reading for ${item?.metric || 'this line'} removed.`;
export const READING_GONE = 'This reading is not on your list any more.';

// ---- Take a reading off a proposal (RMP-16) ----------------------------------

export function attachmentTitle(a) {
  return a?.proposal_name ? `Take this reading off ${a.proposal_name}?` : 'Take this reading off this proposal?';
}

/** "[Retainer, monthly] · attached 14 Oct 2026", "· Stale" past ninety days. */
export function attachmentSubLine(item, a) {
  const days = daysSince(item?.ran_at);
  const stale = days != null && ageBand(days) === 'stale';
  const at = dayText(a?.created_at);
  return [item?.metric, at ? `attached ${at}` : 'attached on a date not recorded', stale ? 'Stale' : null].filter(Boolean).join(' · ');
}

export function attachmentGoes(a) {
  return a?.proposal_name ? `Between this reading and ${a.proposal_name}` : 'Between this reading and a proposal not named on the quote';
}

/** Fresh and stale wording (RMP-16): a stale reading cannot be attached again. */
export function attachmentStays(item, a) {
  const days = daysSince(item?.ran_at);
  const stale = days != null && ageBand(days) === 'stale';
  const quote = a?.proposal_name || 'The proposal';
  return stale
    ? `The reading stays on your list. ${quote} stays as it is. It is past ninety days, so it cannot be attached again until you record a fresh one.`
    : `The reading stays on your list. ${quote} stays as it is. You can attach it again while the reading is under ninety days old.`;
}

/** The line above "This cannot be undone." on a fresh link only. */
export function attachmentReattach(item) {
  const days = daysSince(item?.ran_at);
  return days != null && ageBand(days) !== 'stale' ? 'Attaching again makes a new link.' : null;
}

export const attachmentStillThere = (a) => `The link to ${a?.proposal_name || 'this proposal'} is still in place.`;
export const attachmentRemovedText = (a) => (a?.proposal_name ? `Taken off ${a.proposal_name}.` : 'Taken off the proposal.');
export const ATTACHMENT_GONE = 'This attachment was already removed.';

// ---- Withdraw an Ours note (RMP-17, RMP-17B) ---------------------------------

export const noteTitle = (n) => `Remove your note in ${n?.section || 'this section'}?`;

/** "Written by you · Open · 3 Nov 2026". */
export function noteSubLine(n) {
  return ['Written by you', n?.open ? 'Open' : 'Settled', dayText(n?.created_at) || 'date not recorded'].join(' · ');
}

export const NOTE_STAYS = 'Eadwyn’s next brief draft will not read it. Drafts you already accepted keep their text. What the client recorded is not touched.';
export const NOTE_STILL_THERE = 'Your note is still on the brief.';
export const noteRemovedText = (n) => `Your note in ${n?.section || 'this section'} removed.`;
export const NOTE_GONE = 'This note was already removed.';

/** Only a firm-written row has a menu; a Founder-sourced row is never removable. */
export const removableRow = (row) => row?.source === 'ours' && Boolean(row?.uid);

// ---- Shared ------------------------------------------------------------------

/** A failed remove's reading: 404 is "already gone", anything else failed and changed nothing. */
export function removeOutcome(err) {
  return Number(err?.status) === 404 ? 'gone' : 'failed';
}

/**
 * Client prep's notes read, as the brief shows it: `ready` with the notes,
 * `unavailable` when the read failed (never an empty list), or `ended` when
 * the grant behind it is gone (404).
 */
export function notesReadState(err) {
  if (!err) return 'ready';
  return Number(err?.status) === 404 ? 'ended' : 'unavailable';
}

/** The brief read ended by a 404 is the client's grant ending (Q4 A). */
export const briefEnded = (err) => Number(err?.status) === 404;

/**
 * Where focus goes after a note leaves the brief: the next Ours row's uid, or
 * null for the brief heading. `uids` are the Ours rows as they stood.
 */
export function focusAfterNote(uids, removed) {
  const list = Array.isArray(uids) ? uids : [];
  const at = list.indexOf(removed);
  if (at < 0) return null;
  return list[at + 1] || null;
}

/** Eadwyn's rule (RMP-15D): a reading with no service line behind it. */
export const proposeRemoval = (item) => Boolean(item && item.uid && !item.offering_uid);
export const PROPOSAL_LEAD = 'This reading is not on a service line in your catalog. Review it for removal?';
export const PROPOSAL_FOOT = 'Built from this reading’s service line, which is empty. Accept opens this reading’s confirm. Edit opens Record a reading on Markets, where a service line can be chosen instead. Discard dismisses this. Eadwyn never removes anything itself.';
