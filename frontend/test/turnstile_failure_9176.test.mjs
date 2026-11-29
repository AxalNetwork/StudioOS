/**
 * D9176 (#9176) — a Turnstile challenge that cannot load is said, not swallowed.
 *
 *   · `startTurnstile`: a rejected load, and a load that never resolves (the page's own 50-try poll,
 *     on fake timers), each report a failure once; a widget that renders never does;
 *   · /contact and the /newsletter form, mounted: each shows the alert (`role=alert`) with the email
 *     fallback, explains the disabled Send with `aria-describedby`, and never asks for a challenge
 *     that is not on the page;
 *   · without a site key nothing about verification is drawn.
 *
 * Every address and name here is made up.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/turnstile_failure_9176.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { POLL_EVERY_MS, POLL_TRIES, startTurnstile } from '../src/lib/useTurnstile.js';
import { VERIFICATION_UNAVAILABLE } from '../src/components/VerificationUnavailable.jsx';
import ContactPage from '../src/pages/ContactPage.jsx';
import NewsletterSignup from '../src/components/site/NewsletterSignup.jsx';

const KEY = '1x00000000000000000000AA';
const never = () => new Promise(() => {});
const rejects = () => Promise.reject(new Error('turnstile: load failed'));
const tick = () => new Promise((r) => setImmediate(r));

test('startTurnstile: a rejected load fails once, as load', async () => {
  // Mutation checked: the `.catch(() => fail('load'))` back to `.catch(() => {})` → no failure is reported.
  const failed = [];
  const h = startTurnstile({ siteKey: KEY, el: () => ({}), onFailed: (r) => failed.push(r), load: rejects, win: {}, tries: 1000 });
  try {
    await tick();
    assert.deepEqual(failed, ['load']);
  } finally { h.stop(); }
});

test('startTurnstile: a load that never resolves fails as timeout when the poll ends, and only once', (t) => {
  // Mutation checked: the poll's end without `fail('timeout')` → no failure is reported.
  t.mock.timers.enable({ apis: ['setInterval'] });
  const failed = [];
  const h = startTurnstile({ siteKey: KEY, el: () => ({}), onFailed: (r) => failed.push(r), load: never, win: {} });
  t.mock.timers.tick(POLL_EVERY_MS * (POLL_TRIES - 1));
  assert.deepEqual(failed, [], 'not before the last try');
  t.mock.timers.tick(POLL_EVERY_MS * 5);
  assert.deepEqual(failed, ['timeout']);
  h.stop();
});

test('startTurnstile: a widget that renders is never a failure, and stop() removes it', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const calls = [];
  const win = {};
  const failed = [];
  const h = startTurnstile({ siteKey: KEY, el: () => ({ id: 'slot' }), onFailed: (r) => failed.push(r), onToken: (v) => calls.push(v), load: never, win });
  win.turnstile = { render: (_el, o) => { calls.push(o.sitekey); return 'w1'; }, remove: (id) => calls.push(`removed ${id}`) };
  t.mock.timers.tick(POLL_EVERY_MS);
  t.mock.timers.tick(POLL_EVERY_MS * POLL_TRIES);
  assert.deepEqual(failed, []);
  h.stop();
  assert.deepEqual(calls, [KEY, 'removed w1']);
});

test('startTurnstile: a load that rejects after the widget rendered is not a failure', async () => {
  // Mutation checked: the `widget !== null` guard in fail() removed → a late rejection marks a working widget failed.
  let rejectLoad;
  const load = () => new Promise((_r, reject) => { rejectLoad = reject; });
  const failed = [];
  const win = { turnstile: { render: () => 'w1', remove() {} } };
  const h = startTurnstile({ siteKey: KEY, el: () => ({}), onFailed: (r) => failed.push(r), load, win });
  await tick();
  rejectLoad(new Error('turnstile: load failed'));
  await tick();
  assert.deepEqual(failed, []);
  h.stop();
});

/**
 * `_contracts_dom.mjs`'s document, plus what a SitePage touches: a <head> for the page's meta tags,
 * and `classList` on <html> for the forced light theme. No layout, no network.
 */
async function mountPage(element, url) {
  const restore = installDocument();
  const classes = new Set();
  document.documentElement.classList = { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) };
  document.documentElement.dataset = {};
  const make = document.createElement.bind(document);
  document.createElement = (tag) => { const n = make(tag); n.remove = function remove() { this.parentNode?.removeChild(this); }; return n; };
  document.head = document.createElement('head');
  document.head.querySelector = () => null;
  document.head.querySelectorAll = () => [];
  document.querySelector = () => null;
  document.querySelectorAll = () => [];
  document.title = '';
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(React.createElement(MemoryRouter, { initialEntries: [url] }, element)); });
  const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  return {
    text: () => textOf(container),
    nodes: () => walk(container),
    props: (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1],
    async flush() { await act(async () => { await new Promise((r) => setImmediate(r)); }); },
    async unmount() { await act(async () => root.unmount()); restore(); },
  };
}

const alerts = (m) => m.nodes().filter((n) => n.tagName === 'P' && m.props(n)?.role === 'alert');

async function settle(m) { await m.flush(); await m.flush(); }

for (const [name, load] of [['rejects', rejects], ['never resolves', never]]) {
  test(`/contact: a load that ${name} shows the alert, the email fallback and why Send is off`, async (t) => {
    // Mutation checked: the alert not drawn on `turnstile.failed` → each form fails here.
    if (load === never) t.mock.timers.enable({ apis: ['setInterval'] });
    const m = await mountPage(React.createElement(ContactPage, { turnstileOptions: { siteKey: KEY, load } }), '/contact');
    try {
      if (load === never) await act(async () => { t.mock.timers.tick(POLL_EVERY_MS * (POLL_TRIES + 1)); });
      await settle(m);
      const [alert] = alerts(m).filter((n) => m.props(n)['data-testid'] === 'verification-unavailable');
      assert.ok(alert, 'the alert is drawn');
      assert.ok(m.text().includes(VERIFICATION_UNAVAILABLE), 'the alert says why, in its own sentence');
      assert.match(m.text(), /email your enquiry to hello@axal\.vc/);
      const send = m.nodes().find((n) => n.tagName === 'BUTTON' && m.props(n)?.type === 'submit');
      assert.equal(m.props(send).disabled, true, 'Send stays off');
      assert.equal(m.props(send)['aria-describedby'], m.props(alert).id, 'and says why');
      assert.doesNotMatch(m.text(), /complete the verification challenge/i, 'never asks for a challenge that is not there');
    } finally { await m.unmount(); }
  });

  test(`/newsletter: a load that ${name} shows the alert and never asks for the challenge`, async (t) => {
    if (load === never) t.mock.timers.enable({ apis: ['setInterval'] });
    const m = await mountPage(React.createElement(NewsletterSignup, { variant: 'page', turnstileOptions: { siteKey: KEY, load } }), '/newsletter');
    try {
      if (load === never) await act(async () => { t.mock.timers.tick(POLL_EVERY_MS * (POLL_TRIES + 1)); });
      await settle(m);
      const alert = alerts(m).find((n) => m.props(n)['data-testid'] === 'verification-unavailable');
      assert.ok(alert, 'the alert is drawn');
      assert.match(m.text(), /hello@axal\.vc/);
      const send = m.nodes().find((n) => n.tagName === 'BUTTON' && m.props(n)?.type === 'submit');
      assert.equal(m.props(send).disabled, true);
      assert.equal(m.props(send)['aria-describedby'], m.props(alert).id);
      // A submit anyway (Enter in the field) adds no "Complete the verification challenge." line.
      // Mutation checked: the `if (!turnstile.failed)` guard removed → this line appears.
      const form = m.nodes().find((n) => n.tagName === 'FORM');
      const input = m.nodes().find((n) => n.tagName === 'INPUT' && m.props(n)?.type === 'email');
      await act(async () => { m.props(input).onChange({ target: { value: 'reader@example.invalid' } }); });
      await act(async () => { m.props(form).onSubmit({ preventDefault() {} }); });
      assert.doesNotMatch(m.text(), /Complete the verification challenge/);
    } finally { await m.unmount(); }
  });
}

test('without a site key nothing about verification is drawn', async () => {
  const m = await mountPage(React.createElement(NewsletterSignup, { variant: 'page', turnstileOptions: { siteKey: '', load: rejects } }), '/newsletter');
  try {
    await settle(m);
    assert.equal(alerts(m).filter((n) => m.props(n)['data-testid'] === 'verification-unavailable').length, 0);
  } finally { await m.unmount(); }
});
