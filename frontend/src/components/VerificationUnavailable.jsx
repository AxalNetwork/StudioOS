/**
 * D9176 (#9176): what a public form says when its Turnstile challenge could not load. It names the
 * likely cause and the way forward, and gives an email address that needs no challenge. The form keeps
 * its Send button disabled, and `id` lets the button point at this text with `aria-describedby`.
 */
import './verificationUnavailable.css';

export const VERIFICATION_UNAVAILABLE = 'Verification could not load. Allow challenges.cloudflare.com or try another network.';
export const FALLBACK_EMAIL = 'hello@axal.vc';

export default function VerificationUnavailable({ id, what = 'your message', subject = '' }) {
  const href = `mailto:${FALLBACK_EMAIL}${subject ? `?subject=${encodeURIComponent(subject)}` : ''}`;
  return (
    <p id={id} className="ax-verify-unavailable" role="alert" data-testid="verification-unavailable">
      {VERIFICATION_UNAVAILABLE} Sending stays off until it loads. You can also email {what} to{' '}
      <a href={href}>{FALLBACK_EMAIL}</a>.
    </p>
  );
}
