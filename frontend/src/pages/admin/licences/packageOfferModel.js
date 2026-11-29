/** #5026: immutable offer display/input and recoverable decision rules; prices/reviews always come from the Worker. */
import { parseMinor, plainAmount, formatMinor } from '../../../lib/money.js';
export const money = (n, currency) => n == null ? 'Not recorded' : formatMinor(n, currency, { locale: 'en-GB', trimWhole: true }) ?? 'Not recorded';
export const priceText = (n, currency) => n == null ? '' : plainAmount(n, currency, { locale: 'en-US' })?.replaceAll(',', '') ?? '';
export const validReason = text => typeof text === 'string' && text.trim().length >= 10 && text.trim().length <= 500;
export function reviewedPrice(offer, text, reason) {
  const p = parseMinor(text, offer.currency);
  if (!p.ok || (p.minor !== offer.recommended_annual_fee_cents && !validReason(reason))) return null;
  return { accepted_annual_fee_cents: p.minor, override_reason: p.minor === offer.recommended_annual_fee_cents ? null : reason.trim() };
}
export function canAccept(review) {
  return !!review?.review_hash && review.offer?.state === 'offered' && Array.isArray(review.conflicts) && review.conflicts.length === 0 && Number.isSafeInteger(review.offer.revision);
}
export function operation(action, offer, review, price, reason, key = crypto.randomUUID()) {
  if (!validReason(reason) || !Number.isSafeInteger(offer?.revision)) return null;
  if (action === 'accept' && !canAccept(review)) return null;
  return Object.freeze({ action, offer: offer.uid, body: Object.freeze({ expected_revision: offer.revision, reason: reason.trim(), ...(action === 'accept' ? { ...price, review_hash: review.review_hash, idempotency_key: key } : {}) }) });
}
export function offerFailure(error) {
  if (error?.status >= 400 && error.status < 500) return error?.message || 'Refused: read the offer and review its current consequences again.';
  return 'Outcome unknown. Keep this operation and use its retained retry or recorded-outcome check. Do not create a replacement decision.';
}
export function loadPending(storage, key) {
  try {
    const x = JSON.parse(storage?.getItem(key) || 'null');
    if (!x || !['create', 'accept', 'offer', 'decline', 'expire', 'supersede'].includes(x.action) || !x.body || typeof x.body !== 'object') return null;
    return x;
  } catch { return null; }
}
export function savePending(storage, key, value) {
  try { if (value) storage?.setItem(key, JSON.stringify(value)); else storage?.removeItem(key); } catch { /* In-memory exact retry remains available if browser storage is unavailable. */ }
}

/** Unkeyed state changes use CAS, not invented idempotency keys: reconcile the recorded revision and event first. */
export function stateDecisionStatus(op, offer, events, actorId) {
  const target = { offer: 'offered', decline: 'declined', expire: 'expired', supersede: 'superseded' };
  if (!Object.hasOwn(target, op?.action) || offer?.uid !== op.offer || !Number.isSafeInteger(offer.revision)) return 'unknown';
  const revision = op.body.expected_revision;
  const recorded = (events || []).some(e => {
    let detail; try { detail = JSON.parse(e.detail_json || '{}'); } catch { return false; }
    return e.action === target[op.action] && Number(e.actor_user_id) === Number(actorId) && e.reason === op.body.reason && detail.revision === revision + 1;
  });
  if (recorded) return 'recorded';
  if (offer.revision > revision) return 'changed';
  return offer.revision === revision ? 'unchanged' : 'unknown';
}

/**
 * #5026 (owner answer 3B, 2026-11-29): a next-term offer that keeps today's
 * programs is refused with `grant_dates_conflict` while a kept grant does not
 * cover the whole package term (services/packageOfferGrants.ts). Nothing here
 * extends a grant; HQ does that in Program Grants. Returns the programs named.
 */
export function grantDatesPrograms(conflicts) {
  if (!Array.isArray(conflicts)) return [];
  return [...new Set(conflicts.filter(c => c?.code === 'grant_dates_conflict').map(c => c.program_key).filter(k => typeof k === 'string' && k))];
}
/** The conflicts a 409 `package_delivery_conflict` / `acceptance_conflict` refusal carries. */
export function refusalConflicts(error) {
  const list = error?.data?.conflicts;
  return Array.isArray(list) ? list : [];
}
export const GRANT_DATES_NOTE = 'An offer for the next term that keeps today’s programs is refused until each kept grant covers the whole package term. Extend each grant’s end date in Program Grants first, then read the consequences again. This screen never changes grant dates.';
