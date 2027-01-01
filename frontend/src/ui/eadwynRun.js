/**
 * D9834 part 2 (#9834, canvas "Eadwyn Rail Shell", ERL-04, ERL-05, ERL-09 to ERL-11): what a "with Eadwyn"
 * control on a page's own card does, as data. Eadwyn starts from the card it belongs to, never from the rail
 * (owner, 29 Nov). The price shows only after the press (owner, 16 Nov), in a confirmation in the card:
 * the model and the most the run can charge, the hold the Worker quotes. The proposal lands in the same
 * card with Keep, Edit and Discard, and the rail lists it under Proposals waiting. Nothing is kept until
 * the member presses Keep, and the page's own Save writes the record (D720 §9).
 *
 * THE STEPS (`runReducer`):
 *   idle          the ✦ control, pressable
 *   quoting       pressed; the price is being read. Nothing runs yet.
 *   confirm       "Runs <model> · up to <price> from your allowance (<left> left this month)." Run, Cancel
 *   quote_failed  "The price could not be read. Nothing ran and nothing was charged." Retry
 *   running       "<what>…" and "Held: up to <price>"
 *   landed        the proposal, in the card: Keep, Edit, Discard
 *   refused       out of tokens, at the control: Top up
 *   run_failed    the run did not finish; nothing was kept. Retry
 *   answered      the page's own words in place of a price or a proposal (ERL-20: not enough recorded). The
 *                 surface's `quote` or `run` rejects with `{ answered }` and draws it; the control can be pressed again
 *
 * REFUSALS (ERL-11). Out of tokens comes from the Worker (`tokenRefusal`, `lib/aiTokens.js`) and offers Top
 * up. No licence and not allowed for this role are known before the press: the surface passes them, the
 * control says so, and nothing is offered to press, because nothing on the page can grant either.
 *
 * Each surface passes its own `quote` and `run` (D5130: the per-control quote and runs are #5130's Worker
 * task and each surface's issue); these pieces own only the states and the words.
 */
import { tokenRefusal } from '../lib/aiTokens.js';
import { formatMicro } from '../lib/money.js';

export const RUN_COPY = Object.freeze({
  quoting: 'Checking the price…',
  quoteFailed: 'The price could not be read. Nothing ran and nothing was charged.',
  runFailed: 'The run did not finish. Nothing was kept.',
  outOfTokens: 'You are out of AI tokens this month.',
  notForRole: 'not for your role',
  proposed: 'proposed, not kept',
});

export const RUN_STEPS = Object.freeze(['idle', 'quoting', 'confirm', 'quote_failed', 'running', 'landed', 'refused', 'run_failed', 'answered']);

export const initialRun = Object.freeze({ step: 'idle', quote: null, proposal: null, refusal: null, answer: null });

/**
 * One reducer for every control. An event that does not belong to the current step changes nothing, so a
 * late answer from a cancelled quote cannot open a confirmation, and a second press cannot start a second run.
 */
export function runReducer(state, event) {
  const s = state || initialRun;
  switch (event?.type) {
    case 'press':
      return s.step === 'idle' || s.step === 'run_failed' || s.step === 'quote_failed' || s.step === 'answered' ? { ...initialRun, step: 'quoting' } : s;
    case 'quoted':
      if (s.step !== 'quoting') return s;
      return validQuote(event.quote) ? { ...s, step: 'confirm', quote: event.quote } : { ...s, step: 'quote_failed' };
    case 'quote_error':
      if (s.step !== 'quoting') return s;
      if (event.error?.answered) return { ...initialRun, step: 'answered', answer: event.error.answered };
      return tokenRefusal(event.error) ? { ...initialRun, step: 'refused', refusal: 'tokens' } : { ...s, step: 'quote_failed' };
    case 'cancel':
      return s.step === 'confirm' || s.step === 'quote_failed' || s.step === 'refused' ? initialRun : s;
    case 'run':
      return s.step === 'confirm' ? { ...s, step: 'running' } : s;
    case 'landed':
      return s.step === 'running' ? { ...s, step: 'landed', proposal: event.proposal ?? null } : s;
    case 'run_error':
      if (s.step !== 'running') return s;
      if (event.error?.answered) return { ...initialRun, step: 'answered', answer: event.error.answered };
      return tokenRefusal(event.error) ? { ...initialRun, step: 'refused', refusal: 'tokens' } : { ...s, step: 'run_failed' };
    case 'decided':
      return s.step === 'landed' ? initialRun : s;
    default:
      return s;
  }
}

/** A quote the confirmation can print: the model's name and a whole, non-negative hold in micro-dollars. */
export function validQuote(q) {
  return !!q && typeof q.model === 'string' && q.model.trim() !== '' && Number.isSafeInteger(q.hold_microusd) && q.hold_microusd >= 0;
}

/**
 * The most a run can charge, exactly, through `lib/money.js`'s micro-unit formatter (D5373): a hold of 4,000
 * micro-dollars prints "$0.004" and 30 prints "$0.00003", never "$0.00"; a whole-cent amount prints to the cent.
 */
export function holdMoney(microusd) {
  if (!Number.isSafeInteger(microusd) || microusd < 0) return null;
  return formatMicro(microusd, 'USD', { locale: 'en-US' });
}

/**
 * The allowance left this month, from `/api/ai-budget/me`: the plan's month less what was spent and what
 * runs hold. Unknown (a failed read, no plan, no limit) is null, and the confirmation then names none.
 */
export function allowanceLeft(budget) {
  const n = (k) => (Number.isSafeInteger(budget?.[k]) ? budget[k] : null);
  const cap = n('monthly_microusd');
  const spent = n('month_spend_microusd');
  const held = n('month_reserved_microusd');
  if (budget?.unlimited === true || cap === null || spent === null || held === null || cap <= 0) return null;
  return Math.max(0, cap - spent - held);
}

/** The confirmation's sentence, from the quote and the allowance left (ERL-04). */
export function confirmLine(quote, leftMicrousd) {
  if (!validQuote(quote)) return null;
  const left = Number.isSafeInteger(leftMicrousd) ? holdMoney(leftMicrousd) : null;
  return `Runs ${quote.model} · up to ${holdMoney(quote.hold_microusd)} from your allowance${left ? ` (${left} left this month)` : ''}.`;
}

/** The line a refusal draws at the control, or null where the control draws none. */
export function refusalLine(refusal) {
  if (refusal === 'tokens') return RUN_COPY.outOfTokens;
  if (refusal && typeof refusal === 'object' && refusal.kind === 'licence' && refusal.area && refusal.licence) {
    return `Eadwyn on ${refusal.area} needs ${/^[AEIOU]/i.test(refusal.licence) ? 'an' : 'a'} ${refusal.licence} licence.`;
  }
  return null;
}
