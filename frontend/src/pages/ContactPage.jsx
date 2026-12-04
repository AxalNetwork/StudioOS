import React, { useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import SitePage from '../components/site/SitePage';
import { Eyebrow } from '../components/site/SiteBlocks';
import { request } from '../lib/api';
import { enquiryProgramKey } from '../lib/siteFirm';
import { PROGRAMS } from '../lib/programGrants';
import { useTurnstile } from '../lib/useTurnstile';
import VerificationUnavailable from '../components/VerificationUnavailable';
import './site/contact.css';

/**
 * `/contact` — built to the Public Site · Firm, Team and Contact canvas
 * (D6982, boards WEB-03, WEB-04 and WEB-06; D7014 part 2, #7014). It replaces
 * the CONTACT view of "Axal VC Website" (D680, #1554).
 *
 * The form posts to the existing `POST /api/contact` (cloudflare-worker/src/
 * routes/contact.ts) through `request()`, with the Turnstile widget and the
 * honeypot it always had. A submission is stored in D1 (`contact_submissions`,
 * migration 448) and emailed to the firm's mailbox for its intent
 * (`CONTACT_MAILBOX`); the page prints no address (owner, 2026-10-12).
 *
 * Owner option A (2026-12-03, #6982): the optional link field is gone, and a
 * page with no topic, or an unknown one, selects General.
 */

/**
 * The eight intents, keyed as `contact.ts`'s CONTACT_INTENTS keys them and in
 * its order (#6987, owner decision Q1 on #6976). Each carries the question
 * WEB-03 draws under the pills for it (the per-topic wording #6987 owned,
 * carried here because WEB-03 draws it).
 */
export const INTENTS = [
  { value: 'lab', label: 'Spin-Out Lab', question: 'What are you building, and what is the hardest open question in it?' },
  { value: 'invest', label: 'Investing / LP', question: 'Tell us who you invest as and what you would like to discuss.' },
  { value: 'advise', label: 'Advising', question: 'What do you advise on, and how much time can you give?' },
  { value: 'licence', label: 'Licence', question: 'Which territory, and which organisation would hold the licence?' },
  { value: 'partners', label: 'Operating Partners', question: 'What services do you offer, and where?' },
  { value: 'directory', label: 'Directory', question: 'Who are you, and what would you like to find in the directory?' },
  { value: 'circle', label: 'Circle', question: 'Which circle would you join or start?' },
  { value: 'general', label: 'General', question: 'How can we help?' },
];

/** Where no `?topic=`, or one that names no pill, lands (WEB-03; #6987). */
export const FALLBACK_INTENT = 'general';

const byValue = (value) => INTENTS.find((i) => i.value === value);

/** The pill selected on arrival: the one `?topic=` names, else General. */
export function initialIntent(topic) {
  return topic && INTENTS.some((i) => i.value === topic) ? topic : FALLBACK_INTENT;
}

/** The question under the pills for an intent (WEB-03). */
export function questionFor(intent) {
  return (byValue(intent) || byValue(FALLBACK_INTENT)).question;
}

/** The pill's label, as the sent line names it. */
export function intentLabel(intent) {
  return (byValue(intent) || byValue(FALLBACK_INTENT)).label;
}

/** WEB-04's sent line: the topic, named. */
export function sentLine(intent) {
  return `Thanks. We have your message about ${intentLabel(intent)}.`;
}

/** WEB-04's failed line, the route's `store_failed` sentence with the entries' promise in it. */
export const FAILED_LINE = 'We could not take your message just now. Your entries are still here. Please try again.';
export const READ_LINE = 'We read every message.';
export const MESSAGE_PLACEHOLDER = 'Answer the question above in a few sentences.';

const REFUSALS = {
  turnstile_failed: 'Verification failed. Please complete the challenge again.',
};

/**
 * A failed send as one plain sentence. A refusal that names its reason (a
 * failed challenge, a field the route turned down) says it; anything else is
 * the canvas's store_failed sentence. Every one says the entries are kept.
 */
export function failureLine(err) {
  const reason = REFUSALS[err?.code]
    || (err?.status >= 400 && err?.status < 500 && err?.status !== 429 && typeof err?.message === 'string' && err.message.trim()) || '';
  if (!reason) return FAILED_LINE;
  return `${reason.replace(/[.\s]*$/, '.')} Your entries are still here.`;
}

/** The body `POST /api/contact` receives. `message` is the message box; there is no link (option A). */
export function contactPayload({ intent, form, turnstileToken, programKey }) {
  const key = intent === 'licence' ? enquiryProgramKey(programKey) : null;
  return {
    ...(key ? { subject: `Studio licence enquiry — ${key}` } : {}),
    intent,
    name: form.name,
    email: form.email,
    company: form.company,
    message: form.about,
    hp: form.hp,
    turnstileToken,
  };
}

const EMPTY = { name: '', email: '', company: '', about: '', hp: '' };

/**
 * WEB-03 / WEB-04: the topic pills as a radio group. Tab lands on the selected
 * pill only; the arrow keys, Home and End move the choice and the focus with
 * it. The selected pill is filled, bold and ticked, so the choice never rests
 * on colour alone.
 */
export function TopicPills({ value, onChange, disabled = false, labelledBy }) {
  const refs = useRef({});
  const move = (e, at) => {
    const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    let next = null;
    if (e.key in keys) next = (at + keys[e.key] + INTENTS.length) % INTENTS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = INTENTS.length - 1;
    if (next === null) return;
    e.preventDefault();
    const to = INTENTS[next].value;
    onChange(to);
    refs.current[to]?.focus?.();
  };
  return (
    <div className="ax-contact-pills" role="radiogroup" aria-labelledby={labelledBy}>
      {INTENTS.map((o, i) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            ref={(n) => { refs.current[o.value] = n; }}
            type="button"
            role="radio"
            aria-checked={on ? 'true' : 'false'}
            tabIndex={on ? 0 : -1}
            className={`ax-contact-pill${on ? ' is-on' : ''}`}
            disabled={disabled}
            data-topic={o.value}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => move(e, i)}
          >
            {on && <span className="ax-contact-pill-tick" aria-hidden="true">✓</span>}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The card: the form, or the sent state in its place. Frame-free, so a test
 * can mount it. `turnstileOptions` ({ siteKey, load }) goes to `useTurnstile`;
 * the route passes none, so the build's key is used.
 */
export function ContactCard({ turnstileOptions } = {}) {
  const [params] = useSearchParams();
  const topic = params.get('topic');

  // The selected pill belongs to the topic it was chosen under: a link that
  // changes `?topic=` in place starts again from that topic.
  const [picked, setPicked] = useState({ topic, value: initialIntent(topic) });
  const intent = picked.topic === topic ? picked.value : initialIntent(topic);
  const programKey = intent === 'licence' ? enquiryProgramKey(params.get('program')) : null;
  const programName = PROGRAMS.find((p) => p.key === programKey)?.name ?? programKey?.replace(/-/g, ' ');
  const setIntent = (value) => setPicked({ topic, value });
  const [form, setForm] = useState(EMPTY);
  const [status, setStatus] = useState({ state: 'idle', error: '', reference: '', intent: '' });
  const update = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  // Cloudflare Turnstile (D9176: `lib/useTurnstile.js`, which also says when the challenge could not load).
  const formVisible = status.state !== 'sent';
  const turnstile = useTurnstile(formVisible, turnstileOptions);
  const turnstileToken = turnstile.token;

  const fail = (error) => setStatus({ state: 'error', error, reference: '', intent: '' });

  const submit = async (e) => {
    e.preventDefault();
    if (turnstile.required && !turnstileToken) {
      // D9176: never ask for a challenge the page could not show; the alert above Send explains it.
      if (!turnstile.failed) fail('Please complete the verification challenge.');
      return;
    }
    setStatus({ state: 'sending', error: '', reference: '', intent: '' });
    try {
      const res = await request('/contact', {
        method: 'POST',
        body: JSON.stringify(contactPayload({ intent, form, turnstileToken, programKey })),
      });
      setStatus({ state: 'sent', error: '', reference: typeof res?.reference === 'string' ? res.reference : '', intent });
      setForm(EMPTY);
      turnstile.reset();
    } catch (err) {
      // D258 — the refusal's code is `err.code`; `err.message` is its sentence. The entries stay (WEB-04).
      fail(failureLine(err));
      if (turnstile.required) turnstile.reset();
    }
  };

  const sending = status.state === 'sending';

  if (status.state === 'sent') {
    return (
      <div className="ax-contact-card">
        <div className="ax-contact-sent" role="status" data-testid="contact-sent">
          <div className="ax-contact-tick" aria-hidden="true">✓</div>
          <p className="ax-contact-sent-t">{sentLine(status.intent)}</p>
          {status.reference ? (
            <p className="ax-contact-sent-ref">Reference <span className="ax-mono ax-contact-ref">{status.reference}</span></p>
          ) : null}
          <button
            type="button"
            className="ax-link ax-contact-again"
            onClick={() => setStatus({ state: 'idle', error: '', reference: '', intent: '' })}
          >
            Send another enquiry
          </button>
        </div>
      </div>
    );
  }

  return (
    <form className="ax-contact-card ax-contact-form" onSubmit={submit} aria-labelledby="ax-contact-k" data-testid="contact-form">
      <div id="ax-contact-k" className="ax-lbl-q ax-contact-k">What is this about?</div>
      <TopicPills value={intent} onChange={setIntent} disabled={sending} labelledBy="ax-contact-k" />
      <p className="ax-contact-q" id="ax-contact-q" aria-live="polite">{questionFor(intent)}</p>
      {programName && <p className="ax-contact-fine">Program of interest: <strong>{programName}</strong></p>}

      <div className="ax-contact-pair">
        <div className="ax-contact-f">
          <label htmlFor="ax-contact-name">Name</label>
          <input
            id="ax-contact-name"
            className="ax-contact-input"
            type="text"
            required
            maxLength={120}
            autoComplete="name"
            value={form.name}
            onChange={update('name')}
            disabled={sending}
          />
        </div>
        <div className="ax-contact-f">
          <label htmlFor="ax-contact-email">Email</label>
          <input
            id="ax-contact-email"
            className="ax-contact-input"
            type="email"
            required
            maxLength={254}
            autoComplete="email"
            value={form.email}
            onChange={update('email')}
            disabled={sending}
          />
        </div>
      </div>
      <div className="ax-contact-f">
        <label htmlFor="ax-contact-company">Organisation <span className="ax-contact-opt">(optional)</span></label>
        <input
          id="ax-contact-company"
          className="ax-contact-input"
          type="text"
          maxLength={200}
          autoComplete="organization"
          value={form.company}
          onChange={update('company')}
          disabled={sending}
        />
      </div>
      <div className="ax-contact-f">
        <label htmlFor="ax-contact-about">Your message</label>
        <textarea
          id="ax-contact-about"
          className="ax-contact-input"
          required
          minLength={10}
          maxLength={5000}
          rows={5}
          aria-describedby="ax-contact-q"
          placeholder={MESSAGE_PLACEHOLDER}
          value={form.about}
          onChange={update('about')}
          disabled={sending}
        />
      </div>

      {/* Honeypot — hidden from real users; bots fill everything. */}
      <input
        type="text"
        name="hp"
        value={form.hp}
        onChange={update('hp')}
        tabIndex={-1}
        autoComplete="off"
        aria-hidden="true"
        className="ax-contact-hp"
      />

      {turnstile.required && <div ref={turnstile.ref} />}
      {turnstile.failed && <VerificationUnavailable id="ax-contact-verify" what="your enquiry" subject="Enquiry" />}

      {status.state === 'error' && <p className="ax-contact-error" role="alert">{status.error}</p>}

      <div className="ax-contact-send-row">
        <button
          type="submit"
          className="ax-btn ax-btn-lg ax-btn-primary ax-contact-send"
          disabled={sending || Boolean(turnstile.required && !turnstileToken)}
          aria-describedby={turnstile.failed ? 'ax-contact-verify' : undefined}
        >
          {sending ? 'Sending…' : status.state === 'error' ? 'Try again' : 'Send enquiry →'}
        </button>
        <p className="ax-contact-read">{READ_LINE}</p>
      </div>
    </form>
  );
}

export default function ContactPage({ turnstileOptions } = {}) {
  return (
    <SitePage title="Contact">
      <div className="ax-wrap ax-contact">
        <div className="ax-contact-grid">
          <div>
            <Eyebrow>Get in touch</Eyebrow>
            <h1 className="ax-contact-h1">Tell us what you need.</h1>
          </div>
          <ContactCard turnstileOptions={turnstileOptions} />
        </div>
      </div>
    </SitePage>
  );
}
