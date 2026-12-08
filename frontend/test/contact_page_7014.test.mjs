/**
 * D7014 part 2 (#7014) — `/contact` built to the Public Site · Firm, Team and
 * Contact canvas (D6982), boards WEB-03, WEB-04 and WEB-06, owner option A.
 *
 * This pins:
 *   - every `?topic=` key (contact.ts's CONTACT_INTENTS) selects its own pill,
 *     ticked, and shows its own WEB-03 question, which the message field reads
 *     as its description; no topic, or an unknown one, selects General;
 *   - the pills are a radio group: one Tab stop, and the arrow keys, Home and
 *     End move the choice, the question with it, and keep what was typed;
 *   - the fields WEB-03 draws: visible labels, organisation optional for every
 *     topic, no link field (option A), "We read every message.";
 *   - Sending locks the fields; Sent reads exactly "Thanks. We have your
 *     message about [topic label]." with its reference; Failed keeps every
 *     entry, says so in a plain sentence and offers Try again (WEB-04);
 *   - the phone layout at 390 (WEB-06): pills wrap at 44px, one column, the
 *     button full width.
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/contact_page_7014.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { mountContracts } from './_contracts_dom.mjs';

const ROOT = process.cwd();
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');

const contact = await import('../src/pages/ContactPage.jsx');
const { ContactCard } = contact;

// WEB-03's table (PFT03C): each key, its pill and the question under the pills.
const WEB03 = [
  ['lab', 'Spin-Out Lab', 'What are you building, and what is the hardest open question in it?'],
  ['invest', 'Investing / LP', 'Tell us who you invest as and what you would like to discuss.'],
  ['advise', 'Advising', 'What do you advise on, and how much time can you give?'],
  ['licence', 'Licence', 'Which territory, and which organisation would hold the licence?'],
  ['partners', 'Operating Partners', 'What services do you offer, and where?'],
  ['directory', 'Directory', 'Who are you, and what would you like to find in the directory?'],
  ['circle', 'Circle', 'Which circle would you join or start?'],
  ['general', 'General', 'How can we help?'],
];

const ROUTE_SRC = read('cloudflare-worker/src/routes/contact.ts');
const ROUTE_KEYS = (() => {
  const at = ROUTE_SRC.indexOf('export const CONTACT_INTENTS');
  return [...ROUTE_SRC.slice(at, ROUTE_SRC.indexOf('};', at)).matchAll(/^\s*(\w+): '[^']+',$/gm)].map((m) => m[1]);
})();

const render = (url) => renderToStaticMarkup(React.createElement(MemoryRouter, { initialEntries: [url] }, React.createElement(ContactCard)));
const htmlEntities = { '&amp;': '&', '&#x27;': "'", '&quot;': '"' };
const decode = (s) => s.replace(/&amp;|&#x27;|&quot;/g, (entity) => htmlEntities[entity]);
const selected = (html) => [...html.matchAll(/<button type="button" role="radio" aria-checked="true" tabindex="0"[^>]*>(<span[^>]*>✓<\/span>)?([^<]+)<\/button>/g)]
  .map((m) => ({ ticked: Boolean(m[1]), label: decode(m[2]) }));
const question = (html) => decode(html.match(/<p class="ax-contact-q" id="ax-contact-q"[^>]*>([^<]*)<\/p>/)[1]);

test('every ?topic= key selects its own pill, ticked, and shows its own WEB-03 question', () => {
  assert.deepEqual(WEB03.map(([k]) => k), ROUTE_KEYS, 'the canvas\'s keys are the Worker\'s intents');
  for (const [key, label, q] of WEB03) {
    const html = render(`/contact?topic=${key}`);
    assert.deepEqual(selected(html), [{ ticked: true, label }], `?topic=${key} selects ${label}`);
    assert.equal((html.match(/aria-checked="false" tabindex="-1"/g) || []).length, 7, `${key}: the other seven are one Tab stop away`);
    assert.equal(question(html), q, `${key} asks its own question`);
    assert.equal(contact.questionFor(key), q);
    assert.match(html, /<textarea id="ax-contact-about"[^>]*aria-describedby="ax-contact-q"/, 'the message field is described by the question');
  }
  assert.doesNotMatch(read('frontend/src/pages/ContactPage.jsx'), /NEUTRAL_QUESTION|PROVISIONAL/, 'no topic shares a placeholder question');
});

test('no topic, or an unknown one, selects General as main does', () => {
  for (const url of ['/contact', '/contact?topic=nonsense', '/contact?topic=constructor', '/contact?topic=']) {
    assert.deepEqual(selected(render(url)), [{ ticked: true, label: 'General' }], url);
    assert.equal(question(render(url)), 'How can we help?', url);
  }
  assert.equal(contact.initialIntent('__proto__'), 'general');
});

test('the fields WEB-03 draws: labelled, organisation optional for every topic, no link field', () => {
  for (const [key] of WEB03) {
    const html = render(`/contact?topic=${key}`);
    assert.match(html, /<label for="ax-contact-name">Name<\/label>/);
    assert.match(html, /<label for="ax-contact-email">Email<\/label>/);
    assert.match(html, /<label for="ax-contact-company">Organisation <span class="ax-contact-opt">\(optional\)<\/span><\/label>/);
    assert.match(html, /<label for="ax-contact-about">Your message<\/label>/);
    const company = html.match(/<input id="ax-contact-company"[^>]*>/)[0];
    assert.doesNotMatch(company, / required=""/, `${key}: the organisation may be left out`);
    assert.doesNotMatch(html, /type="url"|ax-contact-link|Website, repo|deck link/i, `${key}: no link field (option A)`);
    assert.equal((html.match(/class="ax-contact-input"/g) || []).length, 4, 'name, email, organisation, message');
    assert.match(html, /What is this about\?/);
    assert.match(html, /<p class="ax-contact-read">We read every message\.<\/p>/);
  }
  const body = contact.contactPayload({ intent: 'general', form: { name: 'N', email: 'n@example.com', company: '', about: 'Hello there', hp: '' }, turnstileToken: '' });
  assert.equal('link' in body, false, 'no link is sent');
});

test('the page frame: "Get in touch", "Tell us what you need."', () => {
  const src = read('frontend/src/pages/ContactPage.jsx');
  assert.match(src, /<Eyebrow>Get in touch<\/Eyebrow>\s*<h1 className="ax-contact-h1">Tell us what you need\.<\/h1>/);
});

test('the sent line names the topic exactly, for every topic', () => {
  for (const [key, label] of WEB03) assert.equal(contact.sentLine(key), `Thanks. We have your message about ${label}.`);
});

// ---------------------------------------------------------------- mounted

function stubFetch(t, answer) {
  const prev = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
    const { status, body } = await answer(calls.length);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  t.after(() => { globalThis.fetch = prev; });
  return calls;
}

async function mount(t, url) {
  const v = await mountContracts(React.createElement(ContactCard, { turnstileOptions: { siteKey: '' } }), url);
  t.after(() => v.unmount());
  const find = (pred) => v.nodes().find((n) => { const p = v.props(n); return p && pred(n, p); });
  const field = (id) => find((n, p) => p.id === id);
  return {
    ...v,
    find,
    field,
    async type(id, value) { await act(async () => { v.props(field(id)).onChange({ target: { value } }); }); },
    async submit({ wait = true } = {}) {
      const form = find((n) => n.tagName === 'FORM');
      let pending;
      await act(async () => { pending = v.props(form).onSubmit({ preventDefault() {} }); });
      if (wait) await act(async () => { await pending; });
      return { pending };
    },
    pill: (label) => find((n, p) => p.role === 'radio' && n.childNodes.some((c) => c.nodeType === 3 && c.textContent === label)),
    checked: () => v.nodes().filter((n) => v.props(n)?.role === 'radio' && v.props(n)['aria-checked'] === 'true')
      .map((n) => n.childNodes.filter((c) => c.nodeType === 3).map((c) => c.textContent).join('')),
    send: () => find((n, p) => n.tagName === 'BUTTON' && p.type === 'submit'),
  };
}

async function fill(v) {
  await v.type('ax-contact-name', 'Ada Example');
  await v.type('ax-contact-email', 'ada@example.invalid');
  await v.type('ax-contact-company', 'Example Org');
  await v.type('ax-contact-about', 'A message long enough to send.');
}

test('keyboard: the arrow keys, Home and End move the choice and the question, and keep what was typed', async (t) => {
  const v = await mount(t, '/contact?topic=advise');
  await v.type('ax-contact-about', 'Typed before the change.');
  const key = async (label, k) => {
    let prevented = false;
    await act(async () => { v.props(v.pill(label)).onKeyDown({ key: k, preventDefault() { prevented = true; } }); });
    return prevented;
  };
  assert.equal(await key('Advising', 'ArrowRight'), true);
  assert.deepEqual(v.checked(), ['Licence'], 'Right arrow selects Licence (PFT04D)');
  assert.match(v.text(), /Which territory, and which organisation would hold the licence\?/);
  await key('Licence', 'ArrowLeft');
  await key('Advising', 'ArrowUp');
  assert.deepEqual(v.checked(), ['Investing / LP']);
  await key('Investing / LP', 'End');
  assert.deepEqual(v.checked(), ['General']);
  await key('General', 'ArrowDown');
  assert.deepEqual(v.checked(), ['Spin-Out Lab'], 'the choice wraps');
  await key('Spin-Out Lab', 'ArrowLeft');
  assert.deepEqual(v.checked(), ['General'], 'and wraps back');
  await key('General', 'Home');
  assert.deepEqual(v.checked(), ['Spin-Out Lab']);
  assert.equal(await key('Spin-Out Lab', 'a'), false, 'another key does nothing');
  assert.deepEqual(v.checked(), ['Spin-Out Lab']);
  assert.equal(v.props(v.field('ax-contact-about')).value, 'Typed before the change.', 'a change of topic keeps the message');
});

test('Sending locks the fields, then Sent reads "Thanks. We have your message about [topic]." with its reference', async (t) => {
  let release;
  const calls = stubFetch(t, () => new Promise((r) => { release = () => r({ status: 200, body: { ok: true, reference: 'ref-7014' } }); }));
  const v = await mount(t, '/contact?topic=invest');
  await fill(v);
  const { pending } = await v.submit({ wait: false });
  for (let i = 0; i < 20 && !release; i += 1) await v.flush();
  assert.match(v.text(), /Sending…/);
  for (const id of ['ax-contact-name', 'ax-contact-email', 'ax-contact-company', 'ax-contact-about']) {
    assert.equal(v.props(v.field(id)).disabled, true, `${id} is locked while sending`);
  }
  assert.equal(v.props(v.send()).disabled, true);
  assert.equal(v.props(v.pill('Advising')).disabled, true, 'the pills too');
  await act(async () => { release(); await pending; });
  await v.flush();
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/contact$/);
  assert.equal(calls[0].body.intent, 'invest');
  assert.equal('link' in calls[0].body, false);
  const sent = v.find((n, p) => p['data-testid'] === 'contact-sent');
  assert.ok(sent, 'the card is replaced by the sent state');
  assert.equal(v.props(sent).role, 'status');
  assert.match(v.text(), /Thanks\. We have your message about Investing \/ LP\.Reference ref-7014Send another enquiry/);
});

test('Sent with no reference in the answer draws no reference line', async (t) => {
  stubFetch(t, async () => ({ status: 200, body: { ok: true } }));
  const v = await mount(t, '/contact?topic=circle');
  await fill(v);
  await v.submit();
  await v.flush();
  assert.match(v.text(), /Thanks\. We have your message about Circle\./);
  assert.doesNotMatch(v.text(), /Reference/);
});

test('Failed keeps every entry, says so plainly and offers Try again', async (t) => {
  stubFetch(t, async () => ({ status: 500, body: { error: 'store_failed', code: 'store_failed', message: 'We could not take your message just now. Please try again.' } }));
  const v = await mount(t, '/contact?topic=licence');
  await fill(v);
  await v.submit();
  await v.flush();
  const alert = v.find((n, p) => n.tagName === 'P' && p.role === 'alert');
  assert.ok(alert, 'the failure is an alert');
  assert.match(v.text(), /We could not take your message just now\. Your entries are still here\. Please try again\./);
  assert.equal(v.props(v.field('ax-contact-name')).value, 'Ada Example');
  assert.equal(v.props(v.field('ax-contact-email')).value, 'ada@example.invalid');
  assert.equal(v.props(v.field('ax-contact-company')).value, 'Example Org');
  assert.equal(v.props(v.field('ax-contact-about')).value, 'A message long enough to send.');
  assert.deepEqual(v.checked(), ['Licence'], 'the topic stays');
  assert.equal(v.props(v.send()).disabled, false);
  assert.match(v.text(), /Try again/);
  assert.doesNotMatch(v.text(), /Send enquiry →/);
});

test('a refusal that names its reason says it, and still keeps the entries', () => {
  assert.equal(contact.failureLine({ status: 403, code: 'turnstile_failed' }),
    'Verification failed. Please complete the challenge again. Your entries are still here.');
  assert.equal(contact.failureLine({ status: 400, code: 'invalid_email', message: 'Enter a valid email address' }),
    'Enter a valid email address. Your entries are still here.');
  assert.equal(contact.failureLine({ status: 500, code: 'store_failed', message: 'x' }), contact.FAILED_LINE);
  assert.equal(contact.failureLine({ status: 429, message: 'Too many requests' }), contact.FAILED_LINE);
  assert.equal(contact.failureLine(new TypeError('fetch failed')), contact.FAILED_LINE);
});

test('the phone layout (WEB-06): pills wrap at 44px, one column, the button full width', () => {
  const css = read('frontend/src/pages/site/contact.css');
  assert.match(css, /\.ax-contact-pills \{ display: flex; flex-wrap: wrap;/);
  const phone = css.slice(css.indexOf('@media (max-width: 640px)'));
  assert.match(phone, /\.ax-contact-pill \{ min-height: 44px; \}/);
  assert.match(phone, /\.ax-contact-pair \{ grid-template-columns: 1fr; \}/);
  assert.match(phone, /\.ax-site \.ax-contact-send \{ width: 100%; min-height: 44px; \}/);
  assert.match(css, /\.ax-contact-pill:focus-visible[^{]*\{\s*outline: 2px solid var\(--ax-violet\); outline-offset: 3px;/, 'WEB-04\'s focus ring');
  assert.match(css, /\.ax-contact-pill\.is-on \{ background: var\(--ax-violet\);[^}]*color: #fff; font-weight: 800; \}/, 'selected: filled and bold, not colour alone');
});
