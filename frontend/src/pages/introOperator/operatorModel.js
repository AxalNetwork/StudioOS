/**
 * D9069 (#9069): the pure words and rules of the operator and reviewer screens for introduction requests through
 * Axal, read from what /api/intro-requests/operator (D7673, D9067) answers. No fetch and no React here.
 *
 * WHO MAY DO WHAT IS THE WORKER'S. Nothing here reads a role. A page draws an action from the request's own state and
 * operator (the Worker refuses a move a state does not allow, or an operator not assigned), and words the Worker's
 * refusals: a 403 grant refusal closes the writes it names, never more.
 */

/**
 * The operator's moves from each state, as `OPERATOR_TRANSITIONS` in cloudflare-worker/src/services/introductionRequests.ts
 * holds them (the test compares the two). The page offers only these; the Worker refuses anything else.
 */
export const OPERATOR_TRANSITIONS = Object.freeze({
  in_review: ['needs_information', 'outreach_ready', 'unavailable'],
  contacted: ['awaiting_target', 'declined', 'unavailable', 'agreed'],
  awaiting_target: ['declined', 'unavailable', 'agreed'],
  agreed: ['introduction_made'],
  introduction_made: ['closed'],
  declined: ['closed'],
  unavailable: ['closed'],
  withdrawn: ['closed'],
});

/** States where the Worker accepts a recorded contact (`recordContactAttempt`) and a recipient (`setRecipient`). */
export const CONTACT_STATES = Object.freeze(['outreach_ready', 'contacted', 'awaiting_target']);
export const RECIPIENT_STATES = Object.freeze(['in_review', 'needs_information']);
export const CHANNELS = Object.freeze([
  { value: 'email', label: 'Email' },
  { value: 'phone', label: 'Phone' },
  { value: 'message', label: 'Message' },
  { value: 'in_person', label: 'In person' },
  { value: 'other', label: 'Other' },
]);

/** Each move's button, its panel title and what it asks for. */
export function moveCopy(from, to) {
  switch (to) {
    case 'needs_information': return { label: 'Request information', title: 'Ask the requester for more', field: 'question', fieldLabel: 'Question for the requester (they see this)', required: true, effect: 'The case moves to Needs information. The requester sees your question on their request.' };
    case 'outreach_ready': return { label: 'Mark ready for outreach', title: 'Ready for outreach', effect: 'Nothing is sent. Contact is recorded later, by you, with Record contact.' };
    case 'unavailable': return from === 'in_review'
      ? { label: 'Mark no route', title: 'No way to reach the person', effect: 'The request moves to Unavailable to proceed. Nothing is sent. Close it afterwards with the reason the requester reads.' }
      : { label: 'Record unavailable', title: 'The person cannot proceed', effect: 'The request moves to Unavailable to proceed. Close it afterwards with the reason the requester reads.' };
    case 'awaiting_target': return { label: 'Mark awaiting their answer', title: 'Awaiting the person’s answer', effect: 'Records that the person has your contact and has not answered yet.' };
    case 'declined': return { label: 'Record declined', title: 'The person declined', effect: 'Records the person’s answer as declined. Close it afterwards.' };
    case 'agreed': return { label: 'Record agreed', title: 'The person agreed', effect: 'Agreed is not an introduction. Next: you make the introduction and record it.' };
    case 'introduction_made': return { label: 'Record introduction made', title: 'Introduction made', effect: 'Records that you made the introduction. This page sends nothing.' };
    case 'closed': return { label: 'Close the request', title: 'Close the request', field: 'outcome_note', fieldLabel: 'Outcome the requester reads (optional)', required: false, effect: 'Closes the request. The outcome is shown to the requester.' };
    default: return { label: to, title: to, effect: '' };
  }
}

/**
 * D9069-p2 (#9664): how a page names a person the Worker names by id: the display name it serves beside the id
 * (`requester_name`, `operator_name`, `actor_name`, `member_name`), or `Member #<id>` when that name is null.
 */
export function personLabel(name, id) {
  const n = typeof name === 'string' ? name.trim() : '';
  if (n) return n;
  return id == null || id === '' ? null : `Member #${id}`;
}

/** Who owns a case, in words: from the Worker's operator id and the signed-in id, nothing else. */
export function ownerWord(r, meId) {
  if (r?.operator_user_id == null) return { word: 'Unassigned', glyph: '○', tone: 'plain' };
  if (meId != null && r.operator_user_id === meId) return { word: 'You', glyph: '●', tone: 'violet' };
  return { word: 'Another operator', glyph: '●', tone: 'plain' };
}

/**
 * What the case page offers. `writesClosed` is set after the Worker refused a write for a grant (a reviewer reading
 * the desk, a support session): from then on the page offers no write the Worker already refused.
 */
export function caseActions(r, meId, writesClosed = false) {
  const none = { assign: false, moves: [], recipient: false, contact: false, mine: false, reconcile: false };
  if (!r || writesClosed) return none;
  const mine = meId != null && r.operator_user_id === meId;
  const open = (r.contact_attempts || []).some((a) => a.delivery_state === 'pending' || a.delivery_state === 'uncertain');
  return {
    assign: r.state === 'submitted' && r.operator_user_id == null,
    moves: mine ? [...(OPERATOR_TRANSITIONS[r.state] || [])] : [],
    recipient: mine && RECIPIENT_STATES.includes(r.state),
    contact: mine && CONTACT_STATES.includes(r.state) && !open,
    reconcile: mine && open,
    mine,
  };
}

/** The queue's views. Each count is that read's own `total`; nothing is added up here. */
export const QUEUE_VIEWS = Object.freeze([
  { key: 'unassigned', label: 'Unassigned', query: { state: 'submitted' } },
  { key: 'mine', label: 'Assigned to me', query: { mine: '1' } },
  { key: 'all', label: 'All requests', query: {} },
]);
export function queueView(key) {
  return QUEUE_VIEWS.find((v) => v.key === key) || QUEUE_VIEWS[0];
}

/** A contact attempt's delivery, in the canvas's words (NIE15). */
export function deliveryWord(a) {
  switch (a?.delivery_state) {
    case 'delivered': return { word: 'Contact recorded', glyph: '✓', tone: 'good' };
    case 'pending': return { word: 'Record pending', glyph: '◌', tone: 'warn' };
    case 'uncertain': return { word: 'Delivery unknown', glyph: '◌', tone: 'warn' };
    case 'failed': return { word: 'Did not arrive', glyph: '✕', tone: 'bad' };
    default: return { word: 'Unreadable', glyph: '▧', tone: 'bad' };
  }
}

/** The operator's activity: every event, with who could see it. */
const EVENT_WORDS = Object.freeze({
  submitted: 'The requester submitted the request',
  assigned: 'An operator took the case',
  information_supplied: 'The requester answered',
  moved_needs_information: 'Information requested from the requester',
  moved_outreach_ready: 'Marked ready for outreach',
  recipient_identified: 'The person to contact was identified',
  contact_attempted: 'Contact recorded by an operator',
  contact_reconciled: 'A contact attempt was settled',
  moved_awaiting_target: 'Awaiting the person’s answer',
  moved_agreed: 'The person agreed',
  moved_declined: 'The person declined',
  moved_unavailable: 'Marked unavailable to proceed',
  moved_introduction_made: 'Introduction made',
  moved_closed: 'Closed',
  withdrawn: 'The requester withdrew',
  readiness_needed: 'Submit checked: readiness items were needed',
});
export function operatorEventSentence(e) {
  if (!e) return null;
  return EVENT_WORDS[e.type] || String(e.type || 'An event').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

/* ---------- refusals: our sentence for each code the operator routes send ---------- */

const REFUSALS = Object.freeze({
  revision_conflict: 'Someone else saved first. The case changed before your save arrived; the newer case is shown and what you typed is kept. Check it, then save again.',
  request_not_awaiting_assignment: 'Someone else took this case first. The newer case is shown.',
  not_assigned_operator: 'Only the operator assigned to this case can act on it.',
  transition_not_allowed: 'The case is no longer in a state that allows this. The newer case is shown.',
  recipient_required: 'Identify the person to contact before marking the case ready for outreach.',
  recipient_locked: 'The person to contact can only be set while the case is in review.',
  question_required: 'Say what the requester needs to add, in up to 1,000 characters.',
  outcome_note_invalid: 'The outcome can be up to 2,000 characters.',
  outreach_not_ready: 'Mark the case ready for outreach before recording contact.',
  attempt_unreconciled: 'Settle the earlier contact attempt before recording another.',
  attempt_settled: 'That attempt is already settled.',
  channel_invalid: 'Choose how you contacted the person.',
  target_not_found: 'That person is not a published directory person.',
  request_not_found: 'There is no submitted introduction request by that reference.',
  operator_grant_required: 'Working a request needs the operator grant. Ask a Super Admin for it; you can still read the desk.',
  reviewer_entitlement_required: 'Deciding readiness needs the Network reviewer entitlement. Nothing was saved.',
  network_staff_required: 'The introduction desk is open to named operators and Network reviewers. Ask a Super Admin for a grant.',
  support_session_read_only: 'A support session can read the desk but not change it.',
  readiness_not_awaiting_review: 'Someone else decided first. This requirement is no longer waiting for review; your decision was not saved and is kept below.',
  self_review_refused: 'You cannot review your own readiness. Another reviewer decides it.',
  decision_invalid: 'Choose Approve or Decline.',
  expected_revision_required: 'Reload the case and try again.',
});
/** Codes after which the page re-reads the case: the Worker says it moved on. */
export const REREAD_CODES = Object.freeze(['revision_conflict', 'request_not_awaiting_assignment', 'transition_not_allowed', 'not_assigned_operator', 'attempt_settled', 'attempt_unreconciled']);
/** Grant refusals on a write: the Worker said this person may not write here. */
export const WRITE_CLOSED_CODES = Object.freeze(['operator_grant_required', 'support_session_read_only']);

export function operatorRefusal(err) {
  if (err && err.code && REFUSALS[err.code]) return REFUSALS[err.code];
  if (!err || err.status == null) return 'The answer did not arrive. What you typed is kept; read the case before trying again.';
  return 'Not saved. What you typed is kept here.';
}

/* ---------- the reviewer (NRD-08) ---------- */

export const REVIEW_CRUMB = Object.freeze([{ label: 'HQ', to: '/hq' }, { label: 'Network' }, { label: 'Requester reviews', to: '/hq/network/requester-reviews' }]);
/** A read the Worker refused for want of the reviewer entitlement (or of any grant). */
export const REVIEWER_REFUSED = 'Requester reviews are open to Network reviewers. Ask a Super Admin for the reviewer entitlement.';

export const DECISIONS = Object.freeze([
  { value: 'approved', label: 'Approve', hint: 'The requirement counts as met for the requester’s next submit.' },
  { value: 'rejected', label: 'Decline', hint: 'The requester sees Declined and can change it to be reviewed again.' },
]);
export function decisionLabel(v) {
  return DECISIONS.find((d) => d.value === v)?.label || null;
}

/** A case's key in the reviewer's address: one requirement of one member. */
export const reviewKey = (item) => `${item.user_id}/${encodeURIComponent(item.requirement_key)}`;

/** Whole days a submitted requirement has waited, from the stored stamp; null when the stamp cannot be read. */
export function waitingDays(updatedAt, now = Date.now()) {
  if (!updatedAt) return null;
  const s = String(updatedAt);
  const t = Date.parse(s.includes('T') ? s : `${s.replace(' ', 'T')}Z`);
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((now - t) / 86400000));
}

/** The submitted value's fields, as label and text, for the reviewer to read. */
const VALUE_LABELS = Object.freeze({ headline: 'Headline', profile_url: 'Profile link', capacity: 'Capacity', represented_organization: 'Organisation represented' });
export function valueRows(value) {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).map(([k, v]) => [VALUE_LABELS[k] || k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()), String(v)]);
}
