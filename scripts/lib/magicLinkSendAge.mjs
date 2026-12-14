/**
 * #10264: whether a queued magic-link send is still worth sending.
 *
 * The two probes that send a link to the shared test mailbox wait their turn in the `production-magic-link-mailbox`
 * concurrency group with `queue: max`. A run that sat in that queue for hours asks for a link nobody is waiting for, and
 * several of them released together go to one address in a row, against a limit of 3 per 900 s. So before a send the
 * run's request time is compared with now: past SEND_MAX_AGE_MS the send is skipped and the run ends "stale request,
 * not sent", never green.
 *
 * The request time is the run's original `created_at` (when the schedule or the dispatch queued it), for every attempt.
 * A re-run keeps that time: `run_started_at` restarts with each attempt, so reading it would let a re-run of a request
 * hours old send as if it were new. To probe again after a stale run, dispatch a new run. A run whose time cannot be
 * read is not sent either: an unknown age is not a fresh one.
 */
export const SEND_MAX_AGE_MS = 30 * 60_000;
// GitHub's clock and the runner's can disagree by a little; a request a few seconds "in the future" is a fresh one.
export const CLOCK_SKEW_MS = 2 * 60_000;

/** The instant the run asked to send, in ms, or NaN when the run record does not say. */
export function requestedAtMs(run) {
  const value = run?.created_at;
  return typeof value === 'string' && value ? Date.parse(value) : Number.NaN;
}

/**
 * `{ send, state, ageMinutes, detail }`. `state` is FRESH (send), STALE (waited past the limit) or UNREADABLE (no
 * usable request time); only FRESH sends.
 */
export function sendAge(run, now, limitMs = SEND_MAX_AGE_MS) {
  const at = requestedAtMs(run);
  if (!Number.isFinite(at) || !Number.isFinite(now) || at - now > CLOCK_SKEW_MS) {
    return { send: false, state: 'UNREADABLE', ageMinutes: null,
      detail: 'The run record gave no usable request time, so the age of this request is unknown. No link was sent.' };
  }
  const ageMinutes = Math.max(0, Math.floor((now - at) / 60_000));
  const limitMinutes = Math.round(limitMs / 60_000);
  if (now - at > limitMs) {
    return { send: false, state: 'STALE', ageMinutes,
      detail: `Stale request, not sent: this run waited ${ageMinutes} min in the mailbox queue (limit ${limitMinutes} min).` };
  }
  return { send: true, state: 'FRESH', ageMinutes,
    detail: `Requested ${ageMinutes} min ago (limit ${limitMinutes} min); sending.` };
}
