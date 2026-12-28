import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, CheckCircle2, Loader2, ArrowRight, FileSignature, MailCheck, MessageSquare } from 'lucide-react';
import { useEscapeClose } from './useEscapeClose';
import { api } from '../lib/api';
import { asksForFeedback, offersDealPack } from '../lib/shareDeckAudience';
import { loadTurnstile } from '../lib/turnstile';

// D691 — the share signup requires a Turnstile token, as /register does: the
// Worker refuses a missing or failed one with 403, so the widget is drawn here
// and its token sent with the form. Same site key and loader as RegisterPage.
// Guarded as PublicJobDetailPage's is: under `node --test` import.meta.env is
// undefined, and share_deck_cta_audience.test.mjs imports this module.
const TURNSTILE_SITE_KEY = (import.meta.env && import.meta.env.VITE_TURNSTILE_SITE_KEY) || '';

const STEPS = { LOADING: 'loading', SIGNUP: 'signup', CHECK_EMAIL: 'check_email', NDA: 'nda', POST_NDA: 'post_nda', DONE: 'done' };

export default function ShareViewerSignupModal({
  category, shareToken, deckId, viewId, projectId, projectName, methodId, onClose,
  slides,
}) {
  useEscapeClose(onClose);
  const [step, setStep] = useState(STEPS.LOADING);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [requiresLogin, setRequiresLogin] = useState(false);
  const [form, setForm] = useState({
    email: '', name: '', role: asksForFeedback(category) ? 'partner' : 'investor',
  });
  const [user, setUser] = useState(null);
  const [resent, setResent] = useState(false);
  // Which email the link comes in: a new account's, or an existing one's.
  const [linkPurpose, setLinkPurpose] = useState('signup');

  // A viewer who is signed in, such as one back from the emailed link, starts
  // at the NDA. When that cannot be read the signup form is drawn: an existing
  // account is told to sign in there.
  useEffect(() => {
    let live = true;
    (async () => {
      let viewer = null;
      try { viewer = (await api.deckShareContext(shareToken))?.viewer || null; } catch { /* drawn as signed out */ }
      if (!live) return;
      if (viewer) setUser(viewer);
      setStep(viewer ? STEPS.NDA : STEPS.SIGNUP);
    })();
    return () => { live = false; };
  }, [shareToken]);
  const [ndaDoc, setNdaDoc] = useState(null);
  const [dealPack, setDealPack] = useState([]);
  const [feedback, setFeedback] = useState({
    overall_note: '', problem_fit: '', willingness_to_pay: '', contact: '',
    slide_reactions: {},
  });

  function setSlideReaction(idx, value) {
    setFeedback((prev) => {
      const next = { ...(prev.slide_reactions || {}) };
      if (next[idx] === value) delete next[idx];
      else next[idx] = value;
      return { ...prev, slide_reactions: next };
    });
  }
  const REACTION_OPTS = [
    { key: 'like', label: '👍 Like' },
    { key: 'confused', label: '❓ Confused' },
    { key: 'want_more', label: '💡 Want more' },
  ];
  const [dealForm] = useState({
    check_size: '', valuation_cap: '', discount: '',
  });

  const [turnstileToken, setTurnstileToken] = useState('');
  // Fail-visible, as RegisterPage: true once the bounded poll (~10s) gives up,
  // so the viewer is told why Continue stays disabled instead of waiting.
  const [turnstileFailed, setTurnstileFailed] = useState(false);
  const turnstileRef = useRef(null);
  const turnstileWidgetId = useRef(null);

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || !turnstileRef.current || step !== STEPS.SIGNUP) return undefined;
    loadTurnstile().catch(() => {});
    let interval = null;
    function renderTurnstile() {
      if (turnstileWidgetId.current !== null) {
        try { window.turnstile.remove(turnstileWidgetId.current); } catch { /* already gone */ }
      }
      turnstileWidgetId.current = window.turnstile.render(turnstileRef.current, {
        sitekey: TURNSTILE_SITE_KEY,
        callback: (token) => { setTurnstileToken(token); setTurnstileFailed(false); },
        'expired-callback': () => setTurnstileToken(''),
        theme: 'auto',
      });
    }
    if (typeof window.turnstile === 'undefined') {
      let attempts = 0;
      interval = setInterval(() => {
        attempts += 1;
        if (typeof window.turnstile !== 'undefined' && turnstileRef.current) {
          clearInterval(interval);
          renderTurnstile();
        } else if (attempts >= 50) {
          clearInterval(interval);
          setTurnstileFailed(true);
        }
      }, 200);
    } else {
      renderTurnstile();
    }
    return () => {
      if (interval) clearInterval(interval);
      if (turnstileWidgetId.current !== null) {
        try { window.turnstile.remove(turnstileWidgetId.current); } catch { /* already gone */ }
        turnstileWidgetId.current = null;
      }
    };
  }, [step]);

  // A Turnstile token is single-use, so a refused submit needs a fresh one.
  function resetTurnstileWidget() {
    if (TURNSTILE_SITE_KEY && turnstileWidgetId.current !== null) {
      try { window.turnstile.reset(turnstileWidgetId.current); } catch { /* widget gone */ }
      setTurnstileToken('');
    }
  }

  async function submitSignup(e) {
    e.preventDefault();
    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setError(turnstileFailed
        ? 'Human verification could not load, so the account cannot be created here. Allow challenges.cloudflare.com or try another network, then reload.'
        : 'Please complete the verification challenge');
      return;
    }
    setError(null); setRequiresLogin(false); setBusy(true);
    try {
      await api.deckShareSignup(shareToken, {
        email: form.email, name: form.name, role: form.role, view_id: viewId, turnstileToken,
      });
      // The account signs in through the emailed link; this page then carries on (below).
      await sendLink('signup');
    } catch (err) {
      // 409 from the worker when the email already maps to an existing
      // account — we never auto-log-in across emails, so surface a
      // "Sign in" path instead. (Closes the takeover vector flagged in
      // code review.)
      if (err?.status === 409 && err?.data?.requires_login) {
        setRequiresLogin(true);
        setError(err.data.message || 'An account already exists for this email. Please sign in to continue.');
      } else {
        setError(err?.message || 'Signup failed');
      }
      resetTurnstileWidget();
    } finally { setBusy(false); }
  }

  // Ask for the emailed link and wait for it. A viewer who already has an account comes here too, such as one who
  // closed this window before opening their first link.
  async function sendLink(purpose) {
    setError(null); setRequiresLogin(false); setResent(false); setBusy(true);
    setLinkPurpose(purpose);
    setStep(STEPS.CHECK_EMAIL);
    try {
      await api.magicStart(form.email.trim(), { purpose });
      return true;
    } catch (err) {
      setError(err?.message || 'The sign-in link could not be sent. Send it again.');
      return false;
    } finally { setBusy(false); }
  }

  // The emailed link signs in this browser, in another tab. This page stays the
  // place to continue: a link that opens once cannot be opened again. It looks
  // when the viewer comes back to it, and when they press Continue.
  const checkSignedIn = useCallback(async (asked) => {
    try {
      const viewer = (await api.deckShareContext(shareToken))?.viewer;
      if (viewer) {
        setError(null); setUser(viewer);
        // Only from a step that waits for sign-in: a late answer never moves a viewer who has gone on.
        setStep((s) => (s === STEPS.CHECK_EMAIL || s === STEPS.SIGNUP ? STEPS.NDA : s));
        return;
      }
      if (asked) setError('You are not signed in yet. Open the link in the email, then come back here.');
    } catch (err) {
      if (asked) setError(err?.message || 'We could not check. Try again.');
    }
  }, [shareToken]);

  useEffect(() => {
    if (step !== STEPS.CHECK_EMAIL && !requiresLogin) return undefined;
    const onFocus = () => { checkSignedIn(false); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [step, requiresLogin, checkSignedIn]);

  async function continueSignedIn() {
    setError(null); setBusy(true);
    await checkSignedIn(true);
    setBusy(false);
  }

  async function resendLink() {
    if (await sendLink(linkPurpose)) setResent(true);
  }

  async function submitNda() {
    if (!user) return;
    setError(null); setBusy(true);
    try {
      const res = await api.deckShareNda(shareToken, {
        view_id: viewId, signed_by: user.name || user.email,
      });
      setNdaDoc(res);
      setStep(STEPS.POST_NDA);
      // Pre-load the deal pack for every category whose CTA offered one.
      // Surface failures so the user sees an actionable error instead of the
      // modal hanging at the "No documents are available. Agreed terms must be recorded first." placeholder.
      //
      // THIS LINE IS WHY #205 EXISTED. It read `=== 'fundraising'` while the
      // CTA promised the deal pack to anything that was not `'commercial'`, so
      // an `'event'` deck fetched nothing, rendered no branch below, and left
      // the viewer on a blank panel AFTER they had signed the NDA.
      if (offersDealPack(category)) {
        try {
          const pack = await api.deckShareDealPack(shareToken, {
            view_id: viewId, ...dealForm,
          });
          setDealPack(pack?.documents || []);
        } catch (err) {
          setError(err?.data?.missing_fields?.length ? `Terms not recorded: ${err.data.missing_fields.join(', ')}. Ask the founder to record the agreed terms.` : err?.message || 'Could not generate deal pack');
        }
      }
    } catch (err) {
      setError(err?.message || 'NDA signing failed');
    } finally { setBusy(false); }
  }

  async function submitFeedback() {
    setError(null); setBusy(true);
    try {
      await api.deckShareFeedback(shareToken, {
        view_id: viewId, ...feedback,
      });
      setStep(STEPS.DONE);
    } catch (err) {
      setError(err?.message || 'Could not save feedback');
    } finally { setBusy(false); }
  }

  async function signDealPack() {
    if (dealPack.length === 0) return;
    setError(null); setBusy(true);
    try {
      const result = await api.deckShareSignDealPack(shareToken, {
        view_id: viewId,
        signed_by: user.name || user.email,
        document_ids: dealPack.map((d) => d.id).filter(Boolean),
      });
      const requested = dealPack.map(d => d.id).filter(Boolean);
      if (requested.some(id => !result?.signed_ids?.includes(id))) {
        setError('These documents require completed e-sign envelopes before their signatures can be recorded.');
        return;
      }
      setStep(STEPS.DONE);
    } catch (err) {
      setError(err?.message || 'Could not record signature');
    } finally { setBusy(false); }
  }

  // Portal to <body> so the overlay escapes any CSS-transformed ancestor
  // (the deck stage is rendered inside a `scale()` container — a plain
  // `fixed` child would be positioned/scaled relative to that transform
  // instead of the viewport). Task #23.
  return createPortal(
    <div className="fixed inset-0 z-[100] bg-black/60 flex items-center justify-center p-4 overflow-y-auto" onClick={onClose}>
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-2xl w-full my-8 max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between border-b dark:border-slate-700 px-6 py-4 sticky top-0 bg-white dark:bg-slate-900 z-10">
          <div>
            <h2 className="text-lg font-semibold text-gray-900 dark:text-slate-100">
              {(step === STEPS.LOADING || step === STEPS.SIGNUP) && 'Join the Axal VC network'}
              {step === STEPS.CHECK_EMAIL && 'Check your email'}
              {step === STEPS.NDA && 'Review and accept the NDA'}
              {step === STEPS.POST_NDA && asksForFeedback(category) && 'Share your feedback'}
              {step === STEPS.POST_NDA && offersDealPack(category) && 'Review the deal pack'}
              {step === STEPS.DONE && 'All set'}
            </h2>
            {projectName && (
              <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">{projectName}</p>
            )}
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 dark:hover:text-slate-200">
            <X size={20} />
          </button>
        </div>

        <div className="px-6 py-5">
          {error && (
            <div className="mb-4 text-sm text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2 dark:bg-red-900/20 dark:text-red-200 dark:border-red-800">
              {error}
            </div>
          )}

          {step === STEPS.SIGNUP && (
            <form onSubmit={submitSignup} className="space-y-3">
              <p className="text-sm text-gray-600 dark:text-slate-400 mb-2">
                Create your Axal VC account to continue. We'll email you a link to sign in, then you continue here.
              </p>
              <div>
                <label className="block text-xs font-medium text-gray-700 dark:text-slate-300 mb-1">Email</label>
                <input
                  type="email" required value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  className="w-full border dark:border-slate-700 rounded-lg px-3 py-2 text-sm bg-white dark:bg-slate-950"
                  placeholder="you@example.com"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 dark:text-slate-300 mb-1">Full name</label>
                <input
                  type="text" required value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="w-full border dark:border-slate-700 rounded-lg px-3 py-2 text-sm bg-white dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 dark:text-slate-300 mb-1">I am a…</label>
                <select
                  value={form.role}
                  onChange={(e) => setForm({ ...form, role: e.target.value })}
                  className="w-full border dark:border-slate-700 rounded-lg px-3 py-2 text-sm bg-white dark:bg-slate-950"
                >
                  <option value="investor">Investor</option>
                  <option value="partner">Operator / Partner</option>
                  <option value="founder">Founder</option>
                </select>
              </div>
              {TURNSTILE_SITE_KEY && (
                <div ref={turnstileRef} className="flex justify-center" data-testid="share-signup-turnstile" />
              )}
              {TURNSTILE_SITE_KEY && turnstileFailed && (
                <div className="text-xs text-amber-800 bg-amber-50 border border-amber-300 rounded-lg px-3 py-2 dark:text-amber-200 dark:bg-amber-900/20 dark:border-amber-700">
                  Human verification couldn't load — usually an ad blocker or strict network.
                  Allow challenges.cloudflare.com or try another network, then reload to create your account.
                </div>
              )}
              <button
                type="submit" disabled={busy || (TURNSTILE_SITE_KEY && !turnstileToken)}
                className="w-full mt-2 inline-flex items-center justify-center gap-2 bg-violet-600 hover:bg-violet-700 text-white text-sm font-medium px-4 py-2.5 rounded-lg disabled:opacity-50"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowRight size={14} />}
                {busy ? 'Creating account…' : 'Continue'}
              </button>
              {requiresLogin && (
                <>
                  <button
                    type="button" onClick={() => sendLink('signin')} disabled={busy}
                    className="block w-full min-h-[44px] mt-2 text-center bg-white border border-violet-300 text-violet-700 hover:bg-violet-50 dark:hover:bg-violet-900/30 text-sm font-medium px-4 rounded-lg disabled:opacity-50 dark:bg-gray-900 dark:text-violet-300"
                  >
                    Email me a sign-in link
                  </button>
                  {/* A new tab: this deck link may not open a second time. */}
                  <a
                    href={`/login?email=${encodeURIComponent(form.email.trim())}`} target="_blank" rel="noopener noreferrer"
                    className="flex min-h-[44px] items-center justify-center text-sm text-violet-700 underline dark:text-violet-300"
                  >
                    Sign in another way (opens a new tab)
                  </a>
                </>
              )}
            </form>
          )}

          {step === STEPS.LOADING && (
            <div className="py-6 text-center" role="status">
              <Loader2 className="w-5 h-5 animate-spin mx-auto text-gray-400" />
              <span className="sr-only">Loading</span>
            </div>
          )}

          {step === STEPS.CHECK_EMAIL && (
            <div className="space-y-3" data-testid="share-signup-check-email">
              <p className="text-sm text-gray-700 dark:text-slate-300">
                <MailCheck className="inline w-4 h-4 mr-1" />
                Open the sign-in link we email to <strong className="break-all">{form.email.trim()}</strong> in this browser, then come back to this page to continue. The link works for 15 minutes. Keep this page open: some deck links open only once.
              </p>
              {resent && <p className="text-sm text-gray-600 dark:text-slate-400" role="status">We sent a new link. The earlier one no longer works.</p>}
              <div className="flex flex-wrap gap-2">
              <button
                type="button" onClick={continueSignedIn} disabled={busy}
                className="inline-flex min-h-[44px] items-center gap-2 bg-violet-600 hover:bg-violet-700 text-white text-sm font-medium px-4 rounded-lg disabled:opacity-50"
              >
                I&apos;ve signed in, continue
              </button>
              <button
                type="button" onClick={resendLink} disabled={busy}
                className="inline-flex min-h-[44px] items-center gap-2 border border-gray-300 dark:border-slate-700 text-gray-700 dark:text-slate-200 text-sm font-medium px-4 rounded-lg disabled:opacity-50"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                Send the link again
              </button>
              </div>
            </div>
          )}

          {step === STEPS.NDA && (
            <div className="space-y-4">
              <p className="text-sm text-gray-600 dark:text-slate-400">
                Welcome, {user?.name}. Review and accept the startup NDA before proceeding.
              </p>
              <div className="border dark:border-slate-700 rounded-lg p-4 bg-gray-50 dark:bg-slate-950 text-xs leading-relaxed max-h-64 overflow-y-auto">
                <p className="font-semibold mb-2">{projectName || 'Startup'} — Non-Disclosure Agreement</p>
                <p className="text-gray-600 dark:text-slate-400">
                  You agree to keep all information disclosed in this deck and any subsequent
                  materials confidential under the standard Axal VC investor NDA.
                  This acceptance does not grant data-room access; a separate founder grant and the data room NDA checks still apply.
                </p>
              </div>
              <button
                onClick={submitNda} disabled={busy}
                className="w-full inline-flex items-center justify-center gap-2 bg-violet-600 hover:bg-violet-700 text-white text-sm font-medium px-4 py-2.5 rounded-lg disabled:opacity-50"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileSignature size={14} />}
                {busy ? 'Recording acceptance…' : 'I agree — record acceptance'}
              </button>
            </div>
          )}

          {ndaDoc && step === STEPS.POST_NDA && <p className="mb-3 text-xs text-gray-600 dark:text-slate-400">NDA acceptance recorded. This does not grant data-room access; a separate founder grant and the data room NDA checks still apply.</p>}
          {step === STEPS.POST_NDA && asksForFeedback(category) && (
            <div className="space-y-3">
              <p className="text-sm text-gray-600 dark:text-slate-400">
                <MessageSquare className="inline w-4 h-4 mr-1" />
                Quick structured feedback for the team.
              </p>
              {Array.isArray(slides) && slides.length > 0 && (
                <div>
                  <label className="block text-xs font-medium text-gray-700 dark:text-slate-300 mb-1">
                    Per-slide reactions <span className="text-gray-400 font-normal">(optional)</span>
                  </label>
                  <div className="border dark:border-slate-700 rounded-lg divide-y dark:divide-slate-700 max-h-56 overflow-y-auto">
                    {slides.map((s) => {
                      const cur = feedback.slide_reactions?.[s.index];
                      return (
                        <div key={s.index} className="flex items-center gap-2 px-3 py-2 text-xs">
                          <span className="flex-1 truncate text-gray-700 dark:text-slate-300">
                            <span className="text-gray-400 mr-1.5">{s.index + 1}.</span>{s.title}
                          </span>
                          <div className="flex gap-1 shrink-0">
                            {REACTION_OPTS.map((opt) => (
                              <button
                                key={opt.key}
                                type="button"
                                onClick={() => setSlideReaction(s.index, opt.key)}
                                className={`px-2 py-1 rounded border text-[11px] ${cur === opt.key
                                  ? 'bg-emerald-600 text-white border-emerald-600'
                                  : 'bg-white dark:bg-slate-950 dark:border-slate-700 hover:bg-gray-50 dark:hover:bg-slate-800'}`}
                              >{opt.label}</button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-gray-700 dark:text-slate-300 mb-1">Problem fit</label>
                <div className="flex gap-2">
                  {['strong', 'mild', 'none'].map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => setFeedback({ ...feedback, problem_fit: v })}
                      className={`flex-1 px-3 py-1.5 text-xs rounded border ${feedback.problem_fit === v
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-white dark:bg-slate-950 dark:border-slate-700'}`}
                    >{v}</button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 dark:text-slate-300 mb-1">Willingness to pay</label>
                <input
                  type="text" value={feedback.willingness_to_pay}
                  onChange={(e) => setFeedback({ ...feedback, willingness_to_pay: e.target.value })}
                  className="w-full border dark:border-slate-700 rounded-lg px-3 py-2 text-sm bg-white dark:bg-slate-950"
                  placeholder="$200/seat/mo, $5k/yr, …"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 dark:text-slate-300 mb-1">Anything else?</label>
                <textarea
                  rows={4} value={feedback.overall_note}
                  onChange={(e) => setFeedback({ ...feedback, overall_note: e.target.value })}
                  className="w-full border dark:border-slate-700 rounded-lg px-3 py-2 text-sm bg-white dark:bg-slate-950"
                  placeholder="What resonated, what didn't, what's missing?"
                />
              </div>
              <button
                onClick={submitFeedback} disabled={busy}
                className="w-full inline-flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium px-4 py-2.5 rounded-lg disabled:opacity-50"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 size={14} />}
                {busy ? 'Saving…' : 'Send feedback'}
              </button>
            </div>
          )}

          {step === STEPS.POST_NDA && offersDealPack(category) && (
            <div className="space-y-3">
              <p className="text-sm text-gray-600 dark:text-slate-400">
                Deal pack for {projectName || 'this startup'}. Documents require recorded terms and completed e-sign envelopes.
              </p>
              {dealPack.length === 0 && (
                <p className="text-xs text-gray-500">No documents are available. Agreed terms must be recorded first.</p>
              )}
              {dealPack.map((d) => (
                <details key={d.id} className="border dark:border-slate-700 rounded-lg">
                  <summary className="px-3 py-2 text-sm font-medium cursor-pointer">{d.title}</summary>
                  <pre className="px-3 py-2 text-[11px] whitespace-pre-wrap font-mono bg-gray-50 dark:bg-slate-950 max-h-60 overflow-y-auto">{d.content}</pre>
                </details>
              ))}
              <button
                onClick={signDealPack} disabled={busy || dealPack.length === 0}
                className="w-full inline-flex items-center justify-center gap-2 bg-violet-600 hover:bg-violet-700 text-white text-sm font-medium px-4 py-2.5 rounded-lg disabled:opacity-50"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileSignature size={14} />}
                {busy ? 'Checking signatures…' : 'Record completed e-signatures'}
              </button>
            </div>
          )}

          {step === STEPS.DONE && (
            <div className="text-center py-6">
              <CheckCircle2 className="w-12 h-12 text-emerald-500 mx-auto mb-3" />
              <p className="text-base font-semibold text-gray-900 dark:text-slate-100">Thank you</p>
              <p className="text-sm text-gray-500 dark:text-slate-400 mt-1">
                {asksForFeedback(category)
                  ? 'Your feedback has been delivered to the founders.'
                  : 'Completed signatures are recorded.'}
              </p>
              <button
                onClick={onClose}
                className="mt-4 inline-flex items-center gap-2 text-sm text-violet-600 hover:text-violet-800"
              >Close</button>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
