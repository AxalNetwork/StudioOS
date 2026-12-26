/**
 * `/demo`, Request a walkthrough (D7010, #7010): boards SITE-03, SITE-03B,
 * SITE-04, SITE-06 (390) and SITE-08 of the Public Site Platform canvas
 * (D6980).
 *
 * The visitor picks one of three subjects (`?topic=product|investor|
 * partnership`) and asks for a time. The form posts to the existing
 * `POST /api/public/demo-request`, which stores the request, emails the team
 * and emails the sender an acknowledgement (D680). With `VITE_CALENDLY_URL`
 * set, the scheduling provider's own calendar is embedded instead, and the
 * form takes its place when the calendar does not load.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import SitePage from '../components/site/SitePage';
import { request } from '../lib/api';
import './site/demo.css';

export const SUBJECTS = [
  { id: 'product', label: 'Product walkthrough · 30 minutes', desc: 'For founders and teams who want to see StudioOS.' },
  { id: 'investor', label: 'Investor conversation', desc: 'For investors and LPs who want to talk to the firm.' },
  { id: 'partnership', label: 'Partnership enquiry', desc: 'For firms that want to work with Axal VC.' },
];

const CALENDLY_URL = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_CALENDLY_URL) || '';

/** How long the calendar has to load before the form takes its place. */
export const CALENDAR_WAIT_MS = 12_000;

const UNREACHED = 'We could not reach our server.';

/** Why a request failed, for the line after "Your request was not sent.": a refusal's own sentence, else that we could not reach the server. */
export function failureReason(err) {
  const s = err?.status;
  const said = typeof err?.message === 'string' ? err.message.trim() : '';
  if (s === 429) return 'Too many requests were sent. Try again in a minute.';
  if (s >= 400 && s < 500 && said) return `${said.charAt(0).toUpperCase()}${said.slice(1).replace(/[.\s]*$/, '.')}`;
  if (s >= 500) return 'Our server could not record it.';
  return UNREACHED;
}

/** The three subjects: radio buttons, so arrow keys move between them and Tab moves on to the form (SITE-08). */
function Subjects({ topic, onPick, disabled }) {
  return (
    <fieldset className="dm-subs" disabled={disabled}>
      <legend className="ax-lbl-q">Subject</legend>
      <div className="dm-subs-in">
        {SUBJECTS.map((s) => (
          <label key={s.id} className={`dm-sub${topic === s.id ? ' is-on' : ''}`}>
            <input type="radio" name="subject" value={s.id} checked={topic === s.id} onChange={() => onPick(s.id)} />
            <span className="dm-sub-x"><b>{s.label}</b><span>{s.desc}</span></span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Notice({ tone, role, children }) {
  const glyph = { bad: '!', ok: '✓', info: 'i' }[tone];
  return (
    <div className={`dm-note is-${tone}`} role={role}>
      <span className="dm-note-i" aria-hidden="true">{glyph}</span>
      <div>{children}</div>
    </div>
  );
}

/** The provider's page. `onLost` is called once when it has not loaded in time, or the browser refused to frame it. */
export function Calendar({ url, topic, onLost, waitMs = CALENDAR_WAIT_MS }) {
  const loaded = useRef(false);
  useEffect(() => {
    const t = setTimeout(() => { if (!loaded.current) onLost(); }, waitMs);
    const refused = (e) => { if (/^(frame|child)-src/.test(e.effectiveDirective || '')) onLost(); };
    document.addEventListener('securitypolicyviolation', refused);
    return () => { clearTimeout(t); document.removeEventListener('securitypolicyviolation', refused); };
  }, [onLost, waitMs]);
  const src = `${url}?hide_event_type_details=0&primary_color=6d28d9&utm_source=demo_page&utm_content=${encodeURIComponent(topic)}`;
  return (
    <section className="dm-card" aria-label="Calendar">
      <iframe title="Choose a time" src={src} className="dm-cal" onLoad={() => { loaded.current = true; }} />
      <p className="dm-fine">The calendar is the scheduling provider’s own page, shown inside this one.</p>
    </section>
  );
}

const EMPTY = { name: '', email: '', message: '' };

export default function DemoPage({ calendarUrl = CALENDLY_URL }) {
  const [search, setSearch] = useSearchParams();
  const topic = SUBJECTS.find((t) => t.id === search.get('topic'))?.id || 'product';
  const [calendarLost, setCalendarLost] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [status, setStatus] = useState({ state: 'idle' });
  const sentRef = useRef(null);
  const lose = useRef(() => setCalendarLost(true)).current;

  const calendar = !!calendarUrl && !calendarLost;
  const sending = status.state === 'sending';
  const sent = status.state === 'sent';

  // The button that had focus is gone once a request is sent, so focus goes to the line that says so.
  useEffect(() => { if (sent) sentRef.current?.focus?.(); }, [sent]);

  const pick = (id) => {
    const next = new URLSearchParams(search);
    next.set('topic', id);
    setSearch(next, { replace: true });
    if (sent) setStatus({ state: 'idle' }); // another subject is another request
  };
  const field = (k) => ({
    value: form[k], readOnly: sending, onChange: (e) => setForm({ ...form, [k]: e.target.value }),
  });

  async function submit(e) {
    e.preventDefault();
    if (sending) return;
    setStatus({ state: 'sending' });
    try {
      const res = await request('/public/demo-request', { method: 'POST', body: JSON.stringify({ topic, ...form }) });
      setForm(EMPTY);
      setStatus({ state: 'sent', repeated: res?.deduped === true });
    } catch (err) {
      setStatus({ state: 'failed', reason: failureReason(err) });
    }
  }

  let panel;
  if (calendar) {
    panel = <Calendar url={calendarUrl} topic={topic} onLost={lose} />;
  } else if (sent) {
    panel = (
      <section className="dm-card">
        <Notice tone="ok" role="status">
          <b ref={sentRef} tabIndex={-1} className="dm-sent">
            {status.repeated ? 'We already have your request on this subject, so this one was not added.' : 'Thanks. We will reply by email to arrange a time.'}
          </b>
          {status.repeated && <> We will reply to the first one by email. To add something now, <Link to="/contact" className="ax-link">contact us</Link>.</>}
        </Notice>
        <button type="button" className="ax-link dm-again" onClick={() => setStatus({ state: 'idle' })}>Send another request</button>
      </section>
    );
  } else {
    panel = (
      <form className="dm-card" onSubmit={submit} aria-busy={sending} aria-label={SUBJECTS.find((s) => s.id === topic).label}>
        {calendarLost && status.state === 'idle' && (
          <Notice tone="info" role="status">The calendar could not load, so request a time here and we will reply by email.</Notice>
        )}
        {status.state === 'failed' && (
          <Notice tone="bad" role="alert"><b>Your request was not sent.</b> {status.reason} Your entries are still here.</Notice>
        )}
        <div className="dm-pair">
          <div className="dm-f"><label htmlFor="dm-name">Name</label><input id="dm-name" className="dm-in" type="text" autoComplete="name" required maxLength={200} {...field('name')} /></div>
          <div className="dm-f"><label htmlFor="dm-email">Email</label><input id="dm-email" className="dm-in" type="email" autoComplete="email" required maxLength={200} {...field('email')} /></div>
        </div>
        <div className="dm-f">
          <label htmlFor="dm-message">A short message</label>
          <textarea id="dm-message" className="dm-in" rows={4} maxLength={4000} aria-describedby="dm-hint" {...field('message')} />
          <span id="dm-hint" className="dm-fine">What you would like to see, and when suits you.</span>
        </div>
        <div className="dm-row">
          <button type="submit" className="ax-btn ax-btn-lg ax-btn-primary dm-send" aria-disabled={sending || undefined}>
            {sending && <span className="dm-spin" aria-hidden="true" />}
            {sending ? 'Sending…' : status.state === 'failed' ? 'Try again' : 'Request a time →'}
          </button>
          <Link to="/contact" className="ax-link dm-write">Prefer to write? Contact us</Link>
        </div>
      </form>
    );
  }

  return (
    <SitePage title="Request a walkthrough" path="/demo">
      <div className="dm">
        <div className="dm-w">
          <header>
            <div className="ax-lbl">Request a walkthrough</div>
            <h1 className="ax-h1 ax-h1-page dm-h1">{calendar ? 'Book a walkthrough.' : 'Request a walkthrough.'}</h1>
            <p className="dm-lede">{calendar ? 'Pick a subject, then a time that suits you.' : 'Pick a subject. We reply to arrange a time.'}</p>
          </header>
          <Subjects topic={topic} onPick={pick} disabled={sending} />
          {panel}
          {calendar && <Link to="/contact" className="ax-link dm-write">Prefer to write? Contact us</Link>}
        </div>
      </div>
    </SitePage>
  );
}
