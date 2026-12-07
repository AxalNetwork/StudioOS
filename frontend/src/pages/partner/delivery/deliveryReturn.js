/**
 * D8684 part 4 (#8684, OPO02, OPO09) — the way back to Delivery. When a partner follows Delivery's next step (to
 * Offers › Catalog, Pipeline › Leads or Pipeline › Proposals), or leaves an engagement for its proposal, Delivery
 * keeps a return record: the company the trip was made for, the engagement that was open, and which page it went
 * to. The destination's "Back to Delivery" link reads it, and Delivery reads it on return to reopen the engagement,
 * put focus back on the next step or the engagement, and say once, politely, where the partner came back from.
 *
 * The record lives in this tab's sessionStorage, like the Studio feed's (`feedReturn.js`). It is a convenience:
 * blocked storage reads back nothing, and the link falls back to `/delivery/board`, which still lands on Delivery.
 * Nothing about the firm is stored but its company id; Delivery re-reads its own records every time it loads, so
 * the return never shows a stale next step.
 */
const KEY = 'axal.partner.deliveryReturn';
export const DELIVERY_HOME = '/delivery/board';
export const BACK_TO_DELIVERY = 'Back to Delivery';

/** Where each trip went, as the return status names it. */
export const VIA_LABEL = { offers: 'Offers', leads: 'Pipeline › Leads', proposals: 'Pipeline › Proposals' };

/** A destination address with `from=delivery`, which is what draws "Back to Delivery" there. */
export function withFromDelivery(to) {
  const [path, query = ''] = String(to).split('?');
  const q = new URLSearchParams(query);
  q.set('from', 'delivery');
  return `${path}?${q.toString()}`;
}

/**
 * Keep the record before leaving. `companyId` is the company chosen top-left (null with none); `engagement` the uid
 * of the open engagement, if any; `via` one of `VIA_LABEL`'s keys.
 */
export function saveDeliveryReturn({ companyId = null, engagement = null, via }) {
  const record = { company_id: companyId ?? null, engagement: engagement ? String(engagement) : null, via: VIA_LABEL[via] ? via : null };
  try { globalThis.sessionStorage?.setItem(KEY, JSON.stringify(record)); } catch { /* storage unavailable: the fallback applies */ }
  return record;
}

export function readDeliveryReturn() {
  try {
    const raw = globalThis.sessionStorage?.getItem(KEY);
    const r = raw ? JSON.parse(raw) : null;
    return r && typeof r === 'object' ? r : null;
  } catch { return null; }
}

export function clearDeliveryReturn() {
  try { globalThis.sessionStorage?.removeItem(KEY); } catch { /* nothing kept */ }
}

/** Where "Back to Delivery" goes: the board, marked as a return, with the engagement that was open. */
export function deliveryReturnHref(record = readDeliveryReturn()) {
  const q = new URLSearchParams({ back: '1' });
  if (record?.engagement) q.set('engagement', record.engagement);
  return `${DELIVERY_HOME}?${q.toString()}`;
}

/**
 * The polite line Delivery says once on return. `companyNow` is the company chosen now; when it is not the one the
 * trip was made for, the line says Delivery now shows the other firm's work rather than pretending nothing changed.
 */
export function returnStatus(record, { next = null, engagementName = null, companyNow = null, companyName = null } = {}) {
  if (!record) return null;
  const from = record.via ? `Back from ${VIA_LABEL[record.via]}.` : 'Back on Delivery.';
  const switched = record.company_id != null && companyNow != null && Number(record.company_id) !== Number(companyNow);
  if (switched) return `${from} You switched company while away, so Delivery shows ${companyName || 'the company now chosen'}.`;
  if (record.engagement) return `${from} ${engagementName ? `${engagementName}'s engagement` : 'The engagement'} is open again.`;
  return next ? `${from} Next step: ${next.label.toLowerCase()}.` : from;
}
