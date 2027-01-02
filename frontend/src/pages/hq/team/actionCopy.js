/**
 * D8678 (#8678) — what each HQ Team action says where it is pressed, as pure functions.
 *
 * The page used to print one paragraph after the roster that explained Move, Retry invitation,
 * Support and Unbind on every render, even where none of the four could appear. Each action now
 * explains itself at its entry point (canvas HTM03 to HTM07): **Before you confirm** lists the
 * prerequisites, each with a word (Met, To do, When you confirm, Not met), and **What it does**
 * lists the consequences. Every line here is a fact the Worker enforces or the route does:
 *
 *   · Support, Move, Unbind and Retry each need TOTP, a recent step-up and the Super Admin
 *     elevation, in that order (`routes/admin_support_sessions.ts`). A reason of at least 10
 *     characters for Support, Move and Unbind; Retry uses the move's.
 *   · Unbind (`rpc/branchOps.ts` `unbindAdmin`) sets the role to Exploring and deactivates the
 *     account in one batch, writes two activity rows and sends no notice. Support sends one.
 *   · A move closes the account on the source and invites it on the destination; the records stay.
 *
 * "You hold the Super Admin elevation" reads Met because the roster this page drew from
 * (`GET /api/admin/hq/admins`) answers only the Super Admin. Whether the session was signed in
 * with an authenticator is not reported to the page before Send (D8678's ◇ backend item), so that
 * line reads "When you confirm", and a bare "TOTP required" refusal is translated (`totpSentence`).
 */

/** The words beside a prerequisite. */
export const PRE_WORDS = Object.freeze({ met: 'Met', todo: 'To do', ask: 'When you confirm', no: 'Not met' });

const ELEVATION = ['met', 'You hold the Super Admin elevation'];
const STEP_UP = ['ask', 'Your authenticator code and a fresh step-up'];
const reasonLine = (ok, min) => [ok ? 'met' : 'todo', `A reason of at least ${min} characters`];
const nameOf = (hit) => (hit && (hit.name || hit.email)) || 'This account';

/** The accessible name of a row's action button (HTM20): the verb, the person and the branch. */
export function rowActionLabel(kind, who, code) {
  switch (kind) {
    case 'support': return `Support ${who} on ${code}`;
    case 'move': return `Move ${who} from ${code}`;
    case 'unbind': return `Unbind ${who} from ${code}`;
    case 'retry': return `Retry invitation for ${who} on ${code}`;
    case 'check': return `Check the move for ${who} on ${code}`;
    case 'sign_out': return `Sign out ${who} everywhere`;
    default: return who;
  }
}

/** What is announced when a detail surface closes without acting (HTM20). */
export const closedLine = (verb) => `${verb} closed. Nothing was changed.`;

/**
 * The route's refusal for a session not signed in with an authenticator is the bare
 * "TOTP required". It reads as a fault rather than the one thing to do, so every action
 * says what to do instead (HTM06). Any other refusal keeps the route's sentence.
 */
export const TOTP_SENTENCE = 'This needs a session signed in with your authenticator app. Sign out and back in with a code, then try again.';
export function totpSentence(ex) {
  return [ex?.message, ex?.data?.message, ex?.data?.error].some((m) => String(m || '') === 'TOTP required') ? TOTP_SENTENCE : null;
}

/** Move (HTM03): prerequisites. `destinations` is what answered this search, after the filter. */
export function movePrereqs({ from, reasonOk, min, destinations }) {
  return [
    ELEVATION,
    ['met', `The account is active on ${from}`],
    ['met', 'It is not an administrator. Administrators are unbound, not moved'],
    [destinations > 0 ? 'met' : 'no', 'The destination answered this search'],
    reasonLine(reasonOk, min),
    STEP_UP,
  ];
}

/** Move (HTM03): what it does. Never names a destination before one is chosen. */
export function moveConsequences({ hit, from }) {
  const who = nameOf(hit);
  return [
    { strong: `Closes the account on ${from}.`, rest: `${who} can no longer sign in there.` },
    { strong: `Invites ${hit?.email || who} on the destination${hit?.role ? `, as ${hit.role}` : ''}.`, rest: 'They accept the invitation to sign in there.' },
    { rest: `Records stay on ${from}. Nothing is copied.` },
    { rest: 'Revenue share on this account moves to the destination’s subsidiary.' },
    { rest: `If the invitation does not land, the account is closed on ${from} and not yet open on the destination. The move waits under Moves to finish for Retry invitation.` },
  ];
}

/**
 * ⚑ Q2 A (owner, 2026-12-04): a branch that did not answer this search is not offered as a
 * destination. Only branches whose answer is `ok` are; the one the account is on never is.
 * Returns `{ offered: [code], withheld: [code] }` so the form can say which were left out.
 */
export function moveDestinations(branches, from) {
  const others = (Array.isArray(branches) ? branches : []).filter((b) => b && b.code && b.code !== from);
  return {
    offered: others.filter((b) => b.status === 'ok').map((b) => b.code),
    withheld: others.filter((b) => b.status !== 'ok').map((b) => b.code),
  };
}

/** Support (HTM04). */
export function supportPrereqs({ from, reasonOk, min }) {
  return [ELEVATION, ['met', `The account is active on ${from}`], reasonLine(reasonOk, min), STEP_UP];
}
export function supportConsequences({ from }) {
  return [
    { strong: `Opens the account on ${from}’s own site, in a new tab.`, rest: 'The link works once, within five minutes.' },
    { rest: 'The session lasts 30 minutes once it is opened.' },
    { strong: `${from} sends the person a security notice,`, rest: 'in the app and by email, with your name, your reason and the 30 minutes. This form then shows whether the branch stored it.' },
    { strong: 'Changes nothing on the account.', rest: 'Their role, access and records stay as they are.' },
  ];
}

/** Unbind (HTM05). */
export function unbindPrereqs({ from, reasonOk, min }) {
  return [ELEVATION, ['met', `They are an active administrator of ${from}`], reasonLine(reasonOk, min), STEP_UP];
}
export function unbindConsequences({ from }) {
  return [
    { strong: 'Removes the admin role.', rest: `Their role on ${from} becomes Exploring.` },
    { strong: `Deactivates the account on ${from}.`, rest: 'Any session they have stops at its next request.' },
    { rest: `Their records stay with ${from}.` },
    { rest: `${from} writes it to their activity log. No security notice is sent.` },
    { rest: 'Nothing on this page undoes it.' },
  ];
}

/** Retry invitation (HTM07B), from the move's view (`accountMoveModel.moveView`). */
export function retryPrereqs(view) {
  return [
    ELEVATION,
    view?.unconfirmed ? ['ask', `${view.from} shows that this move closed the account`] : [view?.recoverable ? 'met' : 'no', `HQ recorded that ${view?.from || 'the source'} closed the account`],
    [view?.inProgress ? 'no' : 'met', 'No other retry is running for this move'],
    STEP_UP,
  ];
}
export function retryConsequences(view) {
  const to = view?.to || 'the destination';
  const from = view?.from || 'the source';
  if (view?.unconfirmed) {
    return [
      { strong: `Asks ${from} whether this move closed the account.`, rest: 'Nothing is changed there.' },
      { rest: `If it did, ${to} is asked to invite them, as ${from} recorded them.` },
      { rest: `If the account is still open, the move did not happen and leaves this list. No invitation is sent.` },
    ];
  }
  return [
    { strong: `Asks ${to} to invite ${view?.email || view?.who || 'the person'}${view?.role ? ` as ${view.role}` : ''},`, rest: `as ${from} recorded them when it closed the account. Nothing typed here reaches the invitation.` },
    view?.invitation
      ? { rest: `An invitation that is still open gets a new link, and the old link stops working. One that has ended is replaced. One already used is left alone.` }
      : { rest: `If ${to} already stored an invitation for this move, that one is used. A retry cannot create a second.` },
    { rest: `${to} reports whether its mailer sent the email. If it did not, the link is shown to you once, to pass on yourself.` },
    { rest: `Until they accept on ${to}, they have no active account on either branch.` },
  ];
}

/** Sign out everywhere (HTM01C), on an HQ-held administrator. */
export function signOutPrereqs({ reasonOk, ack, min }) {
  return [
    ELEVATION,
    ['met', 'The account is HQ-held, on HQ’s own database'],
    [reasonOk && ack ? 'met' : 'todo', `A reason of at least ${min} characters, and tick that you understand`],
    ['ask', 'A session signed in with your authenticator'],
  ];
}
export function signOutConsequences(who) {
  return [
    { rest: `Ends every session ${who} has. They sign in again to continue.` },
    { rest: 'Changes nothing else: their role, licence and access stay as they are.' },
  ];
}

/** "How branch actions work" (HTM01B): one line per action, for the closed disclosure. */
export const BRANCH_ACTIONS = Object.freeze([
  ['Move', 'Closes a branch account where it lives and invites it on another branch. Never on an administrator.'],
  ['Support', 'Opens a 30-minute session on a branch account, on that branch’s own site. Changes nothing on the account.'],
  ['Unbind', 'Removes the admin role from a branch administrator and deactivates the account there.'],
]);
export const BRANCH_ACTIONS_FOOT = 'Each one asks for a reason, your authenticator and a fresh step-up, and says what it will do before you confirm. They appear on a branch account’s row once a branch is provisioned.';
export const NO_BRANCH_LINE = 'Move, Support and Unbind act on accounts that live on a branch, so none of them applies here.';
export const BRANCH_SEARCH_LINE = 'Branch accounts live on each branch’s own database. Search by name or email to ask the branches; their accounts appear below with the actions that apply.';
