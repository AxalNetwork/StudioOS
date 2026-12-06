/**
 * D7014 part 2 (#7014) — the newsletter pages built to WEB-05 of the Public
 * Site · Firm, Team and Contact canvas (D6982).
 *
 * This pins:
 *   - /newsletter's cadence line, under the lede, and no "Read a sample
 *     issue" link (no public read of a past issue exists);
 *   - /newsletter/confirm and /newsletter/preferences opened without a valid
 *     link (none, used, forged or expired) show "This link has expired or is
 *     incomplete." and the fresh-link form, and nothing is read for a missing
 *     token;
 *   - the form calls `newsletterApi.freshLink` (D7014's Worker route) once,
 *     with the address, the Turnstile token and the honeypot; Sending locks
 *     it; Sent is the same fixed words whatever the route answers, so the page
 *     never says whether the address is on the list; Failed keeps the address
 *     and offers Try again;
 *   - the phone layout: the button full width at 44px.
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/newsletter_no_link_7014.test.mjs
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

const model = await import('../src/pages/site/newsletterModel.js');
const { newsletterApi } = await import('../src/lib/api/newsletter.js');
const { ConfirmFlow } = await import('../src/pages/site/NewsletterConfirmPage.jsx');
const { PreferencesFlow } = await import('../src/pages/site/NewsletterPreferencesPage.jsx');
const { default: NewsletterPage } = await import('../src/pages/site/NewsletterPage.jsx');

const NO_TS = { siteKey: '' };
const refusal = (status, code) => Object.assign(new Error(code), { status, code });
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

// Restored from the real methods, so a test that stubs twice never leaves a stub behind.
const REAL = { ...newsletterApi };
function stubApi(t, stubs) {
  Object.assign(newsletterApi, stubs);
  t.after(() => Object.assign(newsletterApi, REAL));
}

async function mount(t, element, url) {
  const v = await mountContracts(element, url);
  // One document at a time: a test that mounts twice closes the first with done().
  let closed = false;
  const done = async () => { if (!closed) { closed = true; await v.unmount(); } };
  t.after(done);
  await v.flush();
  const find = (pred) => v.nodes().find((n) => { const p = v.props(n); return p && pred(n, p); });
  const email = () => find((n, p) => n.tagName === 'INPUT' && p.type === 'email');
  const send = () => find((n, p) => n.tagName === 'BUTTON' && p.type === 'submit');
  return {
    ...v,
    find,
    email,
    send,
    done,
    async type(value) { await act(async () => { v.props(email()).onChange({ target: { value } }); }); },
    async submit({ wait = true } = {}) {
      const form = find((n) => n.tagName === 'FORM');
      let pending;
      await act(async () => { pending = v.props(form).onSubmit({ preventDefault() {} }); });
      if (wait) await act(async () => { await pending; });
      return { pending };
    },
  };
}

const confirmPage = (t, url) => mount(t, React.createElement(ConfirmFlow, { turnstileOptions: NO_TS }), url);
const prefsPage = (t, url) => mount(t, React.createElement(PreferencesFlow, { turnstileOptions: NO_TS }), url);

const NO_LINK = /^This link has expired or is incomplete\.EmailEmail me a fresh link →$/;

test('/newsletter: the cadence line under the lede, and no sample-issue link', () => {
  assert.equal(model.CADENCE_LINE, 'The Brief is monthly. Other topics are sent when there is something to say.');
  const html = renderToStaticMarkup(React.createElement(MemoryRouter, { initialEntries: ['/newsletter'] }, React.createElement(NewsletterPage)));
  assert.match(html, /you can change them at any time\.<\/p><p class="ax-nl-cad" data-testid="nl-cadence">The Brief is monthly\. Other topics are sent when there is something to say\.<\/p>/);
  assert.doesNotMatch(text(html), /sample issue/i, 'no public read of a past issue exists, so no link to one');
  assert.doesNotMatch(html, /newsletter\/sample/);
});

test('the confirm page opened without a valid link shows the fresh-link form, and reads nothing for a missing token', async (t) => {
  let checks = 0;
  stubApi(t, { checkConfirm: async () => { checks += 1; return {}; } });
  const none = await confirmPage(t, '/newsletter/confirm');
  assert.match(none.text(), NO_LINK);
  assert.equal(checks, 0);
  assert.ok(none.find((n, p) => n.tagName === 'LABEL' && p.htmlFor === 'ax-nl-fresh-email'), 'the field has a visible label');
  assert.doesNotMatch(none.text(), /Subscribe again/);
});

for (const [name, err] of [['expired', refusal(410, 'token_expired')], ['used or forged', refusal(410, 'token_invalid')]]) {
  test(`the confirm page with an ${name} link shows the fresh-link form`, async (t) => {
    stubApi(t, { checkConfirm: async () => { throw err; } });
    const v = await confirmPage(t, '/newsletter/confirm?token=abcdefghijklmnopqrstuvwxyz');
    assert.match(v.text(), NO_LINK);
  });
}

test('the preferences page without a token, or with a refused one, shows the fresh-link form', async (t) => {
  let reads = 0;
  stubApi(t, { preferences: async () => { reads += 1; throw refusal(403, 'token_invalid'); } });
  const none = await prefsPage(t, '/newsletter/preferences');
  assert.match(none.text(), NO_LINK);
  assert.equal(reads, 0, 'nothing is read without a token');
  await none.done();
  const bad = await prefsPage(t, '/newsletter/preferences?token=retired-token');
  assert.match(bad.text(), NO_LINK);
  assert.equal(reads, 1);
});

test('Sending, then Sent: freshLink is called once and the same words show whatever the route answers', async (t) => {
  const answers = [
    { ok: true, message: 'If that address is on our list, a fresh link is on its way. Check your inbox.' },
    { ok: true, status: 'confirmed', message: 'You are subscribed already.' },
    {},
    null,
  ];
  const seen = [];
  for (const answer of answers) {
    const calls = [];
    let release;
    stubApi(t, { freshLink: (body) => { calls.push(body); return new Promise((r) => { release = () => r(answer); }); } });
    const v = await confirmPage(t, '/newsletter/confirm');
    await v.type(' reader@example.invalid ');
    const { pending } = await v.submit({ wait: false });
    assert.match(v.text(), /Sending…/);
    assert.equal(v.props(v.email()).disabled, true, 'the field is locked while sending');
    assert.equal(v.props(v.send()).disabled, true, 'and the button');
    await act(async () => { release(); await pending; });
    assert.deepEqual(calls, [{ email: 'reader@example.invalid', turnstileToken: '', hp: '' }]);
    const sent = v.find((n, p) => p['data-testid'] === 'nl-fresh-sent');
    assert.ok(sent, 'the sent state is drawn');
    assert.equal(v.props(sent).role, 'status');
    seen.push(v.text());
    await v.done();
  }
  assert.equal(new Set(seen).size, 1, 'one sent text for every answer');
  assert.equal(seen[0], 'This link has expired or is incomplete.✓Check your inbox.If that address is on our list, a fresh link is on its way.Use another email');
  assert.doesNotMatch(seen[0], /already|subscribed|confirmed|not on our list/i, 'it never says whether the address is on the list');
});

test('the preferences page sends the fresh link through the same form', async (t) => {
  const calls = [];
  stubApi(t, { freshLink: async (body) => { calls.push(body); return { ok: true }; } });
  const v = await prefsPage(t, '/newsletter/preferences');
  await v.type('reader@example.invalid');
  await v.submit();
  assert.equal(calls.length, 1);
  assert.match(v.text(), /Check your inbox\./);
});

test('Use another email returns to an empty form', async (t) => {
  stubApi(t, { freshLink: async () => ({ ok: true }) });
  const v = await confirmPage(t, '/newsletter/confirm');
  await v.type('reader@example.invalid');
  await v.submit();
  await v.click('Use another email');
  assert.match(v.text(), NO_LINK);
  assert.equal(v.props(v.email()).value, '');
});

test('a bad address is refused before the request', async (t) => {
  let calls = 0;
  stubApi(t, { freshLink: async () => { calls += 1; return {}; } });
  const v = await confirmPage(t, '/newsletter/confirm');
  await v.type('not-an-address');
  await v.submit();
  assert.equal(calls, 0);
  assert.match(v.text(), /Enter a valid email address\./);
});

test('Failed keeps the address, says so and offers Try again; a refusal says only its reason', async (t) => {
  for (const [err, line] of [
    [new TypeError('fetch failed'), 'The link could not be sent. Your address is still here.'],
    [refusal(500, 'internal'), 'The link could not be sent. Your address is still here.'],
    [refusal(429, 'rate_limited'), 'Too many attempts. Wait a minute, then try again. Your address is still here.'],
    [refusal(403, 'turnstile_failed'), 'Verification failed. Complete the challenge again. Your address is still here.'],
  ]) {
    stubApi(t, { freshLink: async () => { throw err; } });
    const v = await confirmPage(t, '/newsletter/confirm');
    await v.type('reader@example.invalid');
    await v.submit();
    const alert = v.find((n, p) => n.tagName === 'P' && p.role === 'alert');
    assert.ok(alert, 'the failure is an alert');
    assert.equal(v.text().includes(line), true, line);
    assert.equal(v.props(v.email()).value, 'reader@example.invalid', 'the address stays');
    assert.equal(v.props(v.send()).disabled, false);
    assert.match(v.text(), /Try again$/);
    await v.done();
  }
  assert.equal(model.freshLinkError(refusal(503, 'newsletter_unconfigured')), 'Newsletter links are not open yet. Try again later.');
});

test('the phone layout: the fresh-link button is full width at 44px', () => {
  const css = read('frontend/src/components/site/newsletter.css');
  const phone = css.slice(css.indexOf('@media (max-width: 760px)'));
  assert.match(phone, /\.ax-site \.ax-nl-fresh-send \{ align-self: stretch; width: 100%; min-height: 44px; \}/);
  assert.match(css, /\.ax-nl-fresh \.ax-nl-input \{ min-height: 44px;/);
});

// The newsletter pages sit on `.ax-wrap`, whose side padding is the page
// gutter (34px, 16px at phone width). A `padding` shorthand on `.ax-nl-page`
// would zero it and put the heading and the form against the screen edge.
test('newsletter pages keep the .ax-wrap side gutter', () => {
  const css = readFileSync(resolve(process.cwd(), 'frontend/src/components/site/newsletter.css'), 'utf8');
  const rules = [...css.matchAll(/\.ax-nl-page\s*\{([^}]*)\}/g)].map((m) => m[1]);
  assert.ok(rules.length >= 2, 'desktop and phone .ax-nl-page rules');
  for (const body of rules) {
    assert.doesNotMatch(body, /(^|;)\s*padding\s*:/, `.ax-nl-page must not use the padding shorthand: ${body}`);
    assert.doesNotMatch(body, /padding-(left|right)\s*:/, `.ax-nl-page must not set side padding: ${body}`);
  }
});
