import React, { Suspense, lazy, useState, useEffect, useRef } from 'react';
import { clearPendingPricingNext, destinationArea, storePendingNext, sanitizeNextPath } from '../lib/pendingNext';
import { Link } from 'react-router-dom';
import { Copy, Check, ChevronDown, Info, Mail, RefreshCw } from 'lucide-react';
import { api } from '../lib/api';
import { track } from '../lib/funnel';
import useForcedLightTheme from '../hooks/useForcedLightTheme';
import { loadTurnstile } from '../lib/turnstile';
import AxalLogo from '../components/AxalLogo';
import AuthShell, { AuthCard } from '../components/auth/AuthShell';
import { registrationRef } from '../lib/referralRef';
import { subscribe as subscribeConsent } from '../lib/cookieConsent';
import { planIntentFrom } from '../lib/planIntent';
import { FORM_SHORT, LANE_ROLE, LANE_SHORT, MEMBERSHIP_STEPS, REGISTER_ACTIONS, ROLE_QUESTION, SPINOUT_LAB_PRODUCT, SPINOUT_LAB_SIGNUP, planFitsLane, registerHeading } from '../lib/registerCopy';
import { RegistrationPlanBlock, RegistrationSteps } from '../components/auth/RegistrationPlan';
import { RoleChip, RoleQuestion, useFocusRequest, useRegisterRole } from '../components/auth/RegisterRole';
import { useArrivalFocus } from '../hooks/useFocusRequest';

const TURNSTILE_SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY || '';

// D7009 part 2 (WB-03): only a sign-up for the Lab loads the stage strip, so it stays off every first visit (this page
// is in the entry chunk). If its file cannot load, the form still works: the strip is left out.
const RegisterStageStrip = lazy(() => import('../components/spinout/ApplyStageStrip')
  .then((m) => ({ default: m.RegisterStageStrip }), () => ({ default: () => null })));

export default function RegisterPage() {
  useForcedLightTheme();
  const [step, setStep] = useState(1);
  const [linkPurpose, setLinkPurpose] = useState('signup');
  const [form, setForm] = useState({ email: '', name: '' });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // #4577: which field the message is about, so that input can say so; the message is described to both.
  const [errorField, setErrorField] = useState(null);
  useEffect(() => { if (!error) setErrorField(null); }, [error]);
  const [copiedLink, setCopiedLink] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [turnstileToken, setTurnstileToken] = useState('');
  // Task #10 — fail-visible Turnstile: true once the 50-attempt (~10s) poll
  // gives up, so we can explain ourselves instead of a silently dead button.
  const [turnstileFailed, setTurnstileFailed] = useState(false);
  // Task #10 — which email flow produced the "Check Your Email" step:
  // 'magic' (primary: one-click sign-in link) or 'classic' (verification
  // email → TOTP enrolment). Drives step-3 copy and the resend action.
  const [emailMode, setEmailMode] = useState('magic');
  const [emailWarning, setEmailWarning] = useState(false);
  const [verificationUrl, setVerificationUrl] = useState('');
  const [refCode, setRefCode] = useState('');
  // D8676 (#8676): the role is part of the address. A plain /register is the question; `?lane=` is that role's form;
  // a remembered role is only pre-selected. Change role and browser Back move between them as history entries.
  const role = useRegisterRole({ hasValues: !!(form.name.trim() || form.email.trim()) });
  const lane = role.lane; // 'partner' | 'investor' | 'lp' | 'founder' | 'advisor' | null
  const [productIntent, setProductIntent] = useState(null); // 'spinout-lab' | null
  // #4651: the plan and interval chosen on /pricing (`?plan=&interval=`); RegistrationPlanBlock reads and draws it.
  // D8676 (owner Q3 A): a plan chosen for another role is dropped and never shown, so Advisor Pro never follows an LP.
  const [chosenPlan] = useState(() => planIntentFrom(typeof window !== 'undefined' ? window.location.search : ''));
  const planIntent = chosenPlan && lane && planFitsLane(chosenPlan.planKey, lane) ? chosenPlan : null;
  const headingRef = useRef(null);
  useFocusRequest(() => headingRef.current, role.focusTarget === 'heading', role.clearFocus);
  // #10245 (D10245): on arrival, focus the page's <h1> — the question's title or the form's — without scrolling.
  useArrivalFocus(() => headingRef.current);
  const [selection, setSelection] = useState(null);
  // Task #1 — validated `?next=` return path (e.g. a startup-team invitation
  // that bounced a brand-new user here). Also persisted to localStorage so it
  // survives the email/OAuth round-trip; RequireAuth consumes it post-auth.
  const [nextPath, setNextPath] = useState(null);
  // Task #51 — "Continue with Google" on step 1. ALWAYS OFFERED, never behind a
  // pre-flight probe. This used to call /api/auth/google/start on mount and show
  // the button only on success, with the catch leaving it hidden and NOTHING on
  // screen saying why — so a rate-limited, timed-out or slow response silently
  // removed the fastest signup path. /start is rate-limited (not in
  // RATE_LIMIT_EXEMPT, D74), does a KV write and sets a cookie, so the probe was
  // both fragile and a real cost on every page load. continueWithGoogle() now
  // calls it for real and reports the server's own answer if it refuses.
  const [googleBusy, setGoogleBusy] = useState(false);
  const continueWithGoogle = async () => {
    setGoogleBusy(true); setError('');
    // Task #2 — funnel: Google-path signups leave the page here; there is no
    // register_success counterpart (the OAuth callback lands them signed in).
    track('register_submit', { mode: 'google' });
    try {
      // Task #1 — carry the invite/deep-link target through the OAuth state
      // so the worker callback lands the user straight on it (new signups
      // included). The localStorage copy written on mount is defence-in-depth.
      // Carry the chosen lane too. Without it a Google signup recorded no
      // suggested role at all, so the same person choosing "founder" arrived
      // in the admin queue with intent via email and with none via Google.
      const { url } = await api.googleStartUrl({
        action: 'signin',
        ...(nextPath ? { redirect: nextPath } : {}),
        ...(laneRole ? { lane: laneRole } : {}),
      });
      if (!url) throw new Error('No redirect URL returned.');
      window.location.href = url;
    } catch (e) {
      setError(e?.message || 'Google sign-in unavailable.');
      setGoogleBusy(false);
    }
  };

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    // #6984 (X2), D8676: the address's lane, and the remembered one, are read by `useRegisterRole` (`roleEntry`).
    const p = params.get('product');
    if (p === SPINOUT_LAB_PRODUCT) setProductIntent(SPINOUT_LAB_PRODUCT);
    // Task #1 — persist the `?next=` return path across the email/OAuth
    // round-trip (open-redirect-safe: same-origin paths only).
    const nx = sanitizeNextPath(params.get('next'));
    if (nx) {
      setNextPath(nx);
      storePendingNext(nx);
    } else {
      clearPendingPricingNext();
    }
    // Prefill the email when arriving from a flow that already captured it
    // (e.g. the public job-board apply → register hand-off passes ?email=,
    // and referral invitation emails pass ?invitee= — Task #1).
    const em = params.get('email') || params.get('invitee');
    if (em && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) {
      setForm((f) => ({ ...f, email: em }));
    }
    // Task #2 — funnel: register page reached. Attribution (utm/ref/lane/
    // invite) is captured inside the tracker from its own URL allowlist.
    track('register_view');
  }, []);

  useEffect(() => {
    const update = () => setRefCode(registrationRef(window.location.search));
    update();
    return subscribeConsent(update);
  }, []);

  // Task #2 — funnel: first interaction with the form (typed into any field).
  // Ref (not state) so re-renders can't re-fire it; once per page view.
  const formStartRef = useRef(false);
  const markFormStart = () => {
    if (formStartRef.current) return;
    formStartRef.current = true;
    track('register_form_start');
  };

  const heading = registerHeading(lane, planIntent ? selection : null, productIntent);
  const forLab = productIntent === SPINOUT_LAB_PRODUCT;
  // #4579 (D4579): a kept destination in a named area (Grow) is said out loud, with the account it needs.
  const destination = destinationArea(nextPath);

  // Task #1 — lane → account role. The marketing site's audience lanes map
  // onto the worker's CHECK-constrained roles (`lp` folds into investor, so
  // LP signups get the investor portal instead of the partner default).
  const laneRole = lane ? LANE_ROLE[lane] : undefined;

  const turnstileRef = useRef(null);
  const turnstileWidgetId = useRef(null);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setTimeout(() => setResendCooldown(resendCooldown - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendCooldown]);

  useEffect(() => {
    // D8676: the widget's box is in the form, which a plain /register draws only after the role question; the
    // effect waits for the form and runs again each time the form is drawn (answered, or back from Change role).
    if (!TURNSTILE_SITE_KEY || step !== 1 || role.step !== 'form' || !turnstileRef.current) return;
    loadTurnstile().catch(() => {});
    if (typeof window.turnstile === 'undefined') {
      // T19 — Cap the polling at 50 attempts (~10s). Without this bound the
      // loop runs forever if the Turnstile script never loads (network
      // block, ad blocker, offline) — leaking an interval per mount.
      let attempts = 0;
      const interval = setInterval(() => {
        attempts += 1;
        if (typeof window.turnstile !== 'undefined' && turnstileRef.current) {
          clearInterval(interval);
          renderTurnstile();
        } else if (attempts >= 50) {
          clearInterval(interval);
          // Task #10 — surface the failure instead of silently leaving the
          // CTA disabled forever (ad blocker / strict network).
          setTurnstileFailed(true);
          // Task #2 — funnel: how many signups hit a dead Turnstile widget.
          track('register_turnstile_failed');
        }
      }, 200);
      return () => clearInterval(interval);
    }
    renderTurnstile();

    function renderTurnstile() {
      if (turnstileWidgetId.current !== null) {
        try { window.turnstile.remove(turnstileWidgetId.current); } catch {}
      }
      turnstileWidgetId.current = window.turnstile.render(turnstileRef.current, {
        sitekey: TURNSTILE_SITE_KEY,
        callback: (token) => { setTurnstileToken(token); setTurnstileFailed(false); },
        'expired-callback': () => setTurnstileToken(''),
        theme: 'light',
      });
    }

    return () => {
      if (turnstileWidgetId.current !== null) {
        try { window.turnstile.remove(turnstileWidgetId.current); } catch {}
        turnstileWidgetId.current = null;
      }
    };
  }, [step, role.step]);

  const validateStep1 = () => {
    if (!form.name.trim()) {
      setErrorField('name');
      setError('Please enter your full name');
      track('register_field_error', { field: 'name' });
      return false;
    }
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
    if (!form.email.trim() || !emailRe.test(form.email.trim())) {
      setErrorField('email');
      setError('Please enter a valid email address (e.g. you@example.com)');
      track('register_field_error', { field: 'email' });
      return false;
    }
    return true;
  };

  const resetTurnstileWidget = () => {
    if (TURNSTILE_SITE_KEY && turnstileWidgetId.current !== null) {
      try { window.turnstile.reset(turnstileWidgetId.current); } catch {}
      setTurnstileToken('');
    }
  };

  // Task #10 — primary email path: create/refresh the account (deferring the
  // classic verification email), then send a magic sign-in link. One tap on
  // the link both verifies the address and signs the user in (BLOCK-AUTH-01).
  // If the address belongs to a verified account — with or without an
  // authenticator — /register answers 409 `email_already_registered` (D306)
  // and changes nothing; the magic link still signs them in, so we proceed
  // identically.
  const registerWithMagic = async () => {
    if (!validateStep1()) return;
    if (TURNSTILE_SITE_KEY && !turnstileFailed && !turnstileToken) { setError('Please complete the verification challenge'); return; }
    setLoading(true);
    setError('');
    track('register_submit', { mode: 'magic' });
    try {
      // When Turnstile never loaded, /register would reject us (the token is
      // server-enforced) — skip account pre-creation and fall back to the
      // bare magic link, which find-or-creates the account on verify and has
      // its own per-IP/per-email rate limits. Referral attribution is lost in
      // that edge case, but the user isn't.
      // #4578: a new account's link says "finish creating your account"; an address that already has an
      // account (409) gets the ordinary sign-in link and the page says so.
      let purpose = 'signup';
      if (!(TURNSTILE_SITE_KEY && turnstileFailed)) {
        try {
          await api.register({ ...form, turnstileToken, ref_code: registrationRef(window.location.search) || undefined, defer_email: true, role: laneRole, product: productIntent || undefined });
        } catch (e) {
          // Keyed on the code, not the sentence (D258): a copy edit to the
          // Worker's wording must not turn every returning member's sign-in
          // link into an error.
          if (e?.code !== 'email_already_registered') throw e;
          purpose = 'signin';
        }
      }
      await api.magicStart(form.email.trim(), { purpose });
      setLinkPurpose(purpose);
      track('register_success', { mode: 'magic' });
      setEmailMode('magic');
      setResendCooldown(60);
      setStep(3);
    } catch (e) {
      setError(e.message);
      resetTurnstileWidget();
    }
    setLoading(false);
  };

  // Task #10 — 'classic' secondary path (verification email → TOTP enrolment),
  // for users who want an authenticator from day one.
  const register = async () => {
    if (!validateStep1()) return;
    if (TURNSTILE_SITE_KEY && !turnstileToken) { setError(turnstileFailed ? 'Bot verification could not load, so the authenticator flow is unavailable right now. Use the sign-in link instead.' : 'Please complete the verification challenge'); return; }
    setLoading(true);
    setError('');
    track('register_submit', { mode: 'classic' });
    try {
      // Task #66 — the inline pre-login chatbot (legacy step 2) is retired.
      // The full-screen post-login `/onboarding/chat` page is now the single
      // arbiter of role assignment, gated by `onboarding_progress.flow='chat'`
      // and unlocked by `/api/profiling/save` (auth-bound). Register sends
      // the verification email immediately and jumps straight to the
      // "Check Your Email" step; the chatbot runs after the user logs in.
      const res = await api.register({ ...form, turnstileToken, ref_code: registrationRef(window.location.search) || undefined, role: laneRole, product: productIntent || undefined });
      // Task #2 — funnel: email_sent:false is the audit's silent-drop-off
      // signal (provider outage / misconfig) — alert threshold documented in
      // documentation/architecture/ANALYTICS_FUNNEL.md.
      track('register_success', { mode: 'classic', email_sent: res?.email_sent !== false });
      setEmailWarning(res?.email_sent === false);
      if (res?.verification_url) setVerificationUrl(res.verification_url);
      setEmailMode('classic');
      setStep(3);
    } catch (e) {
      setError(e.message);
      resetTurnstileWidget();
    }
    setLoading(false);
  };

  const resendEmail = async () => {
    if (resendCooldown > 0) return;
    setLoading(true);
    setError('');
    track('register_resend_click', { mode: emailMode });
    try {
      if (emailMode === 'magic') {
        // Task #10 — resend the magic sign-in link (server rate-limits
        // 3/15min per email; surface its error message if we hit the cap).
        await api.magicStart(form.email.trim(), { purpose: linkPurpose });
      } else {
        const res = await api.resendVerification({ email: form.email });
        if (res?.verification_url) {
          setVerificationUrl(res.verification_url);
          setEmailWarning(true);
        }
      }
      setResendCooldown(60);
    } catch (e) { setError(e.message); }
    setLoading(false);
  };

  return (
    <AuthShell platformNote="Create your account" backgroundSrc="/auth/login-background.webp"
      top={forLab && role.step === 'form' ? (
        <Suspense fallback={<div className="h-[142px] sm:h-[184px] rounded-[15px] border border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900" aria-hidden="true" />}>
          <RegisterStageStrip stage={step === 1 ? 1 : 2} next={nextPath} />
        </Suspense>
      ) : null}>
      <AuthCard>
        <div className="flex items-center justify-center mb-6">
          <AxalLogo size="lg" />
        </div>

        {/* Task #11 — 2-step progress bar (details → check your email).
            Steps 2 (inline chatbot) and 4 (mandatory TOTP enrolment) are
            gone: the chatbot runs post-login at /onboarding/chat, and
            authenticator setup is now optional (verify page / Settings). */}
        <div className="flex gap-2 mb-6">
          {[1, 3].map(n => (
            <div key={n} className={`flex-1 h-1 rounded-full ${step >= n ? 'bg-violet-600' : 'bg-gray-300'}`} />
          ))}
        </div>

          {step === 1 && role.step === 'question' && (
            <RoleQuestion preselect={role.preselect} remembered={role.remembered} focusChoice={role.focusTarget === 'choice'}
              onFocused={role.clearFocus} onContinue={role.choose} LinkComponent={Link} titleRef={headingRef}
              signInHref={nextPath ? `/login?next=${encodeURIComponent(nextPath)}` : '/login'} />
          )}

          {step === 1 && role.step === 'form' && (
            <>
              {/* D8676: the role this sign-up is for, with Change role, above the heading on every form. */}
              <RoleChip lane={lane} onChange={role.changeRole} />
              {role.announcement && (
                <p role="status" className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 mb-2" data-testid="register-role-changed">{role.announcement}</p>
              )}
              <h1 ref={headingRef} tabIndex={-1} className="text-xl font-bold text-gray-900 mb-1 focus:outline-none" data-testid="register-title">{heading.title}</h1>
              {/* D6989 (#6989): the programme this sign-up is for, one line. */}
              {forLab && <p className="text-sm font-semibold text-gray-800 mb-1" data-testid="register-programme">{SPINOUT_LAB_SIGNUP.context}</p>}
              {/* D8676: one short line; the long lane copy and the steps are in "What happens after you sign up". */}
              <p className="text-sm text-gray-600 mb-3" data-testid="register-short">{LANE_SHORT[lane] || FORM_SHORT}</p>
              {destination && (
                <p className="text-sm text-gray-700 mb-4" data-testid="register-destination">
                  {`Create an account to continue to ${destination.name}. ${destination.what} ${destination.who} Once your account is set up, you return there.`}
                </p>
              )}

              <RegistrationPlanBlock intent={planIntent} lane={lane} onSelection={setSelection} showSteps={false} />

              {refCode && (
                <div className="bg-violet-50 border border-violet-300 rounded-lg px-3 py-2 mb-4 text-xs text-violet-700">
                  Joining via referral code <span className="font-mono font-bold">{refCode}</span>
                </div>
              )}

              {error && <div id="register-error" role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2 mb-4">{error}</div>}

              {/* Task #10 — real <form> so Enter submits (audit fix 12);
                  inputs get autocomplete/inputmode and ≥16px mobile font
                  (fix 13, prevents iOS focus zoom). */}
              <form noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); registerWithMagic(); }}>
                <div>
                  <label htmlFor="register-name" className="text-xs text-gray-600 block mb-1">Full Name</label>
                  <input id="register-name" type="text" aria-invalid={error && errorField === 'name' ? true : undefined} aria-describedby={error ? 'register-error' : undefined} value={form.name} onChange={e => { markFormStart(); setForm(f => ({ ...f, name: e.target.value })); }}
                    placeholder="John Smith" autoComplete="name"
                    className="w-full bg-gray-50 border border-gray-300 rounded-lg px-4 py-2.5 text-base sm:text-sm text-gray-900 placeholder-gray-500 focus:border-violet-500 focus:outline-none" />
                </div>
                <div>
                  <label htmlFor="register-email" className="text-xs text-gray-600 block mb-1">Email</label>
                  <input id="register-email" type="email" aria-invalid={error && errorField === 'email' ? true : undefined} aria-describedby={error ? 'register-error' : undefined} value={form.email} onChange={e => { markFormStart(); setForm(f => ({ ...f, email: e.target.value })); }}
                    placeholder="john@company.com" autoComplete="email" inputMode="email"
                    className="w-full bg-gray-50 border border-gray-300 rounded-lg px-4 py-2.5 text-base sm:text-sm text-gray-900 placeholder-gray-500 focus:border-violet-500 focus:outline-none" />
                </div>
                {TURNSTILE_SITE_KEY && (
                  <div ref={turnstileRef} className="flex justify-center" />
                )}
                {/* Task #10 — fail-visible fallback: explain a dead Turnstile
                    instead of a silently disabled CTA. The sign-in link still
                    works (server rate-limits it independently). */}
                {TURNSTILE_SITE_KEY && turnstileFailed && (
                  <div className="text-xs text-amber-800 bg-amber-50 border border-amber-300 rounded-lg px-3 py-2">
                    Human verification couldn't load — usually an ad blocker or strict network.
                    You can still continue with the emailed link below.
                  </div>
                )}
                <button type="submit" disabled={loading || (TURNSTILE_SITE_KEY && !turnstileToken && !turnstileFailed)}
                  className="w-full bg-violet-600 hover:bg-violet-700 disabled:opacity-50 rounded-lg py-2.5 text-sm font-medium text-white transition-colors flex items-center justify-center gap-2">
                  <Mail size={14} /> {loading ? REGISTER_ACTIONS.sending : REGISTER_ACTIONS.submit}
                </button>
                {/* Task #10 — audit's exact trust line (fix 15). */}
                <p className="text-[10px] text-gray-500 text-center leading-relaxed">
                  By continuing you agree to our <Link to="/terms" className="underline hover:text-gray-700">Terms</Link> and{' '}
                  <Link to="/privacy" className="underline hover:text-gray-700">Privacy Policy</Link>. We'll only email you about your account.
                </p>
                <p className="text-xs text-gray-500 text-center">
                  Prefer an authenticator app from day one?{' '}
                  <button type="button" onClick={register} disabled={loading}
                    className="text-violet-600 hover:underline font-medium disabled:opacity-50">
                    Verify by email and set one up
                  </button>
                </p>

                {/* Task #51 — Optional "Continue with Google" sign-up. Skips
                    the email-verification and TOTP-enrolment steps (steps 3-4)
                    because Google has already verified the email; the user
                    can still enrol TOTP from Settings → Security afterwards
                    and is gently reminded to do so when they hit a step-up
                    surface. */}
                <>
                    <div className="flex items-center gap-3 my-1">
                      <div className="flex-1 h-px bg-gray-200" />
                      <span className="text-[10px] uppercase tracking-wider text-gray-500">or</span>
                      <div className="flex-1 h-px bg-gray-200" />
                    </div>
                    <button
                      type="button"
                      onClick={continueWithGoogle}
                      disabled={googleBusy}
                      className="w-full bg-white hover:bg-gray-50 border border-gray-300 disabled:opacity-50 rounded-lg py-2.5 text-sm font-medium text-gray-700 flex items-center justify-center gap-2"
                    >
                      <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true">
                        <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3c-1.6 4.7-6.1 8-11.3 8-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
                        <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 16 19 13 24 13c3.1 0 5.8 1.2 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.6 8.3 6.3 14.7z" />
                        <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2c-2 1.4-4.5 2.4-7.2 2.4-5.2 0-9.6-3.3-11.2-8l-6.6 5.1C9.6 39.6 16.2 44 24 44z" />
                        <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.3-2.3 4.3-4.2 5.6l6.2 5.2c-.4.4 6.7-4.9 6.7-14.8 0-1.3-.1-2.4-.4-3.5z" />
                      </svg>
                      {googleBusy ? 'Redirecting…' : 'Continue with Google — fastest'}
                    </button>
                    <p className="text-[10px] text-gray-500 text-center">
                      We'll create your account from your Google profile. You can enrol an authenticator later from Settings.
                    </p>
                </>
              </form>

              {/* D8676 (RGR-06): the LP form always offers the investor account. */}
              {lane === 'lp' && (
                <p className="flex items-start gap-2 text-xs text-gray-700 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 mt-4" data-testid="register-lp-alternative">
                  <Info size={14} className="shrink-0 mt-0.5 text-gray-500" aria-hidden="true" />
                  <span>{ROLE_QUESTION.lpAlternative}{' '}
                    <button type="button" onClick={() => role.choose('investor')} className="font-medium text-violet-700 hover:underline">{ROLE_QUESTION.lpAlternativeAction}</button>
                  </span>
                </p>
              )}

              {/* D8676 (RGR-02): verification, review, agreement and optional payment, explained once, below the actions. */}
              <details className="group mt-4 rounded-lg border border-gray-200 bg-white" data-testid="register-next-steps">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-left">
                  <span>
                    <b className="block text-sm text-gray-900">What happens after you sign up</b>
                    <small className="block text-xs text-gray-600">Email, review, agreement. Free to create; paid plans are optional.</small>
                  </span>
                  <ChevronDown size={16} className="shrink-0 text-gray-500 transition-transform group-open:rotate-180" aria-hidden="true" />
                </summary>
                <div className="border-t border-gray-200 px-3 pt-3 pb-1">
                  {/* Task #10 — audit's exact subhead copy (fix 10). */}
                  <p className="text-sm text-gray-600 mb-2">{heading.desc}</p>
                  {/* #4578: the steps after this page, so "create an account" is not read as membership. */}
                  {/* D6989: applying to the Lab, the same steps as labelled stages, in the order the code allows. */}
                  {forLab ? (
                    <ol className="text-xs text-gray-600 mb-3 list-decimal pl-5 space-y-0.5" aria-label="How applying works" data-testid="register-lab-stages">
                      {SPINOUT_LAB_SIGNUP.stages.map((s) => <li key={s}>{s}</li>)}
                    </ol>
                  ) : (
                    <p className="text-xs text-gray-500 mb-3" data-testid="register-membership-steps">{MEMBERSHIP_STEPS}</p>
                  )}
                  <RegistrationSteps selection={planIntent ? selection : null} lane={lane} />
                  <p className="text-xs text-gray-500 mb-2">No dates are promised: each step starts when the one before it is done.</p>
                </div>
              </details>

              <p className="text-xs text-gray-600 text-center mt-4">
                Already have an account? <Link to={nextPath ? `/login?next=${encodeURIComponent(nextPath)}` : '/login'} className="text-violet-600 hover:underline font-medium">Sign in</Link>
              </p>
            </>
          )}

          {step === 3 && (
            <>
              <div className="flex items-center justify-center w-16 h-16 bg-violet-100 rounded-full mx-auto mb-6">
                <Mail size={28} className="text-violet-600" />
              </div>
              <h2 className="text-xl font-bold text-gray-900 mb-1 text-center">
                {emailWarning ? 'Verify Your Email' : 'Check Your Email'}
              </h2>
              <p className="text-sm text-gray-600 mb-3 text-center">
                {emailWarning
                  ? 'Email delivery is not configured. Use the link below to verify:'
                  : emailMode === 'magic'
                    ? (linkPurpose === 'signin' ? REGISTER_ACTIONS.sentSignin : REGISTER_ACTIONS.sentSignup)
                    : `We've sent a verification link to`}
              </p>
              {!emailWarning && (
                <div className="bg-gray-50 rounded-lg px-4 py-3 mb-6 text-center">
                  <span className="text-sm font-medium text-gray-900">{form.email}</span>
                </div>
              )}

              {error && <div id="register-error" role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2 mb-4">{error}</div>}

              {emailWarning && verificationUrl ? (
                <div className="mb-5">
                  <a
                    href={verificationUrl}
                    className="block w-full text-center bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold rounded-lg py-3 transition-colors mb-3"
                  >
                    Click Here to Verify Your Email
                  </a>
                  <div className="bg-gray-50 border border-gray-200 rounded-lg p-3">
                    <p className="text-[10px] text-gray-500 mb-1 uppercase font-medium">Or copy this verification link:</p>
                    <div className="flex items-center gap-2">
                      <p className="text-xs text-violet-600 break-all flex-1">{verificationUrl}</p>
                      <button
                        onClick={() => { navigator.clipboard.writeText(verificationUrl); setCopiedLink(true); setTimeout(() => setCopiedLink(false), 2000); }}
                        className="shrink-0 text-gray-500 hover:text-gray-800 p-1"
                      >
                        {copiedLink ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
                      </button>
                    </div>
                  </div>
                  <p className="text-[11px] text-gray-400 text-center mt-2">This link expires in 24 hours.</p>
                </div>
              ) : !emailWarning && (
                <div className="flex items-start gap-2 bg-violet-50 border border-violet-300 rounded-lg p-3 mb-4">
                  <Mail size={16} className="text-violet-600 shrink-0 mt-0.5" />
                  <p className="text-xs text-violet-700">
                    {emailMode === 'magic'
                      ? "Tap the link in the email and you're signed in — no password or authenticator needed. The link expires in 15 minutes and works once."
                      : 'Click the link in the email to verify your address and continue setting up your authenticator. The link expires in 24 hours.'}
                  </p>
                </div>
              )}

              {/* Task #10 — audit's exact spam hint + inbox deep links. */}
              {!emailWarning && (
                <div className="mb-6">
                  <p className="text-[11px] text-gray-500 text-center mb-2">
                    It can take a minute. Check spam for mail from <strong>support@axal.vc</strong>.
                  </p>
                  <div className="flex gap-2">
                    <a href="https://mail.google.com" target="_blank" rel="noopener noreferrer"
                      className="flex-1 text-center text-xs font-medium text-gray-700 bg-white border border-gray-300 hover:bg-gray-50 rounded-md py-1.5 transition-colors">
                      Open Gmail
                    </a>
                    <a href="https://outlook.live.com/mail" target="_blank" rel="noopener noreferrer"
                      className="flex-1 text-center text-xs font-medium text-gray-700 bg-white border border-gray-300 hover:bg-gray-50 rounded-md py-1.5 transition-colors">
                      Open Outlook
                    </a>
                  </div>
                </div>
              )}

              <div className="space-y-3">
                <button onClick={resendEmail} disabled={loading || resendCooldown > 0}
                  className="w-full bg-white border border-gray-300 hover:bg-gray-50 disabled:opacity-50 rounded-lg py-2.5 text-sm font-medium text-gray-700 flex items-center justify-center gap-2 transition-colors">
                  <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                  {resendCooldown > 0 ? `Resend available in ${resendCooldown}s` : loading ? 'Sending...' : emailMode === 'magic' ? (linkPurpose === 'signin' ? REGISTER_ACTIONS.resendSignin : REGISTER_ACTIONS.resendSignup) : 'Resend Verification Email'}
                </button>
                <button onClick={() => { setStep(1); setError(''); setVerificationUrl(''); setEmailWarning(false); }}
                  className="w-full text-sm text-gray-500 hover:text-gray-700 py-1 transition-colors">
                  Use a different email
                </button>
              </div>
            </>
          )}

      </AuthCard>
    </AuthShell>
  );
}
