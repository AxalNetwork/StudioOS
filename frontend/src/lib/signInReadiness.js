/**
 * D8687 (#8687): the email sign-in readiness states, driven by Cloudflare Turnstile's callbacks
 * (canvas EML-00 to EML-11, owner answers D8687-p2: Q1 A, Q2 A).
 *
 * The widget runs in `interaction-only` mode, so it is invisible while it checks. Each signal
 * maps to one state, and Send is on only in a state that holds a token, or when the script never
 * loaded (main's rule, kept: the link is then the recovery path and the Worker's limits apply).
 */

/** No site key is configured: there is no widget and nothing gates Send. */
export const OFF = 'off';
/** The automatic check is running. Nothing for the visitor to do. */
export const CHECKING = 'checking';
/** The token expired and Cloudflare is renewing it. */
export const AGAIN = 'again';
/** Cloudflare asked for interaction and the visitor completed it; the token is on its way. */
export const CONFIRMING = 'confirming';
/** Cloudflare needs the visitor to confirm they are human; the widget is visible. */
export const ASK = 'ask';
/** The automatic check passed: Send is on. */
export const READY = 'ready';
/** A visible challenge passed: Send is on, and focus moves to it. */
export const VERIFIED = 'verified';
/** An error, a timeout, an unsupported browser or no answer within STALL_MS. Send stays off (Q2 A). */
export const UNAVAILABLE = 'unavailable';
/** The script never loaded. Send stays on for the link, as on main; the code step cannot be checked. */
export const NOLOAD = 'noload';

/** No answer this long after the widget renders is a stalled check (EML-00). */
export const STALL_MS = 15_000;
/** A pass after a check this slow is announced, as is any pass after an early press (EML-03). */
export const SLOW_MS = 3_000;

/** The states in which the check is still running and a stall timer is due. */
export const RUNNING = Object.freeze([CHECKING, AGAIN, CONFIRMING]);

/**
 * The next state for one Turnstile signal.
 *   render   the widget was (re)rendered
 *   token    callback(token)
 *   before   before-interactive-callback: Cloudflare shows its challenge
 *   after    after-interactive-callback: the visitor finished it
 *   error    error-, timeout- or unsupported-callback
 *   stall    STALL_MS passed with no answer
 *   expired  expired-callback
 *   noload   the script never arrived
 */
export function nextReadiness(state, signal) {
  switch (signal) {
    case 'render': return CHECKING;
    case 'token': return state === ASK || state === CONFIRMING ? VERIFIED : READY;
    case 'before': return ASK;
    case 'after': return CONFIRMING;
    case 'error': return UNAVAILABLE;
    case 'stall': return RUNNING.includes(state) ? UNAVAILABLE : state;
    case 'expired': return AGAIN;
    case 'noload': return NOLOAD;
    default: return state;
  }
}

/**
 * Whether Send may send in this state. The link keeps main's rule for a script that never
 * loaded; the code step needs a token, because /login checks Turnstile and fails closed.
 */
export function canSend(state, step) {
  if (state === OFF || state === READY || state === VERIFIED) return true;
  return state === NOLOAD && step === 'link';
}

/** The readiness line: a word for the state and who must act (EML-02 to EML-05, EML-07). */
export function readinessLine(state, { held = false } = {}) {
  switch (state) {
    case CHECKING:
    case CONFIRMING:
      return { word: 'Checking', text: held ? 'Still checking this browser. You can send in a moment.' : 'An automatic check is running. Nothing for you to do.' };
    case AGAIN:
      return { word: 'Checking again', text: held ? 'Still checking this browser. You can send in a moment.' : 'The last check expired after 5 minutes. Nothing for you to do.' };
    case READY: return { word: 'Ready', text: 'Check passed. You can send the link.' };
    case VERIFIED: return { word: 'Ready', text: 'Verified. You can send the link.' };
    case ASK: return { word: 'Your turn', text: 'Cloudflare needs you to confirm you’re human.' };
    case UNAVAILABLE: return { word: 'Unavailable', text: 'The automatic check didn’t finish. This isn’t something you did.' };
    default: return null;
  }
}

/** What the polite live region says when the state changes (EML-09 B). `null` says nothing. */
export const SAY = Object.freeze({
  early: 'Still checking this browser. You can send in a moment.',
  ready: 'Ready. You can send the sign-in link.',
  ask: 'Cloudflare needs you to confirm you’re human. The check is after the email field.',
  verified: 'Verified. You can send the link.',
  unavailable: 'The automatic check didn’t finish. Try it again, or use a different method.',
  retry: 'Checking again.',
  expired: 'The check expired, so it is running again.',
});
