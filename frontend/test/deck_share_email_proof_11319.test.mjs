// D11319 (#11319): after a deck-link signup the viewer confirms their email address and carries on in the same page; a
// viewer who is signed in starts at the NDA.
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { mountForm, propsOf, textOf } from './_form_d695.mjs';
import { api } from '../src/lib/api.js';

const EMAIL = 'viewer.11319@example.invalid';

async function open(t, over = {}) {
  const calls = [];
  const mocks = {
    deckShareContext: async () => ({ viewer: null }),
    deckShareSignup: async (_t, body) => { calls.push(['signup', body.email, body.role]); return { ok: true, requires_verification: true }; },
    magicStart: async (email, opts) => { calls.push(['link', email, opts]); return {}; },
    ...over,
  };
  for (const [k, v] of Object.entries(mocks)) { const was = api[k]; api[k] = v; t.after(() => { api[k] = was; }); }
  const { default: Modal } = await import('../src/components/ShareViewerSignupModal.jsx');
  const ui = await mountForm(React.createElement(Modal, { category: 'fundraising', shareToken: 'synthetic', projectName: 'Synthetic venture', onClose() {} }));
  t.after(() => ui.unmount());
  const w = globalThis.window;
  const was = [w.addEventListener, w.removeEventListener];
  const focus = new Set();
  w.addEventListener = (type, fn) => { if (type === 'focus') focus.add(fn); };
  w.removeEventListener = (type, fn) => { if (type === 'focus') focus.delete(fn); };
  t.after(() => { [w.addEventListener, w.removeEventListener] = was; });
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const nodes = () => walk(ui.body);
  const fill = async (type, value) => { const n = nodes().find((x) => x.tagName === 'INPUT' && propsOf(x).type === type); assert.ok(n, type); await act(async () => propsOf(n).onChange({ target: { value } })); };
  return {
    calls, fill, focus: () => act(async () => { for (const fn of [...focus]) await fn(); }), text: () => textOf(ui.body),
    focusNow: () => { for (const fn of [...focus]) fn(); }, links: () => nodes().filter((n) => n.tagName === 'A'),
    submit: () => act(async () => propsOf(nodes().find((n) => n.tagName === 'FORM')).onSubmit({ preventDefault() {} })),
    click: (label) => act(async () => propsOf(nodes().find((n) => n.tagName === 'BUTTON' && textOf(n).trim() === label)).onClick()),
  };
}

test('a new viewer signs up, is sent a link and is told to open it and come back; the NDA is not offered yet', async (t) => {
  const ui = await open(t);
  assert.match(ui.text(), /Join the Axal VC network/);
  await ui.fill('email', ` ${EMAIL} `);
  await ui.submit();
  assert.deepEqual(ui.calls, [['signup', ` ${EMAIL} `, 'investor'], ['link', EMAIL, { purpose: 'signup' }]]);
  assert.match(ui.text(), /Check your email/);
  assert.match(ui.text(), new RegExp(EMAIL.replace('.', '\\.')));
  assert.doesNotMatch(ui.text(), /I agree/);
  await ui.click('Send the link again');
  assert.equal(ui.calls.length, 3);
  assert.match(ui.text(), /We sent a new link/);
});

for (const how of ['coming back to the page', 'pressing Continue']) test(`${how} carries on at the NDA once the link has signed the viewer in`, async (t) => {
  let viewer = null;
  const ui = await open(t, { deckShareContext: async () => ({ viewer }) });
  await ui.fill('email', EMAIL);
  await ui.submit();
  await ui.focus();
  assert.match(ui.text(), /Check your email/);
  assert.doesNotMatch(ui.text(), /not signed in yet/, 'coming back to the page alone raises no error');
  await ui.click("I've signed in, continue");
  assert.match(ui.text(), /You are not signed in yet/);
  viewer = { name: 'Synthetic Viewer', email: EMAIL };
  if (how === 'pressing Continue') await ui.click("I've signed in, continue"); else await ui.focus();
  assert.match(ui.text(), /I agree — record acceptance/);
  assert.doesNotMatch(ui.text(), /not signed in yet/);
});

test('a link that could not be sent says so and can be sent again', async (t) => {
  let fail = true;
  const ui = await open(t, { magicStart: async () => { if (fail) throw new Error('Synthetic mail refusal'); return {}; } });
  await ui.fill('email', EMAIL);
  await ui.submit();
  assert.match(ui.text(), /Check your email/);
  assert.match(ui.text(), /Synthetic mail refusal/);
  fail = false;
  await ui.click('Send the link again');
  assert.doesNotMatch(ui.text(), /Synthetic mail refusal/);
  assert.match(ui.text(), /We sent a new link/);
});

test('a signed-in viewer starts at the NDA and accepts it as themselves', async (t) => {
  const accepted = [];
  const ui = await open(t, {
    deckShareContext: async () => ({ viewer: { name: 'Synthetic Viewer', email: EMAIL } }),
    deckShareNda: async (_t, body) => { accepted.push(body.signed_by); return { document_id: 1, data_room_access_granted: false }; },
    deckShareDealPack: async () => ({ documents: [] }),
  });
  assert.doesNotMatch(ui.text(), /Join the Axal VC network/);
  await ui.click('I agree — record acceptance');
  assert.deepEqual(accepted, ['Synthetic Viewer']);
  assert.equal(ui.calls.length, 0, 'a signed-in viewer was asked to sign up');
});

test('when who is signed in cannot be read, the signup form is drawn', async (t) => {
  const ui = await open(t, { deckShareContext: async () => { throw new Error('Synthetic outage'); } });
  assert.match(ui.text(), /Join the Axal VC network/);
});

test('a viewer whose address already has an account gets a sign-in link here, without leaving the deck', async (t) => {
  let viewer = null;
  const ui = await open(t, {
    deckShareContext: async () => ({ viewer }),
    deckShareSignup: async () => { throw Object.assign(new Error('Account exists'), { status: 409, data: { requires_login: true } }); },
  });
  await ui.fill('email', EMAIL);
  await ui.submit();
  const other = ui.links().find((n) => /^\/login/.test(propsOf(n).href));
  assert.equal(propsOf(other).target, '_blank', 'signing in another way leaves the deck page');
  await ui.click('Email me a sign-in link');
  assert.match(ui.text(), /Check your email/);
  await ui.click('Send the link again');
  assert.deepEqual(ui.calls, [['link', EMAIL, { purpose: 'signin' }], ['link', EMAIL, { purpose: 'signin' }]]);
  viewer = { name: 'Synthetic Viewer', email: EMAIL };
  await ui.focus();
  assert.match(ui.text(), /I agree — record acceptance/);
});

test('signing in from the other tab carries on here too', async (t) => {
  let viewer = null;
  const ui = await open(t, {
    deckShareContext: async () => ({ viewer }),
    deckShareSignup: async () => { throw Object.assign(new Error('Account exists'), { status: 409, data: { requires_login: true } }); },
  });
  await ui.fill('email', EMAIL);
  await ui.submit();
  viewer = { name: 'Synthetic Viewer', email: EMAIL };
  await ui.focus();
  assert.match(ui.text(), /I agree — record acceptance/);
});

test('a late sign-in answer does not pull a viewer back from the step after the NDA', async (t) => {
  let viewer = null; let late = null;
  const ui = await open(t, {
    deckShareContext: () => (late ? late.promise : Promise.resolve({ viewer })),
    deckShareNda: async () => ({ document_id: 1, data_room_access_granted: false }),
    deckShareDealPack: async () => ({ documents: [] }),
  });
  await ui.fill('email', EMAIL);
  await ui.submit();
  viewer = { name: 'Synthetic Viewer', email: EMAIL };
  late = Promise.withResolvers();
  const slow = late;
  ui.focusNow();
  late = null;
  await ui.click("I've signed in, continue");
  await ui.click('I agree — record acceptance');
  await act(async () => { slow.resolve({ viewer }); await slow.promise; });
  assert.doesNotMatch(ui.text(), /I agree — record acceptance/);
});
