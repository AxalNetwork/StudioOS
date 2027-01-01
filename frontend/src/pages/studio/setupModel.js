/**
 * D10629 part 3 (#10629): the setup checklist in words. `GET /api/onboarding/setup` decides every state; this only names
 * them. A state it does not know, and a read that failed, never read as done.
 */
import { microMoney } from '../../lib/aiTokens.js';

/** Chip tone, glyph and word (board ROS-05's key): a word with a glyph, never colour alone. */
const CHIP = {
  done: ['ok', '✓', 'Done'], approved: ['ok', '✓', 'Approved'], granted: ['ok', '✓', 'Available'], available: ['ok', '✓', 'Available'],
  needs_you: ['warn', '!', 'Needs you'], in_review: ['info', '◐', 'In review'], not_yet: ['muted', '◌', 'Not yet'], recorded: ['ok', '✓', 'Recorded'],
  expired: ['bad', '⊘', 'Expired'], ended: ['bad', '⊘', 'Ended'], suspended: ['bad', '⊘', 'Suspended'], declined: ['bad', '⊘', 'Declined'], no_licence: ['bad', '⊘', 'No licence available'],
  none_left: ['muted', '0', 'None left'], none: ['muted', '0', 'None'], paused: ['warn', '❚❚', 'Paused'], not_recorded: ['muted', '', 'Not recorded'], unreadable: ['bad', '?', 'Unreadable'],
};
export const chipOf = (state) => { const [tone, glyph, word] = CHIP[state] ?? ['muted', '–', 'Unavailable']; return { tone, glyph, word }; };

export function dayWords(stamp) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(stamp ?? ''));
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : null;
}
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const LABEL = { required_answers: 'Required answers', review: 'Membership review', permission: 'Permission', services: 'Services', availability: 'Availability', ai_budget: 'AI budget' };
const UNREAD = { required_answers: 'your saved answers', review: 'your review', permission: 'your permissions', services: 'your services', availability: 'your availability', ai_budget: 'your AI allowance and balance' };

function permissionText(c) {
  if (c.state === 'granted') return c.ends_on ? `Your access runs to ${dayWords(c.ends_on)}.` : 'Your access is open.';
  if (c.state === 'not_yet') return 'It opens after your membership review.';
  const where = c.scope === 'venture' && c.venture?.name ? `Your access to ${c.venture.name}` : 'Your access';
  const what = `${where} ${c.state === 'suspended' ? 'is suspended' : `ended${dayWords(c.ended_on) ? ` on ${dayWords(c.ended_on)}` : ''}`}.`;
  const who = c.renewed_by?.kind === 'venture_owner' ? `${c.renewed_by.name || 'The venture’s owner'} can renew it.` : c.renewed_by ? 'The Axal team can renew it.' : '';
  return [what, who].filter(Boolean).join(' ');
}
function budgetText(c) {
  if (c.state === 'paused') return 'AI is paused on your account. Setup carries on without it.';
  if (c.state === 'not_recorded') return 'No AI allowance is on record. That is not zero. Setup carries on.';
  const left = `${microMoney(c.remaining_microusd)} left`;
  return c.state === 'none_left' ? `${left}. Setup carries on; Eadwyn can help again after a top-up.` : `${left}, allowance and top-ups together.`;
}
function answersText(c) {
  if (c.passes) return 'Every required answer is given.';
  const missing = c.missing ?? [];
  const parts = [
    missing.length ? `${missing.length === 1 ? '1 required answer is' : `${missing.length} required answers are`} missing: ${list(missing.map((m) => m.label))}.` : null,
    ...(c.contradictions ?? []).map((x) => x.message),
    c.ready_to_finish ? 'Every answer is given. Finish the brief to send it.' : null,
  ];
  return parts.filter(Boolean).join(' ');
}
function reviewText(c) {
  if (c.state === 'in_review') return `${dayWords(c.submitted_at) ? `Submitted ${dayWords(c.submitted_at)}. ` : ''}The Axal team is reviewing it. Nothing to do.`;
  if (c.state === 'approved') return dayWords(c.decided_at) ? `Approved ${dayWords(c.decided_at)}.` : 'Approved.';
  if (c.state === 'declined') return 'The review was declined.';
  if (c.state === 'not_recorded') return 'No review date is on record. Nothing is waiting on you.';
  return 'Nothing has been sent for review yet.';
}
const servicesText = (c) => (c.count > 0 ? `${c.count} in your catalogue.` : 'Your catalogue has no service yet. Leads are matched against it.');
const availabilityText = (c) => (c.count > 0 ? `${c.count} open ${c.count === 1 ? 'slot' : 'slots'} ahead.` : 'No open slots yet. You can still answer a request and agree a time with the founder.');
const TEXT = { required_answers: answersText, review: reviewText, permission: permissionText, ai_budget: budgetText, services: servicesText, availability: availabilityText };

/** One row per check. */
export function setupRows(setup) {
  return (setup?.checks ?? []).map((c) => ({
    key: c.key, state: c.state, label: LABEL[c.key] ?? c.key, chip: chipOf(c.state),
    text: c.state === 'unreadable' ? `We couldn’t read ${UNREAD[c.key] ?? 'this'}. Setup stays open; nothing is marked complete until it reads.`
      : TEXT[c.key] ? TEXT[c.key](c) : 'Not recorded.',
  }));
}

const STEPS = { founder: ['Where is the company?', 'Where does the company come from?', 'Set up the company'] };
/** Where the saved draft stands: "Set up the company · step 3 of 3". Null when there is none. */
export function draftLine(setup) {
  const d = setup?.draft;
  if (d?.state !== 'saved' || d.step == null) return null;
  const at = d.total_steps ? Math.min(d.step, d.total_steps - 1) : d.step;
  return [STEPS[setup.context]?.[at], `step ${at + 1}${d.total_steps ? ` of ${d.total_steps}` : ''}`].filter(Boolean).join(' · ');
}
/** What each role's first outcome is: a dated record made by someone else, or by the session itself (D10629-p2). */
const OUTCOME = {
  partner: ['Your first delivery', 'Signed off', 'It counts when a client signs off a deliverable. Accepting work does not count.'],
  advisor: ['Your first delivery', 'Held', 'It counts when a session with a founder is held. Accepting a request does not count.'],
};
export const outcomeTitle = (context) => OUTCOME[context]?.[0] ?? 'Your first reviewed outcome';
export const outcomeText = (o, context) => (o?.state === 'recorded' ? `${OUTCOME[context]?.[1] ?? 'Reviewed'} ${dayWords(o.at)}.` : o?.state === 'unreadable' ? 'We couldn’t read this. It is not a claim that nothing was reviewed.'
  : o?.state === 'not_recorded' ? 'Nothing on record says when this happens for your role.' : OUTCOME[context]?.[2] ?? 'It counts once a reviewer has looked at your work. A tour, a save or a sign-in does not count.');
/** Whether the card is drawn: while a check is open and, for a partner or an advisor, until their first delivery (ROS-04). */
export const setupOpen = (setup) => !!setup && (!setup.complete || (!!OUTCOME[setup.context] && setup.first_outcome?.state === 'not_yet'));
export const setupTitle = (setup) => (draftLine(setup) && !setup.complete && /^resume_/.test(setup.first_task?.key ?? '') ? 'Pick up where you left off' : OUTCOME[setup.context] ? 'Your route to a first delivery' : 'Finish setting up');
/** The setup's own next step is the page's one main task while the brief is unfinished. */
export const setupLeads = (setup) => !!setup && !setup.complete && /^(resume|start)_/.test(setup.first_task?.key ?? '');
