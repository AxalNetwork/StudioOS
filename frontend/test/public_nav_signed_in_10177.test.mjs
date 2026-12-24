/**
 * D10177 (#10177, the owner's answer A): the public header's primary button follows the session.
 *
 * Mounted under the real AuthProvider with a synthetic account and a stubbed `/me`, so the three states come
 * from the provider's own rules, not from a hand-built context:
 *   - signed out (nothing remembered, no sign-in marker) → "Create account →" to /register;
 *   - signed in (an account remembered) → "Open workspace →" to /dashboard, also while `/me` re-checks it;
 *   - the account still being read with no remembered user (`?magic=ok`, the email link's bootstrap) → neither,
 *     then the answer decides.
 * D7005 (#7005): "Sign in" is drawn only for a signed-out visitor, because `/login` ends a signed-in one's session.
 * Nothing else in the header changes: the doors, Network, Pricing and the menu button are the same in every state.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { api } from '../src/lib/api.js';
import { AuthProvider } from '../src/hooks/useAuthSync.jsx';
import PublicNav, { primaryAction } from '../src/components/PublicNav.jsx';
import { SITE_ACTIONS } from '../src/lib/siteLinks.js';

const h = React.createElement;
const MEMBER = { id: 9101, email: 'member@example.test', role: 'investor', full_name: 'Synthetic Member' };

async function mount({ remembered = null, search = '', me = async () => remembered } = {}) {
  const getMe = api.getMe;
  const fetchBefore = globalThis.fetch;
  const restore = installDocument(search);
  globalThis.fetch = async () => Response.json({});
  let calls = 0;
  api.getMe = (...a) => { calls += 1; return me(...a); };
  if (remembered) localStorage.setItem('user', JSON.stringify(remembered));
  const box = document.createElement('div'); document.body.appendChild(box);
  const root = createRoot(box);
  const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r)); });
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: [`/${search}`] }, h(AuthProvider, null, h(PublicNav)))); });
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n || {}).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const text = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(text).join('') : n.textContent || '');
  const actions = () => walk(box).find((n) => pr(n).className === 'ax-nav-actions');
  const primary = () => walk(actions()).filter((n) => n.tagName === 'A' && /ax-btn-primary/.test(pr(n).className || ''));
  // Everything in the header except the primary button: its links' targets and every control's text.
  const rest = () => walk(box)
    .filter((n) => (n.tagName === 'A' || n.tagName === 'BUTTON') && !/ax-btn-primary/.test(pr(n).className || ''))
    .map((n) => `${n.tagName}:${pr(n).to ?? pr(n).href ?? ''}:${text(n)}`);
  return {
    primary, rest, settle, calls: () => calls, text: () => text(box),
    async close() { await act(async () => root.unmount()); restore(); globalThis.fetch = fetchBefore; api.getMe = getMe; },
  };
}

const describe = (w) => w.primary().map((n) => [Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))[1].href]);
const words = (n) => (n.childNodes?.length ? n.childNodes.map(words).join('') : n.textContent || '');
const label = (w) => w.primary().map(words);

test('a signed-out visitor keeps "Create account →" to /register', async () => {
  const w = await mount();
  try {
    await w.settle();
    assert.deepEqual(label(w), ['Create account →']);
    assert.deepEqual(describe(w).map(([to]) => to), [SITE_ACTIONS.apply]);
    assert.doesNotMatch(w.text(), /Open workspace/);
    assert.equal(w.calls(), 0, 'nothing remembered and no sign-in marker: the provider asks /me nothing');
  } finally { await w.close(); }
});

test('a signed-in visitor sees "Open workspace →" to /dashboard, during and after the re-check', async () => {
  let answer;
  const w = await mount({ remembered: MEMBER, me: () => new Promise((r) => { answer = r; }) });
  try {
    // The provider re-checks the remembered account on mount; the button is already the member's.
    assert.equal(w.calls(), 1);
    assert.deepEqual(label(w), ['Open workspace →']);
    assert.deepEqual(describe(w).map(([to]) => to), ['/dashboard']);
    await act(async () => answer(MEMBER));
    await w.settle();
    assert.deepEqual(label(w), ['Open workspace →']);
    assert.doesNotMatch(w.text(), /Create account/);
  } finally { await w.close(); }
});

test('while the account is read with nothing remembered, the header shows neither label', async () => {
  for (const outcome of ['member', 'refused']) {
    let answer;
    const w = await mount({ search: '?magic=ok', me: () => new Promise((resolve, reject) => { answer = outcome === 'member' ? () => resolve(MEMBER) : () => reject(new Error('Session expired')); }) });
    try {
      assert.equal(w.calls(), 1, 'the email link forces one /me');
      assert.deepEqual(label(w), [], `${outcome}: no primary button while /me is open`);
      assert.doesNotMatch(w.text(), /Create account|Open workspace|Sign in/);
      await act(async () => answer());
      await w.settle();
      assert.deepEqual(label(w), [outcome === 'member' ? 'Open workspace →' : 'Create account →'], `${outcome}: the answer decides`);
    } finally { await w.close(); }
  }
});

test('only "Sign in" leaves the header for a member; nothing else changes between the states', async () => {
  const out = await mount(); await out.settle();
  const signedOut = out.rest(); await out.close();
  const inn = await mount({ remembered: MEMBER }); await inn.settle();
  const signedIn = inn.rest(); await inn.close();
  assert.ok(signedOut.some((r) => r === `A:${SITE_ACTIONS.signIn}:Sign in`), 'Sign in is part of what is compared');
  assert.ok(signedOut.some((r) => /^BUTTON:.*Network/.test(r)), 'the Network trigger is part of what is compared');
  assert.ok(!signedIn.some((r) => r.includes(SITE_ACTIONS.signIn)), 'a member is never offered /login, which would sign them out');
  assert.deepEqual(signedIn, signedOut.filter((r) => r !== `A:${SITE_ACTIONS.signIn}:Sign in`));
});

test('primaryAction: a remembered user wins over a pending read; a pending read with no user shows nothing', () => {
  assert.deepEqual(primaryAction({ user: MEMBER, loading: true, oauthBootstrapping: true }), { to: '/dashboard', label: 'Open workspace →' });
  assert.equal(primaryAction({ user: null, loading: true }), null);
  assert.equal(primaryAction({ user: null, oauthBootstrapping: true }), null);
  assert.deepEqual(primaryAction({ user: null, loading: false, oauthBootstrapping: false }), { to: '/register', label: 'Create account →' });
  assert.deepEqual(primaryAction(), { to: '/register', label: 'Create account →' });
});
