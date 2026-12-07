import React, { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import SitePage from '../../components/site/SitePage';
import { Eyebrow } from '../../components/site/SiteBlocks';
import { newsletterApi } from '../../lib/api/newsletter';
import { useTurnstile } from '../../lib/useTurnstile';
import VerificationUnavailable from '../../components/VerificationUnavailable';
import {
  FRESH_LINK_ACTION, FRESH_SENT_NOTE, FRESH_SENT_TITLE, NO_LINK_TITLE,
  checkView, confirmView, confirmedTitle, freshLinkError, looksLikeEmail,
} from './newsletterModel';
import '../../components/site/newsletter.css';

/**
 * D7014 part 2 (#7014), WEB-05 of the Public Site · Firm, Team and Contact
 * canvas (D6982): "Email me a fresh link →" on a confirm or preferences page
 * opened without a valid link. It posts `newsletterApi.freshLink` (Worker
 * route `routes/newsletter_fresh_link.ts`, D7014) with a Turnstile token and
 * the honeypot. Idle, Sending (field and button off), Sent and Failed (the
 * address stays, Try again). Sent is the same fixed words whatever the route
 * answers, so the page never says whether the address is on the list.
 */
export function FreshLinkForm({ turnstileOptions }) {
  const [email, setEmail] = useState('');
  const [hp, setHp] = useState('');
  const [status, setStatus] = useState({ state: 'idle', error: '' });
  const turnstile = useTurnstile(status.state !== 'sent', turnstileOptions);
  const fail = (error) => setStatus({ state: 'error', error });

  async function submit(e) {
    e.preventDefault();
    if (!looksLikeEmail(email)) { fail('Enter a valid email address.'); return; }
    // D9176: never ask for a challenge the page could not show.
    if (turnstile.required && !turnstile.token) { if (!turnstile.failed) fail('Complete the verification challenge.'); return; }
    setStatus({ state: 'sending', error: '' });
    try {
      await newsletterApi.freshLink({ email: email.trim(), turnstileToken: turnstile.token, hp });
      setStatus({ state: 'sent', error: '' });
      setEmail('');
    } catch (err) {
      fail(freshLinkError(err));
      if (turnstile.required) turnstile.reset();
    }
  }

  if (status.state === 'sent') {
    return (
      <div className="ax-nl-fresh-sent" role="status" data-testid="nl-fresh-sent">
        <span className="ax-nl-fresh-tick" aria-hidden="true">✓</span>
        <div>
          <p className="ax-nl-fresh-t">{FRESH_SENT_TITLE}</p>
          <p className="ax-nl-fresh-d">{FRESH_SENT_NOTE}</p>
          <button type="button" className="ax-link ax-nl-fresh-again" onClick={() => setStatus({ state: 'idle', error: '' })}>
            Use another email
          </button>
        </div>
      </div>
    );
  }

  const sending = status.state === 'sending';
  return (
    <form className="ax-nl-fresh" onSubmit={submit} noValidate data-testid="nl-fresh-form">
      <div className="ax-nl-fresh-f">
        <label htmlFor="ax-nl-fresh-email">Email</label>
        <input
          id="ax-nl-fresh-email"
          className="ax-nl-input"
          type="email"
          inputMode="email"
          autoComplete="email"
          maxLength={254}
          placeholder="you@company.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={sending}
        />
      </div>
      {/* Honeypot: hidden from people; a bot fills every field. */}
      <input type="text" name="hp" value={hp} onChange={(e) => setHp(e.target.value)}
        tabIndex={-1} autoComplete="off" aria-hidden="true" className="ax-nl-hp" />
      {turnstile.required && <div ref={turnstile.ref} className="ax-nl-turnstile" />}
      {turnstile.failed && <VerificationUnavailable id="ax-nl-fresh-verify" what="the address you want a link for" subject="Newsletter link" />}
      {status.state === 'error' && <p className="ax-nl-error" role="alert">{status.error}</p>}
      <button type="submit" className="ax-btn ax-btn-lg ax-btn-primary ax-nl-fresh-send" disabled={sending || turnstile.failed}
        aria-describedby={turnstile.failed ? 'ax-nl-fresh-verify' : undefined}>
        {sending ? 'Sending…' : status.state === 'error' ? 'Try again' : FRESH_LINK_ACTION}
      </button>
    </form>
  );
}

/** WEB-05: the page a confirm or preferences link opens when it is missing, used, forged or expired. */
export function NoLinkView({ turnstileOptions }) {
  return (
    <div data-testid="nl-no-link">
      <h1 className="ax-nl-h1">{NO_LINK_TITLE}</h1>
      <FreshLinkForm turnstileOptions={turnstileOptions} />
    </div>
  );
}

/**
 * `/newsletter/confirm?token=` — D813 (#2259), board W2.
 *
 * OPENING THE LINK CONFIRMS NOTHING. Mail scanners open every link in a
 * message, so since S1's review of D810 only `POST /api/newsletter/confirm`
 * confirms. The page checks the link with the `GET`, which changes nothing,
 * and the person confirms with the button, which sends the `POST` once.
 *
 * "You're subscribed to [n] newsletters" and the list come from the POST's
 * `topics` (their labels); an answer without them reads "You're subscribed."
 * and no count is invented.
 *
 * D7014 part 2: a missing, used, forged or expired link shows WEB-05's
 * `NoLinkView` with the fresh-link form, in place of "Subscribe again".
 */
export function ConfirmView({ view, onConfirm, onRetry, turnstileOptions }) {
  if (view.state === 'loading') return <p className="ax-nl-lede" role="status">Checking your link…</p>;
  if (view.state === 'ready' || view.state === 'confirming') {
    return (
      <div data-testid="nl-confirm-ready">
        <h1 className="ax-nl-h1">Confirm your subscription.</h1>
        <p className="ax-nl-lede">Press the button to start receiving the newsletters you chose. Nothing is sent until you do.</p>
        <button type="button" className="ax-btn ax-btn-md ax-btn-primary ax-nl-action" onClick={onConfirm} disabled={view.state === 'confirming'}>
          {view.state === 'confirming' ? 'Confirming…' : 'Confirm subscription'}
        </button>
      </div>
    );
  }
  if (view.state === 'confirmed') {
    return (
      <div data-testid="nl-confirmed">
        <h1 className="ax-nl-h1">{confirmedTitle(view.topics)}</h1>
        {view.topics?.length ? (
          <ul className="ax-nl-list">{view.topics.map((t) => <li key={t}>{t}</li>)}</ul>
        ) : (
          <p className="ax-nl-lede">Thank you. A welcome email is on its way, with the link to manage your topics.</p>
        )}
        <p className="ax-nl-fine">Every email has a link to manage your topics or unsubscribe in one click.</p>
      </div>
    );
  }
  // WEB-05: an expired, used or forged link, or none at all.
  if (view.state === 'expired' || view.state === 'invalid') return <NoLinkView turnstileOptions={turnstileOptions} />;
  if (view.state === 'unconfigured') {
    return (
      <div data-testid="nl-confirm-unconfigured">
        <h1 className="ax-nl-h1">Newsletter signups are not open yet.</h1>
        <p className="ax-nl-lede">Nothing was changed. Try this link again later.</p>
      </div>
    );
  }
  return (
    <div data-testid="nl-confirm-error">
      <h1 className="ax-nl-h1">Your subscription could not be confirmed.</h1>
      <p className="ax-nl-lede">We could not reach the server. If you had not confirmed yet, your link has not been used.</p>
      <button type="button" className="ax-btn ax-btn-md ax-btn-primary ax-nl-action" onClick={onRetry}>Try again</button>
    </div>
  );
}

/** The check, the confirm and their state, without the site frame, so a test can mount it. */
export function ConfirmFlow({ turnstileOptions } = {}) {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [view, setView] = useState(() => (token ? { state: 'loading' } : { state: 'invalid' }));
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!token) { setView({ state: 'invalid' }); return undefined; }
    let live = true;
    setView({ state: 'loading' });
    newsletterApi.checkConfirm(token)
      .then((r) => { if (live) setView(checkView(r, null)); })
      .catch((e) => { if (live) setView(checkView(null, e || {})); });
    return () => { live = false; };
  }, [token, attempt]);

  const sent = useRef(false);
  async function confirm() {
    // The token is single use: one POST per press, never two in flight.
    if (sent.current) return;
    sent.current = true;
    setView({ state: 'confirming' });
    try {
      setView(confirmView(await newsletterApi.confirm(token), null));
    } catch (e) {
      setView(confirmView(null, e || {}));
    } finally { sent.current = false; }
  }

  return <ConfirmView view={view} onConfirm={confirm} onRetry={() => setAttempt((n) => n + 1)} turnstileOptions={turnstileOptions} />;
}

export default function NewsletterConfirmPage() {
  return (
    <SitePage title="Confirm your subscription" signup={false}>
      <div className="ax-wrap ax-nl-page">
        <div className="ax-nl-page-in">
          <Eyebrow>Newsletter</Eyebrow>
          <ConfirmFlow />
        </div>
      </div>
    </SitePage>
  );
}
