import { request } from '../api.js';

/**
 * D10656 (#10656): why the member has a tool today, and their AI token holds, on
 * cloudflare-worker/src/routes/access_explanation.ts at /api/access-explanation.
 *   founderLens() -> { allowed, sources: [{ kind, value, effective_to, payer, ... }], not_recorded, policy, as_of }
 *   aiHolds()     -> { month, holds, totals, reconciles, as_of }, amounts in integer micro-USD
 * No page draws them yet: "Why I have access" (EAX-01) and Billing and orders (EAX-02) are later parts.
 */
export const accessExplanationApi = {
  founderLens: () => request('/access-explanation/founder-lens'),
  aiHolds: () => request('/access-explanation/ai-holds'),
};
