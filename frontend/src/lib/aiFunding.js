/**
 * D4652 part 2 (#4652) — what pays for an AI run, said once and imported by Pricing, the audience pages, checkout and
 * Help. It follows the Worker:
 * - `planAllowance.ts` (D783): an active paid plan includes 25% of its price as a monthly AI allowance, a yearly plan
 *   25% of the yearly price ÷ 12, and no paid plan means no allowance;
 * - `aiBudget.ts`: the allowance is keyed by the UTC calendar month, with no daily cap for members.
 * Purchased AI tokens are a separate balance (D785) and never expire. No amount is typed here: amounts come from the
 * catalogue the page read, and an amount it cannot read is "Not recorded", never $0.
 */
import { NOT_RECORDED } from './absence.js';

export const FREE_FUNDING = 'Free includes no AI allowance: AI runs there use AI tokens you buy.';
export const PAID_FUNDING = 'Eligible paid plans include a monthly AI allowance, used before your tokens.';
/** The one sentence for "is AI included?", on every surface that answers it. */
export const FUNDING_LINE = `${FREE_FUNDING} ${PAID_FUNDING}`;
export const RESET_LINE = 'A plan that starts mid-month gets that month’s allowance. Allowances reset at 00:00 UTC on the 1st, whatever your renewal date, and do not carry over.';
export const FIRST_RUN_Q = 'What pays for your first AI run?';

/** "$5 monthly AI allowance": the allowance is never called a token balance (D785). */
export const aiAllowanceText = (amount) => `${amount} monthly AI allowance`;

/**
 * The answer to "What pays for your first AI run?" for one audience tab, from the cards that tab drew: one row per
 * card, Free (AI tokens you buy), and each paid plan's allowance billed monthly and billed yearly. A custom plan is
 * agreed with Axal VC. An interval the catalogue does not offer, or an allowance it does not state, is Not recorded.
 */
export function firstRunRows(cards) {
  return (Array.isArray(cards) ? cards : []).map((c) => {
    if (c.free) return { id: c.id, name: c.name, kind: 'free', line: 'AI tokens you buy. No allowance is included.' };
    if (c.custom) return { id: c.id, name: c.name, kind: 'custom', line: 'Agreed with Axal VC.' };
    const a = c.allowance || {};
    return {
      id: c.id, name: c.name, kind: 'paid',
      monthly: a.monthly ? aiAllowanceText(a.monthly) : NOT_RECORDED,
      yearly: a.yearly ? aiAllowanceText(a.yearly) : NOT_RECORDED,
    };
  });
}
