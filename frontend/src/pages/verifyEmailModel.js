// D9195 (#9195): what /verify-email says when a step fails. The page is the React
// `VerifyEmailPage`; the old static `public/verify-email.html` is gone. It showed
// "Invalid link" for any non-OK answer, including the Worker's own 500
// ("…Please try again…"), and spun forever on a request that never answered.
//
// Pure: it reads an error from `request()` (lib/api.js) and the step it came
// from, and returns the words and the ways forward. `request()` gives every
// call a deadline (DEFAULT_TIMEOUT_MS) and marks it `code: 'timeout'`; a
// network failure has no `status`.

/** `check` reads the link (GET /auth/verify-email); `confirm` uses it (POST /auth/confirm-verify-email). */
export const VERIFY_STEPS = ['check', 'confirm'];

const isServer = (e) => e?.code === 'timeout' || e?.status == null || Number(e.status) >= 500;

/**
 * `{ kind, title, message, retry, resend }`:
 *   · `server`  the Worker could not be reached, did not answer in time, or failed (5xx). Retryable.
 *               After a failed check the link was never used, so it says so; after a failed confirm it
 *               cannot know, so it says to try the link again and request a new one if refused.
 *   · `expired` the link is past its time. A new link can be requested here.
 *   · `invalid` the link is not one the Worker knows (used, mistyped, replaced). A new link can be requested.
 *   · `missing` no token in the address.
 *   · `refused` anything else the Worker answered in words (an inactive account): shown as said.
 */
export function verifyFailure(e, step = 'check') {
  if (e === 'missing') {
    return { kind: 'missing', title: 'This link is incomplete', message: 'The verification link has no token. Open the link from your email again.', retry: false, resend: true };
  }
  if (isServer(e)) {
    return {
      kind: 'server', title: 'We could not reach the server', retry: true, resend: false,
      message: step === 'check'
        ? 'Your link has not been used. Try again.'
        : 'Your email may not be confirmed yet. Try again; if the link is refused, request a new one.',
    };
  }
  const said = String(e?.message || '');
  // "Verification link has expired…" is expired; "Invalid or expired verification link." is the unknown-token answer.
  if (/has expired/i.test(said)) {
    return { kind: 'expired', title: 'This link has expired', message: 'Verification links expire. Request a new one below.', retry: false, resend: true };
  }
  if (Number(e?.status) === 400) {
    return { kind: 'invalid', title: 'This link is not valid', message: 'It may have been used already or replaced by a newer email. Request a new one below.', retry: false, resend: true };
  }
  return { kind: 'refused', title: 'Verification failed', message: said || 'Verification failed.', retry: false, resend: false };
}
