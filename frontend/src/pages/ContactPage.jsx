import React, { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import SitePage from '../components/site/SitePage';
import { Eyebrow, FilterPills } from '../components/site/SiteBlocks';
import { request } from '../lib/api';
import { enquiryProgramKey } from '../lib/siteFirm';
import { PROGRAMS } from '../lib/programGrants';
import { useTurnstile } from '../lib/useTurnstile';
import VerificationUnavailable from '../components/VerificationUnavailable';
import { openCohortCopy } from '../lib/spinoutLab';
import './site/contact.css';

/**
 * `/contact` — the owner's canvas CONTACT view (D680, #1554).
 *
 * The form posts to the existing `POST /api/contact` (cloudflare-worker/src/
 * routes/contact.ts) through `request()`, with the Turnstile widget and the
 * honeypot it always had. D680 taught that route the form's intent, company
 * and link, and moved where a submission goes: it is stored in D1
 * (`contact_submissions`, migration 448) and emailed to the firm's mailbox for
 * its intent. It used to be filed as an issue on a public GitHub repository,
 * which is why the canvas's confidentiality line could not ship until then.
 * The canvas's "Cohort 5" is an example; the cohort is the Lab's own rule,
 * `openCohortCopy()`, as on the front page.
 *
 * The form is the only way in (owner, 2026-10-12): the canvas's three mail
 * addresses are not printed. Each intent still reaches its own mailbox,
 * server-side (`CONTACT_MAILBOX` in contact.ts).
 */

/**
 * The eight intents, keyed as `contact.ts`'s CONTACT_INTENTS keys them and in
 * its order: the canvas's three, Licence, and the four owner decision Q1
 * added (#6987, tracker #6976). Every pill is always drawn; Licence used to
 * appear only under `?topic=licence` (D680, revised 2026-11-18).
 */
export const INTENTS = [
  { value: 'lab', label: 'Spin-Out Lab' },
  { value: 'invest', label: 'Investing / LP' },
  { value: 'advise', label: 'Advising' },
  { value: 'licence', label: 'Licence' },
  { value: 'partners', label: 'Operating Partners' },
  { value: 'directory', label: 'Directory' },
  { value: 'circle', label: 'Circle' },
  { value: 'general', label: 'General' },
];

/** Where an unknown `?topic=` lands (#6987). */
export const FALLBACK_INTENT = 'general';

/**
 * The pill pressed on arrival: the one `?topic=` names, so "Apply to advise"
 * lands on Advising (#6986) and "Register interest in a circle" on Circle.
 * No topic keeps the canvas's default, Spin-Out Lab; a topic that names no
 * pill selects General (#6987).
 */
export function initialIntent(topic) {
  if (!topic) return INTENTS[0].value;
  return INTENTS.some((i) => i.value === topic) ? topic : FALLBACK_INTENT;
}

/**
 * The question under the pills, per intent. PROVISIONAL until the WEB-03
 * canvas (#6982) supplies each topic's wording: Spin-Out Lab keeps the
 * canvas's text, and every other topic shares one neutral line. Do not add
 * per-topic copy here before that canvas lands.
 */
const NEUTRAL_QUESTION = { label: 'Your question', placeholder: 'What would you like to ask us?' };
export const QUESTIONS = {
  lab: {
    label: 'What you are building',
    placeholder: 'What are you building, and what is the hardest unresolved question in it right now?',
  },
};

export function questionFor(intent) {
  return Object.prototype.hasOwnProperty.call(QUESTIONS, intent) ? QUESTIONS[intent] : NEUTRAL_QUESTION;
}

/** The company or project name is asked for only of a Spin-Out Lab enquiry (#6987). */
export function companyRequired(intent) {
  return intent === 'lab';
}

/**
 * What the sent state says. The held-for-a-cohort sentence is about Lab
 * applications, so it follows only the Spin-Out Lab intent.
 */
export function sentNote(intent, cohort) {
  const reply = 'We reply within five business days.';
  if (intent !== 'lab') return reply;
  const which = cohort ? `Cohort ${cohort.cohortNum}` : 'the open cohort';
  return `${reply} If ${which} is full, we will tell you which cohort you are being held for.`;
}

export const MAX_LINK = 500;

/** The route's rule for the optional link: empty, or an http(s) URL of at most 500 characters. */
export function isHttpLink(value) {
  const s = String(value || '').trim();
  if (!s) return true;
  if (s.length > MAX_LINK) return false;
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') && Boolean(u.hostname);
  } catch {
    return false;
  }
}

/** The body `POST /api/contact` receives. `message` is the about box. */
export function contactPayload({ intent, form, turnstileToken, programKey }) {
  const key = intent === 'licence' ? enquiryProgramKey(programKey) : null;
  return {
    ...(key ? { subject: `Studio licence enquiry — ${key}` } : {}),
    intent,
    name: form.name,
    email: form.email,
    company: form.company,
    link: String(form.link || '').trim(),
    message: form.about,
    hp: form.hp,
    turnstileToken,
  };
}

const EMPTY = { name: '', email: '', company: '', link: '', about: '', hp: '' };

const REFUSALS = {
  turnstile_failed: 'Verification failed — please complete the challenge again.',
  invalid_link: 'The link must start with http:// or https:// and be at most 500 characters.',
};

/** `turnstileOptions` ({ siteKey, load }) goes to `useTurnstile`; the route passes none, so the build's key is used. */
export default function ContactPage({ turnstileOptions } = {}) {
  const [params] = useSearchParams();
  const topic = params.get('topic');
  const cohort = openCohortCopy();

  // The pressed pill belongs to the topic it was pressed under: a link that
  // changes `?topic=` in place starts again from that topic's default.
  const [picked, setPicked] = useState({ topic, value: initialIntent(topic) });
  const intent = picked.topic === topic ? picked.value : initialIntent(topic);
  const programKey = intent === 'licence' ? enquiryProgramKey(params.get('program')) : null;
  const programName = PROGRAMS.find((p) => p.key === programKey)?.name ?? programKey?.replace(/-/g, ' ');
  const setIntent = (value) => setPicked({ topic, value });
  const question = questionFor(intent);
  const companyLabel = companyRequired(intent) ? 'Company or project name' : 'Company or project name (optional)';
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
    if (!isHttpLink(form.link)) {
      fail(REFUSALS.invalid_link);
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
      // D258 — the refusal's code is `err.code`; `err.message` is its sentence.
      fail(REFUSALS[err?.code] || err?.message || 'Something went wrong. Please try again.');
      if (turnstile.required) turnstile.reset();
    }
  };

  return (
    <SitePage title="Contact">
      <div className="ax-wrap ax-contact">
        <div className="ax-contact-grid">
          <div>
            <Eyebrow>Get in touch</Eyebrow>
            <h1 className="ax-contact-h1">Tell us what you are building.</h1>
            <p className="ax-contact-lede">
              Three sentences is enough. We read everything and reply within five business days — including when the answer is no.
            </p>
          </div>

          <div className="ax-contact-card">
            {status.state === 'sent' ? (
              <div className="ax-contact-sent" role="status">
                <div className="ax-contact-tick" aria-hidden="true">✓</div>
                <div className="ax-contact-sent-t">Received.</div>
                <p className="ax-contact-sent-d">{sentNote(status.intent, cohort)}</p>
                <div className="ax-contact-sent-more">
                  {status.reference ? (
                    <span>Reference <span className="ax-mono ax-contact-ref">{status.reference}</span></span>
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
            ) : (
              <form className="ax-contact-form" onSubmit={submit} aria-labelledby="ax-contact-k">
                <div id="ax-contact-k" className="ax-lbl-q ax-contact-k">{intent === 'licence' ? 'Studio licence enquiry' : 'Application enquiry'}</div>
                <FilterPills options={INTENTS} value={intent} onChange={setIntent} label="What the enquiry is about" />
                {programName && <p className="ax-contact-fine">Program of interest: <strong>{programName}</strong></p>}

                <label className="ax-vh" htmlFor="ax-contact-name">Full name</label>
                <input
                  id="ax-contact-name"
                  className="ax-contact-input"
                  type="text"
                  required
                  maxLength={120}
                  autoComplete="name"
                  placeholder="Full name"
                  value={form.name}
                  onChange={update('name')}
                />
                <label className="ax-vh" htmlFor="ax-contact-email">Email</label>
                <input
                  id="ax-contact-email"
                  className="ax-contact-input"
                  type="email"
                  required
                  maxLength={254}
                  autoComplete="email"
                  placeholder="Email"
                  value={form.email}
                  onChange={update('email')}
                />
                <label className="ax-vh" htmlFor="ax-contact-company">{companyLabel}</label>
                <input
                  id="ax-contact-company"
                  className="ax-contact-input"
                  type="text"
                  required={companyRequired(intent)}
                  maxLength={200}
                  autoComplete="organization"
                  placeholder={companyLabel}
                  value={form.company}
                  onChange={update('company')}
                />
                <label className="ax-vh" htmlFor="ax-contact-link">Website, repo, or deck link (optional)</label>
                <input
                  id="ax-contact-link"
                  className="ax-contact-input"
                  type="url"
                  inputMode="url"
                  maxLength={MAX_LINK}
                  autoComplete="url"
                  placeholder="Website, repo, or deck link (optional)"
                  value={form.link}
                  onChange={update('link')}
                />
                <label className="ax-vh" htmlFor="ax-contact-about">{question.label}</label>
                <textarea
                  id="ax-contact-about"
                  className="ax-contact-input"
                  required
                  minLength={10}
                  maxLength={5000}
                  rows={4}
                  placeholder={question.placeholder}
                  value={form.about}
                  onChange={update('about')}
                />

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

                {status.state === 'error' && <p className="ax-contact-error" role="alert">{status.error}</p>}

                {turnstile.required && <div ref={turnstile.ref} />}
                {turnstile.failed && <VerificationUnavailable id="ax-contact-verify" what="your enquiry" subject="Enquiry" />}

                <button
                  type="submit"
                  className="ax-btn ax-btn-lg ax-btn-primary ax-contact-send"
                  disabled={status.state === 'sending' || Boolean(turnstile.required && !turnstileToken)}
                  aria-describedby={turnstile.failed ? 'ax-contact-verify' : undefined}
                >
                  {status.state === 'sending' ? 'Sending…' : 'Send enquiry →'}
                </button>
                <p className="ax-contact-fine">Everything you send is confidential. We do not share applications outside the fund team.</p>
              </form>
            )}
          </div>
        </div>
      </div>
    </SitePage>
  );
}
