/**
 * D5043 (#5043) — what HQ Team says about a cross-branch move's second leg, as pure functions.
 *
 * Three facts, never folded into one:
 *   1. the SOURCE closed the account (the move-out). Only the Worker's record says so;
 *   2. the DESTINATION stored an invitation (`invited.stored`);
 *   3. the destination's mailer SENT it (`invited.email_sent`): true, false, or not reported.
 *
 * Nothing here says the person "was contacted" or "was told". The most the platform knows is
 * that a branch reported its mailer sent a message; whether anyone read it is not recorded.
 */

/** A move's view, from the move POST's answer or from an open-moves item. */
export function moveView(src) {
  if (!src || typeof src !== 'object') return null;
  const op = src.operation && typeof src.operation === 'object' ? src.operation : null;
  // An open-moves item IS the operation; a move answer carries it beside the legs.
  const item = src.uid ? src : null;
  const target = (item ? item.target : src.target) || {};
  const invitation = item
    ? (item.invitation ? {
      stored: true, uid: item.invitation.uid, email_sent: item.invitation.email_sent, reason: item.invitation.email_reason || null,
      accepted: item.invitation.accepted === true, expired: item.invitation.expired === true, checked: item.invitation.checked ?? null,
    } : null)
    : (src.invited && src.invited.ok ? invitedFacts(src.invited) : null);
  const failure = item
    ? (item.status === 'invite_failed' || item.last_error_code ? { code: item.last_error_code || null, message: item.last_error || null } : null)
    : (src.invited && src.invited.ok === false ? { code: src.invited.code || null, message: src.invited.reason || null } : null);
  return {
    uid: item ? item.uid : (op ? op.uid : null),
    from: item ? item.from : src.from,
    to: item ? item.to : src.to,
    who: target.name || target.email || (item && item.branch_user_id ? `Account ${item.branch_user_id}` : 'The account'),
    email: target.email || null,
    role: target.role || null,
    recoverable: item ? item.moved_out === true : Boolean(op && op.recoverable),
    // D11265: the Worker says whether a press has something to do. Without that, only an open failure does.
    canRetry: item ? (item.can_retry ?? (item.moved_out === true && !item.invitation && item.status !== 'inviting'))
      : Boolean(op && op.recoverable && !(src.invited && src.invited.ok)),
    // The source never confirmed that it closed the account, so the press asks it first.
    unconfirmed: item ? item.moved_out !== true && item.status === 'started' : false,
    inProgress: item ? item.status === 'inviting' && item.can_retry !== true : false,
    attempts: item ? Number(item.attempts || 0) : 1,
    invitation,
    failure,
    recordsNote: (item ? item.records_note : src.records_note) || null,
  };
}

/** The destination's answer, reduced to the facts it reported. */
export function invitedFacts(invited) {
  if (!invited || invited.ok !== true) return null;
  return {
    stored: invited.stored !== false,
    uid: invited.uid || null,
    email_sent: typeof invited.email_sent === 'boolean' ? invited.email_sent : null,
    reason: invited.reason || null,
    link: typeof invited.invite_link === 'string' ? invited.invite_link : null,
    reused: invited.reused === true,
    accepted: invited.accepted === true,
  };
}

/** A retry's answer applied to the view it was pressed on. */
export function applyRetry(view, res) {
  const next = res && res.operation ? moveView(res.operation) : { ...view };
  const invitation = invitedFacts(res && res.invited) || next.invitation;
  // A link just handed over is used, not replaced: asking again would stop it working.
  return { ...next, invitation, canRetry: next.canRetry && !invitation?.link, failure: null, inProgress: false };
}

/**
 * A retry that threw. A refusal with a body is the Worker's sentence (and its record of the move,
 * when it got that far). No status at all is a request whose answer never arrived: the invitation
 * may or may not exist, and the view says exactly that rather than guessing.
 */
export function applyRetryError(view, ex) {
  const data = ex && ex.data && typeof ex.data === 'object' ? ex.data : null;
  if (!ex || !ex.status) {
    return { ...view, unknown: true, failure: { code: 'no_answer', message: 'The answer did not arrive, so whether the invitation was created is not known. Read the moves again before retrying; a retry cannot create a second invitation for this move.' } };
  }
  const base = data && data.operation ? moveView(data.operation) : view;
  return {
    ...base,
    unknown: false,
    failure: { code: (data && data.error) || ex.code || null, message: (data && data.message) || ex.message || 'The retry was refused.' },
  };
}

/** The lines the outcome draws for the invitation, in order: created, email, next step. */
export function invitationLines(view) {
  const inv = view && view.invitation;
  if (!inv) {
    return [{ key: 'created', state: 'not_created', text: `Invitation not created on ${view ? view.to : 'the destination'}.` }];
  }
  const lines = [{
    key: 'created',
    state: 'created',
    text: inv.accepted
      ? `Invitation created on ${view.to}, and the person has already accepted it there.`
      : `Invitation created on ${view.to}${inv.reused ? ' (the one stored by an earlier attempt for this move)' : ''}.`,
  }];
  if (inv.email_sent === true) {
    lines.push({ key: 'email', state: 'sent', text: `Email sent: ${view.to} reports that its mailer sent the invitation. Whether it was read is not known.` });
  } else if (inv.email_sent === false) {
    lines.push({ key: 'email', state: 'not_sent', text: `Email not sent: ${inv.reason || `${view.to} reports that its mailer did not send the invitation.`}` });
  } else {
    lines.push({ key: 'email', state: 'not_reported', text: `Email: not reported. ${view.to} did not say whether its mailer sent the invitation.` });
  }
  if (inv.expired && !inv.accepted) {
    lines.push({
      key: 'expired',
      state: 'expired',
      text: inv.checked === true
        ? 'The invitation has ended and was not used. Retry invitation sends a new one.'
        : `The invitation has ended. ${view.to} has not said whether it was used. Retry invitation asks, and sends a new one only if it was not.`,
    });
    return lines;
  }
  if (inv.email_sent !== true && !inv.accepted) {
    lines.push({
      key: 'next',
      state: 'manual',
      text: inv.link
        ? `Next: pass this invitation link to ${view.email || view.who} yourself. It is shown only in this answer.`
        : `Next: ${view.email || view.who} has not been sent the invitation. HQ does not keep its link: it was shown once, in the answer that created the invitation. If it was not passed on, Retry invitation gives you a new one.`,
      link: inv.link || null,
    });
  }
  return lines;
}

/** The one sentence for a failed or in-flight second leg. */
export function failureLine(view) {
  if (!view) return null;
  if (view.unconfirmed && !view.failure) {
    return view.canRetry
      ? `${view.from} did not answer when it was asked to close this account, so whether it did is not known.`
      : `${view.from} has not confirmed that it closed this account yet. Read the moves again in two minutes.`;
  }
  if (view.inProgress) return `The invitation on ${view.to} is being asked for now. Read the moves again in a moment.`;
  if (!view.failure) return null;
  if (view.failure.code === 'destination_active') {
    return view.failure.message || `${view.to} already has an active account for this person, so no invitation was created.`;
  }
  return view.failure.message || `The invitation on ${view.to} did not land.`;
}
