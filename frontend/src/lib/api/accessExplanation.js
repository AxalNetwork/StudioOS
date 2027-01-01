import { request } from '../api.js';

/**
 * D10656 (#10656): why the member has a tool today, and their AI token holds, on
 * cloudflare-worker/src/routes/access_explanation.ts at /api/access-explanation.
 *   founderLens() -> { allowed, sources: [{ kind, value, effective_to, payer, ... }], not_recorded, policy, as_of }
 *   aiHolds()     -> { month, holds, totals, reconciles, as_of }, amounts in integer micro-USD
 *   charge(orderRef) -> one of the member's orders: { amounts, invoice, refunds, disputes, licences, timeline, not_recorded }
 *   askSupport({ request_key, about, order_ref, reason, details }) -> { reference, about, asked_at, ticket_id, already_sent }
 * Drawn by pages/account/AccessReasons.jsx, ChargeSheet.jsx and SupportRequest.jsx.
 */
export const accessExplanationApi = {
  founderLens: () => request('/access-explanation/founder-lens'),
  aiHolds: () => request('/access-explanation/ai-holds'),
  charge: (orderRef) => request(`/access-explanation/charges/${encodeURIComponent(orderRef)}`),
  askSupport: (body) => request('/access-explanation/support-requests', { method: 'POST', body: JSON.stringify(body) }),
};
