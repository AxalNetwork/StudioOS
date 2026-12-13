import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { track } from '../lib/funnel';
import { CheckCircle, XCircle, ShieldCheck, ArrowRight } from 'lucide-react';
import { verifyFailure } from './verifyEmailModel';

// Setting up an authenticator is a step few people take, so it and its QR-code library load only when they do;
// the page itself stays eager with the other auth pages (auth_pages_eager).
const TotpEnrollment = lazy(() => import('../components/TotpEnrollment'));

// Task #11 — TOTP is optional now. Verifying the email link signs the user in
// directly (confirm-verify-email mints an email_only session, mirroring the
// magic-link flow) and authenticator enrolment becomes an optional,
// recommended step offered right here — or later from Settings → Security.
export default function VerifyEmailPage() {
  const [searchParams] = useSearchParams();
  const [status, setStatus] = useState('loading'); // loading | verified | error
  // D9195: the failure as verifyEmailModel words it (server, expired, invalid, missing, refused).
  const [failure, setFailure] = useState(null);
  // True when confirm-verify-email returned a session (new worker). Old
  // responses without a token fall back to a "Sign in" CTA.
  const [signedIn, setSignedIn] = useState(false);
  const [enrolling, setEnrolling] = useState(false);
  const [enrolled, setEnrolled] = useState(false);
  // The confirm call single-uses (rotates) the token, so React.StrictMode's
  // dev double-invoke of effects would make the second run fail with
  // "invalid token". Run-once guard keeps local testing sane.
  const ranRef = useRef(false);

  const token = searchParams.get('token');
  const run = useCallback(async () => {
    if (!token) {
      setFailure(verifyFailure('missing'));
      setStatus('error');
      track('verify_email_result', { outcome: 'error', reason: 'missing_token' });
      return;
    }
    setStatus('loading');
    setFailure(null);
    let step = 'check';
    try {
      // GET response is just `{ valid: true }` per T22.2 (no PII echo).
      await api.checkVerifyEmail(token);
      step = 'confirm';
      const res = await api.confirmVerifyEmail({ token });
      // Task #11 — the confirm step now mints a session (same shape as
      // POST /login). Store it exactly like LoginPage does so the user
      // lands signed in instead of bouncing to a login screen.
      if (res?.token) {
        localStorage.setItem('token', res.token);
        if (res.user) localStorage.setItem('user', JSON.stringify(res.user));
        setSignedIn(true);
      }
      setStatus('verified');
      // Task #2 — funnel: signed_in separates new-worker sessions from the
      // legacy "verified but must sign in manually" path.
      track('verify_email_result', { outcome: 'success', signed_in: !!res?.token });
    } catch (e) {
      // D9195: a 5xx, a timeout (request()'s deadline) or no answer is the server's, and retryable;
      // only a 400 is the link's.
      const f = verifyFailure(e, step);
      setFailure(f);
      setStatus('error');
      track('verify_email_result', { outcome: 'error', reason: f.kind });
    }
  }, [token]);

  useEffect(() => {
    if (ranRef.current) return;
    ranRef.current = true;
    // Task #2 — funnel: verification link opened. The tracker never reads the
    // full query string, so the single-use token cannot leak into analytics.
    track('verify_email_view');
    run();
  }, [run]);

  // Full page load (not SPA navigate) so AuthContext re-reads the fresh
  // localStorage session. RequireAuth routes brand-new users on to
  // /onboarding/chat from here.
  const continueToApp = () => { window.location.href = '/dashboard'; };

  if (status === 'loading') {
    return <div className="min-h-screen flex items-center justify-center">Loading...</div>;
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4 bg-gray-50 py-8 dark:bg-gray-950">
      <div className="w-full max-w-md bg-white rounded-3xl shadow-sm border border-gray-200 p-6 dark:bg-gray-900 dark:border-gray-800">
        {status === 'error' && failure && (
          <div className="text-center py-4" data-testid="verify-email-failure" data-kind={failure.kind}>
            <div className="flex items-center justify-center w-16 h-16 bg-red-100 dark:bg-red-900/30 rounded-full mx-auto mb-4">
              <XCircle size={32} className="text-red-500" />
            </div>
            <h2 className="text-xl font-bold text-gray-900 mb-2 dark:text-gray-100">{failure.title}</h2>
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-6" role="alert">{failure.message}</p>
            <div className="space-y-3">
              {failure.retry && (
                <button type="button" onClick={run} data-testid="verify-email-retry"
                  className="block w-full min-h-[44px] bg-violet-600 hover:bg-violet-700 rounded-lg py-2.5 text-sm font-medium text-white text-center transition-colors">
                  Try again
                </button>
              )}
              {failure.resend && <ResendLink />}
              <Link to="/login" className="block w-full min-h-[44px] text-sm text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 py-3 text-center transition-colors">
                Back to Sign In
              </Link>
            </div>
          </div>
        )}

        {status === 'verified' && !enrolling && (
          <div className="py-2">
            <div className="text-center mb-6">
              <div className="flex items-center justify-center w-16 h-16 bg-emerald-100 dark:bg-emerald-900/30 rounded-full mx-auto mb-4">
                <CheckCircle size={32} className="text-emerald-600" />
              </div>
              <h2 className="text-xl font-bold text-gray-900 mb-2 dark:text-gray-100">You're verified!</h2>
              <p className="text-sm text-gray-600 dark:text-gray-400">
                {signedIn
                  ? "Your email is confirmed and you're signed in."
                  : 'Your email is confirmed. Sign in to get started.'}
              </p>
            </div>

            {enrolled && (
              <div className="flex items-center gap-2 bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 rounded-lg px-3 py-2 mb-4">
                <ShieldCheck size={14} className="text-emerald-600 shrink-0" />
                <p className="text-xs text-emerald-700 dark:text-emerald-400">Authenticator app added — your account has an extra lock on it.</p>
              </div>
            )}

            <div className="space-y-3">
              {signedIn ? (
                <button onClick={continueToApp}
                  className="w-full bg-violet-600 hover:bg-violet-700 rounded-lg py-2.5 text-sm font-medium text-white flex items-center justify-center gap-2 transition-colors">
                  Continue to your account <ArrowRight size={14} />
                </button>
              ) : (
                <Link to="/login"
                  className="block w-full bg-violet-600 hover:bg-violet-700 rounded-lg py-2.5 text-sm font-medium text-white text-center transition-colors">
                  Go to Sign In
                </Link>
              )}

              {signedIn && !enrolled && (
                <div className="border border-gray-200 dark:border-gray-800 rounded-xl p-4">
                  <div className="flex items-start gap-2.5">
                    <ShieldCheck size={18} className="text-violet-600 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-gray-900 dark:text-gray-100">Add an authenticator app</div>
                      <p className="text-xs text-gray-600 dark:text-gray-400 mt-0.5 leading-relaxed">
                        Recommended — a 6-digit code from your phone keeps your account safe even if
                        someone gets into your email. Takes about a minute; you can also do this
                        later from Settings.
                      </p>
                      <button onClick={() => setEnrolling(true)}
                        className="mt-2.5 text-xs font-medium text-violet-600 dark:text-violet-400 hover:underline">
                        Set it up now →
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {status === 'verified' && enrolling && (
          <div className="py-2">
            <div className="flex items-center gap-2 bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 rounded-lg px-3 py-2 mb-4">
              <CheckCircle size={14} className="text-emerald-600 shrink-0" />
              <p className="text-xs text-emerald-700 dark:text-emerald-400">Email verified — you're signed in.</p>
            </div>
            <h2 className="text-xl font-bold text-gray-900 mb-4 dark:text-gray-100">Set Up Authenticator</h2>
            <Suspense fallback={<p role="status" className="text-sm text-gray-500 dark:text-gray-400">Loading…</p>}>
              <TotpEnrollment
                onDone={() => { setEnrolled(true); setEnrolling(false); }}
                onCancel={() => setEnrolling(false)}
              />
            </Suspense>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * D9195: request a new verification link, as the static page's resend form did. The answer is the same
 * for every address (`/auth/resend-verification` never says whether one exists), so this shows it as said.
 */
function ResendLink() {
  const [email, setEmail] = useState('');
  const [state, setState] = useState({ phase: 'idle', text: '' });
  const send = async (e) => {
    e.preventDefault();
    if (!email.trim()) { setState({ phase: 'error', text: 'Enter the email address you registered with.' }); return; }
    setState({ phase: 'sending', text: '' });
    try {
      const res = await api.resendVerification({ email: email.trim() });
      setState({ phase: 'sent', text: res?.message || 'If an account exists with that email, a verification link has been sent.' });
    } catch (err) {
      setState({ phase: 'error', text: err?.code === 'timeout' || err?.status == null || Number(err?.status) >= 500
        ? 'We could not reach the server. Try again.' : (err?.message || 'Could not send the email. Try again.') });
    }
  };
  if (state.phase === 'sent') return <p className="text-sm text-emerald-700 dark:text-emerald-400" role="status" data-testid="verify-email-resent">{state.text}</p>;
  return (
    <form onSubmit={send} className="text-left space-y-2" data-testid="verify-email-resend">
      <label htmlFor="verify-resend-email" className="block text-xs font-semibold text-gray-700 dark:text-gray-300">Send a new link to</label>
      <input id="verify-resend-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)}
        placeholder="you@company.com"
        className="w-full min-h-[44px] rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100" />
      <button type="submit" disabled={state.phase === 'sending'}
        className="block w-full min-h-[44px] bg-violet-600 hover:bg-violet-700 disabled:opacity-60 rounded-lg py-2.5 text-sm font-medium text-white text-center transition-colors">
        {state.phase === 'sending' ? 'Sending…' : 'Send a new verification email'}
      </button>
      {state.phase === 'error' && <p className="text-xs text-red-700 dark:text-red-300" role="alert">{state.text}</p>}
    </form>
  );
}
