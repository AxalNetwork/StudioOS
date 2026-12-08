/**
 * D8684 part 4 (#8684, OPO01, OPO03, OPO05, OPO10) — the next step on empty Delivery, from the firm's own reads.
 *
 * Delivery starts when a founder accepts a proposal from the firm; Axal opens the engagement in the same step.
 * So the step that comes next depends on how far along that path the firm is, and Delivery reads two records to
 * tell: its catalogue (`listServiceOfferings({ mine: 1 })`) and its proposals (`listPartnerProposals()`). Both reads
 * carry the company chosen top-left, as the board does.
 *
 *   no service in the catalogue        → Add your first service   (Offers › Catalog)
 *   a service, no proposal waiting     → Review matching leads    (Pipeline › Leads)
 *   a proposal sent, no decision yet   → Open the proposal        (Pipeline › Proposals, that proposal)
 *
 * THE STEP NEEDS BOTH READS. If either fails, the step is not guessed: Delivery names the failure and falls back to
 * the shipped "Open Pipeline". An unreadable catalogue is never drawn as an empty one.
 */
import { withFromDelivery } from './deliveryReturn.js';

export const PATH_STEPS = [
  { title: 'Describe what you sell', who: 'You · Offers › Catalog', what: 'A service with its scope and price. Founders and HQ see it, and leads are scored against it.' },
  { title: 'Send a proposal on a founder need', who: 'You · Pipeline › Leads', what: 'Price, timeline and deliverables, on a need a founder posted.' },
  { title: 'The founder accepts', who: 'The founder · in their own workspace', what: 'Their click. Nobody can accept on their behalf.' },
  { title: 'The engagement opens here', who: 'Axal · in the same step as the acceptance', what: 'Created with the acceptance. Nothing to copy across.' },
];

export const CONDITION = 'a founder accepting a proposal from your firm. Axal opens the engagement on this board in the same step. A saved draft, a request on your catalogue and a sent proposal do not.';

export const OPEN_PIPELINE = { key: 'pipeline', label: 'Open Pipeline', to: withFromDelivery('/pipeline/proposals'), via: 'proposals' };

/** A proposal still waiting on its founder: sent, not won, lost or withdrawn. */
export const isWaiting = (p) => p && p.state === 'Sent' && !p.decided;

/**
 * The step for this firm. `offers` and `proposals` are each `{ status: 'loading' | 'ready' | 'failed', rows }`.
 * Returns `{ kind, step, label, to, via, why, done }`: `step` is the index into `PATH_STEPS` that is next, and `done`
 * the facts for the steps before it.
 */
export function nextStep(offers, proposals) {
  if (offers?.status === 'loading' || proposals?.status === 'loading') return { kind: 'loading' };
  const offerRows = Array.isArray(offers?.rows) ? offers.rows : [];
  const proposalRows = Array.isArray(proposals?.rows) ? proposals.rows : [];
  if (offers?.status !== 'ready') {
    return { kind: 'catalogue_unavailable', ...OPEN_PIPELINE, why: 'Your catalogue could not be read, so the next step is not chosen for you. This is not a claim that it is empty.' };
  }
  if (proposals?.status !== 'ready') {
    return offerRows.length
      ? { kind: 'proposals_unavailable', ...OPEN_PIPELINE, why: `${offerName(offerRows[0])} is in your catalogue. Your proposals could not be read, so whether one is waiting is unknown.` }
      : { kind: 'proposals_unavailable', ...OPEN_PIPELINE, why: 'Your catalogue has no service yet, and your proposals could not be read, so whether one is waiting is unknown.' };
  }
  const waiting = proposalRows.find(isWaiting);
  if (waiting) {
    return {
      kind: 'waiting', step: 2, label: 'Open the proposal', via: 'proposals',
      to: withFromDelivery(`/pipeline/proposals?proposal=${encodeURIComponent(waiting.uid)}`),
      why: `Your proposal to ${waiting.client || 'the founder'} is waiting for their decision. When they accept it, the engagement appears on this board by itself.`,
      after: 'Opens Pipeline › Proposals on that proposal. Back to Delivery returns here.',
      now: `Waiting on ${waiting.client || 'the founder'}. No decision recorded yet; follow up with them directly.`,
      proposal: waiting,
    };
  }
  if (!offerRows.length) {
    return {
      kind: 'no_offer', step: 0, label: 'Add your first service', via: 'offers', to: withFromDelivery('/offers/catalog'),
      why: 'Delivery starts when a founder accepts a proposal from your firm. Your catalogue has no service yet, so the first step is to describe what you sell.',
      after: 'Opens Offers › Catalog. Back to Delivery returns here.',
      now: 'Your catalogue has no service yet.',
    };
  }
  return {
    kind: 'offer_no_proposal', step: 1, label: 'Review matching leads', via: 'leads', to: withFromDelivery('/pipeline/leads'),
    why: 'Your offer is in the catalogue. Delivery starts when a founder accepts a proposal, so the next step is to send one on a need it fits.',
    after: 'Opens Pipeline › Leads. Back to Delivery returns here.',
    now: 'Send a proposal on a founder need your service fits.',
    offer: offerRows[0],
  };
}

export const offerName = (o) => o?.title || o?.name || 'A service';

/** What was read, for the line under the step: never a count that was not read. */
export function readSummary(offers, proposals) {
  const c = offers?.status === 'ready' ? `catalogue: ${offers.rows.length ? `${offers.rows.length} ${offers.rows.length === 1 ? 'service' : 'services'}` : 'none'}` : 'catalogue: unavailable';
  let p = 'proposals: unavailable';
  if (proposals?.status === 'ready') {
    const sent = proposals.rows.length;
    const waiting = proposals.rows.filter(isWaiting).length;
    p = sent ? `proposals: ${sent} sent${waiting ? `, ${waiting} with no decision` : ''}` : 'proposals: none sent';
  }
  return `${c} · ${p}`;
}

/**
 * Every page of proposals, until a waiting one is found or the pages end (at most `max`). The first page alone
 * could miss an older proposal still waiting; stopping early keeps the common case to one read.
 */
export async function readProposals(list, max = 5) {
  const rows = [];
  let cursor = null;
  for (let i = 0; i < max; i += 1) {
    const r = await list(cursor);
    const items = Array.isArray(r?.items) ? r.items : [];
    rows.push(...items);
    cursor = r?.next_cursor || null;
    if (!cursor || items.some(isWaiting)) break;
  }
  return rows;
}
