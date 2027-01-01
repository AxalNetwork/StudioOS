/**
 * D10656 part 4 (#10656): the words of "Why I have access", "AI tokens held" and "Where this charge came from", pure.
 * Every fact is the Worker's (`/api/access-explanation`). What it answers as null is said with its reason, never as zero.
 */
import { TIER_PLANS } from '../../components/PaywallModal';
import { humanize } from '../../lib/assessmentMeta';
import { dayLabel, money, timeLabel } from './accountCenterModel';
import { microUsd } from './usageModel';

const PLAN_KIND = { founder_plan: 'Founder plan', investor_plan: 'Investor plan' };

/** "Founder plan · Validate + Build", or the account's role. */
export function sourceName(s) {
  if (s.kind === 'role') return `Account role · ${humanize(s.value)}`;
  return `${PLAN_KIND[s.kind] || humanize(s.kind)} · ${(TIER_PLANS[s.value]?.label || humanize(s.value)).replace(/^Investor /, '')}`;
}

/** Another payer is "Another party" and nothing more. */
export function payerWords(s) {
  if (s.payer === 'you') return 'You';
  if (s.payer === 'another_party') return 'Another party · details hidden';
  return s.payer_reason || 'Not recorded';
}

const ENDS = { ends: 'Ends', trial_ends: 'Trial ends', period_ends: 'Paid period ends' };
const ENDED = { ends: 'Ended', trial_ends: 'Trial ended', period_ends: 'Paid period ended' };

export function untilWords(s) {
  const day = dayLabel(s.effective_to);
  return day ? `${(s.past_date ? ENDED : ENDS)[s.effective_to_meaning] || 'Until'} ${day}` : s.effective_to_reason || 'Not recorded';
}

/** The gate reads the stored plan, so a source past its date still gives access until the plan is changed. */
export const sourceState = (s) => (s.past_date ? { tone: 'warn', glyph: '!', label: 'Past its date, still active' } : { tone: 'ok', glyph: '✓', label: 'Active' });

export function accessHeadline(data) {
  const n = data.sources.length;
  if (!data.allowed || !n) return 'Nothing on your account gives you the founder lens today.';
  return n === 1 ? 'One source gives you the founder lens.' : `${n} sources give you the founder lens, the longest-lasting first.`;
}

/** The dates on record around today, in order. When a source began is not recorded, so it is not here. */
export function accessTimeline(data) {
  const rows = data.sources.filter((s) => s.effective_to).map((s) => ({ at: s.effective_to, text: `${sourceName(s)}: ${((s.past_date ? ENDED : ENDS)[s.effective_to_meaning] || 'Until').toLowerCase()}`, today: false }));
  return [...rows, { at: data.as_of, text: 'Today', today: true }].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export const stamp = (value) => { const day = dayLabel(value); return day ? `${day}, ${timeLabel(value)}` : null; };

/** The four parts of the held tokens, as the Worker summed them. */
export const heldParts = (totals) => [
  ['reserved', '◷', 'Reserved', 'set aside when a run starts'], ['consumed', '●', 'Consumed', 'charged for the run'],
  ['released', '↺', 'Released', 'given back'], ['unconfirmed', '?', 'Unconfirmed', 'still held, not settled yet'],
].map(([key, glyph, label, note]) => ({ key, glyph, label, note, value: microUsd(totals[`${key}_microusd`]) }));

/** What took a hold: the three places migration 632 records. It is not a page. */
const HELD_BY = { ai: 'AI run', mcp: 'Connected tool', flow: 'Flow step' };
const OPEN_WHY = { running: 'The run has not been settled yet', expired: 'Past its time and not settled yet', review: 'Held while it is checked' };
export const openHolds = (data) => data.holds.filter((h) => h.unconfirmed_reason).map((h) => ({
  uid: h.uid, where: HELD_BY[h.surface] || 'What took it is not recorded', when: stamp(h.started_at) || 'Date not recorded', why: OPEN_WHY[h.unconfirmed_reason] || 'Not settled yet', amount: microUsd(h.unconfirmed_microusd),
}));

const amountOf = (cents, currency) => money(cents, currency) || 'Amount not recorded';
const EVENT = {
  ordered: () => ['i', 'Ordered'], paid: (e, c) => ['✓', `Paid by you · ${amountOf(e.amount_cents, c)}`],
  licence_added: (e) => ['+', `${e.label || 'A licence'} added`], tokens_added: (e) => ['+', `${microUsd(e.microusd)} of AI tokens added`],
  refund_recorded: (e, c) => ['↺', `Refund recorded · ${amountOf(e.amount_cents, c)} in total`],
  tokens_taken_back: (e) => ['−', `${microUsd(e.microusd)} of AI tokens taken back${e.shortfall_microusd ? `; ${microUsd(e.shortfall_microusd)} had already been used` : ''}`],
  tokens_returned: (e) => ['+', `${microUsd(e.microusd)} of AI tokens returned`],
  dispute_opened: (e, c) => ['?', `Dispute opened · ${amountOf(e.amount_cents, c)}`], dispute_won: (e, c) => ['✓', `Dispute closed, the charge stands · ${amountOf(e.amount_cents, c)}`],
  dispute_lost: (e, c) => ['↺', `Dispute closed, the money went back · ${amountOf(e.amount_cents, c)}`],
  licence_removed_on_record: (e) => ['!', `${e.label || 'A licence'} marked removed · Not verified`],
};
export const chargeEvents = (data) => data.timeline.map((e, i) => {
  const [glyph, text] = (EVENT[e.kind] || (() => ['i', humanize(e.kind)]))(e, data.currency);
  return { key: `${i}-${e.kind}`, when: stamp(e.at) || 'Date not recorded', glyph, text };
});

/** Charged, given back and net. A net the Worker could not verify is its reason and never a number. */
export function chargeAmounts(data) {
  const { amounts: a, currency: c } = data;
  const rows = [['charged', 'Charged', a.charged_cents === null ? a.net_reason || 'Not recorded' : money(a.charged_cents, c)], ['refunded', 'Refunded', money(a.refunded_cents, c)]];
  if (data.disputes.some((d) => d.state === 'lost')) rows.push(['lost', 'Returned after a dispute', money(a.lost_dispute_cents, c) || 'Not recorded']);
  if (data.disputes.some((d) => d.state === 'open')) rows.push(['open', 'In an open dispute, not taken off', money(a.open_dispute_cents, c) || 'Not recorded']);
  return [...rows, ['net', 'Net', a.net_cents === null ? a.net_reason || 'Not verified' : money(a.net_cents, c)]].map(([key, label, value]) => ({ key, label, value }));
}

export function invoiceWords({ invoice }) {
  if (!invoice.number) return { tone: 'neutral', text: `Invoice: ${invoice.reason || 'Not recorded'}` };
  if (invoice.matches_charge === null) return { tone: 'neutral', text: `Invoice ${invoice.number}` };
  return invoice.matches_charge ? { tone: 'ok', text: `✓ Matches invoice ${invoice.number}` } : { tone: 'warn', text: `! Does not match invoice ${invoice.number}` };
}

/** What a support request can be about and what can look wrong: `services/supportRequests.ts` accepts these and no others. */
export const SUPPORT_REASONS = [
  { id: 'unrecognised_charge', label: 'I don’t recognise this charge' }, { id: 'refund_or_credit', label: 'A refund or credit looks wrong' },
  { id: 'held_usage', label: 'Held usage hasn’t been confirmed' }, { id: 'access', label: 'My access looks wrong' }, { id: 'something_else', label: 'Something else' },
];
export const SUPPORT_DETAILS_MAX = 2000;
export const supportSubjects = (orderRef, item) => [
  ...(orderRef ? [{ id: 'charge', label: item ? `This charge: ${item}` : 'This charge' }] : []),
  { id: 'founder_lens', label: 'Why I have access to Market Intel’s founder lens' }, { id: 'billing', label: 'Something else in Billing and orders' },
];
