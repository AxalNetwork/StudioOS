/**
 * D10629 part 5 (#10629): an investor's context in words. "LP relationship" is stored as `axal_lp`, a value of its own (owner,
 * 23 December 2026), so nobody who chose it is recorded as an angel, a family office or an institution they never named.
 */
export const LP_RELATIONSHIP = 'axal_lp';
export const FUND_MANAGER = 'fund_gp';
/** Every stored type and its name. The first three were step 1's answers before this part; saved ones are kept. */
export const INVESTOR_TYPE_LABELS = Object.freeze({
  angel: 'Angel investor', family_office: 'Family office', institutional: 'Institutional LP', [FUND_MANAGER]: 'Fund manager', [LP_RELATIONSHIP]: 'LP relationship',
});
/** The types that may have an entity to record. An angel invests in their own name. */
export const ENTITY_TYPES_OF_INVESTOR = Object.freeze(['family_office', 'institutional', FUND_MANAGER, LP_RELATIONSHIP]);

export const INVESTOR_CONTEXTS = Object.freeze([
  { value: LP_RELATIONSHIP, context: 'investor_lp', label: 'As an LP relationship', line: 'You have invested, or plan to invest, in Axal VC’s own fund. You see its reports, capital calls and your documents.' },
  { value: FUND_MANAGER, context: 'investor_fund', label: 'As a fund manager', line: 'You run your own fund for your LPs. You see deal flow, your pipeline and your fund’s records.' },
]);
/** A saved answer that is neither card, named so it is not lost in silence. */
export const savedTypeLabel = (v) => (v && !INVESTOR_CONTEXTS.some((o) => o.value === v) ? INVESTOR_TYPE_LABELS[v] ?? v : null);

const REVIEW = {
  not_yet: 'The Axal team reviews your fund application after these steps. Your documents open once it is approved.', in_review: 'The Axal team is reviewing your fund application. Your documents open once it is approved.',
  approved: 'Your fund application is approved, so your documents are open.', declined: 'Your fund application was declined, so the fund’s documents stay closed.',
};
/** One card's state, first task and reason. A read that failed says so and never reads as open. */
export function contextCard(context, read) {
  if (!read) return { state: null, first: 'Reading…', why: '' };
  const check = (k) => read.setup?.checks?.find((c) => c.key === k);
  const access = check('permission'), review = check('review');
  if (read.error || !access || access.state === 'unreadable') return { state: 'unreadable', first: 'Not known yet.', why: 'What is open to you here could not be read.' };
  if (access.reason === 'membership_review') return { state: 'not_yet', first: 'Nothing yet.', why: 'It opens after your membership review.' };
  if (access.state === 'no_licence') return { state: 'no_licence', first: 'Nothing yet.', why: 'Fund needs the Institutional plan. You can still choose this; your answers are kept.' };
  if (!access.passes) return { state: access.state, first: 'Nothing yet.', why: 'Your investor access is not open now. The Axal team can renew it.' };
  if (context === 'investor_fund') return { state: 'granted', first: 'Open Fund', why: '' };
  return { state: review?.state ?? 'unreadable', first: 'Read about the fund', why: REVIEW[review?.state] ?? 'Where your fund application stands could not be read.' };
}
