/**
 * D4819-p74 (#5026): the next-term package change schedule on the HQ offers page (L74 to L80), read and written
 * through `packageLifecycleApi` (Worker routes/admin_package_lifecycle.ts). Status, kind, fees and refusals come
 * from the Worker; this file only words them. A Lapsed row is still stored as scheduled, so it keeps its term's one
 * live place until HQ cancels it (D4819-p74 finding).
 */
import { money } from './packageOfferModel';

export const STATUS_WORDS = Object.freeze({ scheduled: 'Scheduled', due: 'Due', applied: 'Applied', lapsed: 'Lapsed', cancelled: 'Cancelled' });
export const STATUS_GLYPHS = Object.freeze({ scheduled: '○', due: '◔', applied: '●', lapsed: '!', cancelled: '⊘' });
export const KIND_WORDS = Object.freeze({ renewal: 'Renewal', upgrade: 'Upgrade', downgrade: 'Downgrade', change: 'Change' });
export const RULE_WORDS = 'Next term only · no proration, no credit or debit';
export const NOT_ACCEPTED_WORDS = 'Scheduling does not accept the offer.';

/** The day after `day` (YYYY-MM-DD), in UTC. */
export function nextDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  return new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

/** The accepted term in force today (package-terms states active or renewal_pending), or null. */
export function currentTerm(terms) {
  return (Array.isArray(terms) ? terms : []).find(t => t?.state === 'active' || t?.state === 'renewal_pending') || null;
}

/** Newest first by when it was scheduled; the list route returns effective-day order. */
export function newestFirst(items) {
  return [...(Array.isArray(items) ? items : [])].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || String(b.uid).localeCompare(String(a.uid)));
}

/** Scheduled, Due and Lapsed rows are stored as scheduled, so each holds its term's and its offer's one live place. */
export const holdsPlace = row => ['scheduled', 'due', 'lapsed'].includes(row?.status);

/**
 * Whether an offered card may open "Schedule for next term…", with the words shown when it may not.
 * `changes` is null while unread or unreadable: then nothing can be scheduled on a guess.
 */
export function scheduleGate(offer, term, changes) {
  if (offer?.state !== 'offered') return { ok: false, why: offer?.state === 'draft' ? 'A draft can’t be scheduled. Offer it first.' : null };
  if (!term || !Array.isArray(changes)) return { ok: false, why: null };
  if (offer.starts_on !== nextDay(term.ends_on)) return { ok: false, why: null };
  const own = changes.find(c => holdsPlace(c) && c.to_offer_uid === offer.uid);
  if (own) return { ok: false, why: null, own };
  if (changes.some(c => holdsPlace(c) && c.from_offer_uid === term.uid)) return { ok: false, why: 'One change per term: cancel the scheduled one first.' };
  return { ok: true, why: null };
}

/** "−€50,200" or "+€1,100" or "0"; across currencies nothing is compared. */
export function differenceWords(oldCents, oldCurrency, newCents, newCurrency) {
  if (oldCurrency !== newCurrency) return 'Different currencies · not compared';
  if (!Number.isFinite(oldCents) || !Number.isFinite(newCents)) return 'Not recorded';
  const d = newCents - oldCents;
  if (d === 0) return '0';
  return `${d < 0 ? '−' : '+'}${money(Math.abs(d), newCurrency)}`;
}

/** Each refusal in plain words (L78B); the typed reason is always kept by the caller. */
const REFUSALS = Object.freeze({
  change_not_next_term: 'A change takes effect at the next term only. This offer must start the day after the current term ends.',
  change_leaves_gap: 'This offer starts later than the day after the current term ends, leaving days with no package. Prepare a new offer with that start date.',
  no_current_term: 'This licence has no accepted term to change. Accept the first offer directly in its review.',
  change_already_scheduled: 'A change is already scheduled for this term or this offer. Cancel it before scheduling another.',
  offer_not_offered: 'Only an offered package can be scheduled. Offer it first.',
  change_already_applied: 'This change was applied when its offer was accepted. It can no longer be cancelled; the accepted term is in the offer’s decision history.',
  change_already_cancelled: 'This change was already cancelled. Read the list again to see who cancelled it and why.',
  idempotency_key_reused: 'This request’s key already scheduled a different change. Close the sheet and prepare the schedule again.',
  reason_required: 'Say why in 10 to 500 characters.',
  forbidden: 'Only Super Admins can see and schedule package changes.',
});
export function refusalWords(error) {
  const code = error?.data?.error || error?.code;
  if (error?.status === 403) return REFUSALS.forbidden;
  return Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : (error?.message || 'The server refused the request.');
}
/** A 4xx is a refusal: nothing was written. Anything else (no status, 5xx) leaves the outcome unknown. */
export const isRefusal = error => error?.status >= 400 && error.status < 500;

/** One prepared schedule, with one idempotency key kept until the save is confirmed (D4819-p74). */
export function scheduleOperation(offer, reason, key = crypto.randomUUID()) {
  if (!offer?.uid || typeof reason !== 'string') return null;
  const text = reason.trim();
  if (text.length < 10 || text.length > 500) return null;
  return Object.freeze({ action: 'schedule', offer: offer.uid, offer_name: offer.package_name || null, body: Object.freeze({ reason: text, idempotency_key: key }) });
}
export function loadScheduleOp(storage, key) {
  try {
    const x = JSON.parse(storage?.getItem(key) || 'null');
    if (!x || x.action !== 'schedule' || typeof x.offer !== 'string' || typeof x.body?.idempotency_key !== 'string' || typeof x.body?.reason !== 'string') return null;
    return x;
  } catch { return null; }
}
export function saveScheduleOp(storage, key, value) {
  try { if (value) storage?.setItem(key, JSON.stringify(value)); else storage?.removeItem(key); } catch { /* the in-memory operation still retries with the same key */ }
}

/** The words for one ending program's open items (D5025-p3): a measured zero, Not recorded and Unreadable never look alike. */
export function openItemsWords(p) {
  if (p?.status === 'read') {
    const n = Number(p.count);
    if (n === 0) return { tone: 'read', label: 'Read: none open (a measured zero)', refs: [] };
    const refs = (p.items || []).slice(0, 3).map(i => i.ref);
    const more = n - refs.length;
    return { tone: 'read', label: `${n} ${p.open_means || 'open items'}`, refs, more: more > 0 ? more : 0 };
  }
  if (p?.status === 'unreadable') return { tone: 'unreadable', label: 'Unreadable', reason: p.reason || 'This program’s store could not be read. That is not the same as no open items.' };
  return { tone: 'not_recorded', label: 'Not recorded', reason: p?.reason || 'No source is mapped for this program.' };
}
export function dependentsSummary(dep) {
  const programs = Array.isArray(dep?.programs) ? dep.programs : [];
  const read = programs.filter(p => p.status === 'read').length;
  if (!programs.length) return null;
  return read === programs.length ? `All ${programs.length} read` : `Partial · ${read} of ${programs.length} read`;
}
/** "Country index" values: a missing index is Not recorded, never 0. */
export const indexWords = ppm => Number.isFinite(ppm) ? (ppm / 1_000_000).toFixed(3) : 'Not recorded';
export function movementWords(ppm) {
  if (!Number.isFinite(ppm)) return 'Not recorded';
  const v = (Math.abs(ppm) / 1_000_000).toFixed(3);
  return ppm === 0 ? '0.000' : `${ppm < 0 ? '−' : '+'}${v}`;
}
export const programWords = key => String(key || '').replaceAll('_', ' ');
