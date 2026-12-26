/**
 * D11297 (#11297): My relationships and the link control in the Person Sheet, on stubbed reads. Synthetic people only.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/network_book_links_11297.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { followUpLine, linkFailure, readScope, writeScopedState } from '../src/pages/network/directory/directoryModel.js';
import { networkDirectoryApi } from '../src/lib/api/networkDirectory.js';

const h = React.createElement;
const person = (uid, name) => ({ uid, kind: 'person', name, geography: null, sectors: [], verification: 'unverified_source_claim', source: { name: 'Synthetic list', observed_at: '2026-11-19' } });
const contact = (id, name, extra = {}) => ({ book_kind: 'network_connections', book_record_id: id, name, organization: null, linked_at: '2026-12-26T10:00:00Z', open_follow_ups: 0, next_due_on: null, last_activity_at: null, ...extra });
const fail = (status, code) => Object.assign(new Error(code || 'synthetic'), { status, code });

let where = '';
function Where() { const l = useLocation(); where = l.pathname + l.search; return null; }

/** The page with a small working book: `state.links` is what the Worker holds. */
async function page(path, over = {}, { phone = false } = {}) {
  const restore = installDocument('', { focus: true });
  const oldMedia = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: phone, addEventListener() {}, removeEventListener() {} });
  document.querySelectorAll = () => [];
  const create = document.createElement.bind(document);
  document.createElement = (tag) => { const n = create(tag); n.querySelector = () => null; n.querySelectorAll = () => []; n.offsetParent = {}; return n; };
  const box = document.createElement('div');
  document.body.appendChild(box);
  const root = createRoot(box);
  const calls = [];
  const state = { links: [] };
  const base = {
    entries: async () => ({ entries: [person('per-1', 'Ada Example')], total: 137, next_cursor: null }),
    relationships: async () => ({ entries: state.links.length ? [{ ...person('per-1', 'Ada Example'), contacts: state.links }] : [], total: state.links.length ? 1 : 0, next_cursor: null, unavailable: { total: 0, contacts: [] } }),
    entry: async () => ({ entry: person('per-1', 'Ada Example'), affiliations: [] }),
    overlay: async () => ({ overlay: null }),
    personLinks: async () => ({ person_uid: 'per-1', contacts: state.links }),
    bookContacts: async () => ({ contacts: [{ ...contact('101', 'Ada E.'), linked: null }, { ...contact('102', 'Bo E.'), linked: { available: true, uid: 'per-2', name: 'Bo Example' } }, { ...contact('103', 'Cy E.'), linked: { available: false, uid: null, name: null } }], total: 41 }),
    linkContact: async (uid, c) => { state.links = [contact(c.book_record_id, c.name)]; return {}; },
    unlinkContact: async () => { state.links = []; return { removed: true }; },
    ...over,
  };
  const api = Object.fromEntries(Object.entries(base).map(([k, fn]) => [k, (...a) => { calls.push([k, ...a]); return fn(...a); }]));
  const { default: Page } = await import('../src/pages/network/NetworkPeoplePage.jsx');
  const el = h(React.Fragment, null, h(Where), h(Page, { api }));
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [path] }, h(Routes, null, h(Route, { path: '/network/people', element: el }), h(Route, { path: '/network/people/:uid', element: el })))));
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const props = (n) => Object.entries(n || {}).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const text = (n = box) => (n?.childNodes?.length ? n.childNodes.map((x) => text(x)).join('') : n?.textContent || '');
  const settle = () => act(async () => { await new Promise((r) => setImmediate(r)); });
  const button = (label) => walk(box).find((n) => n.tagName === 'BUTTON' && (props(n)['aria-label'] || text(n).trim()) === label);
  await settle();
  return {
    calls, state, text, button, props, settle,
    has: (attr) => walk(box).some((n) => props(n)[attr] !== undefined),
    scope: (label) => walk(box).find((n) => n.tagName === 'BUTTON' && text(n).startsWith(label)),
    async press(label) { const b = button(label); assert.ok(b, `no button “${label}”`); assert.ok(!props(b).disabled, `“${label}” is disabled`); await act(async () => props(b).onClick({})); await settle(); },
    async done() { await act(async () => root.unmount()); globalThis.matchMedia = oldMedia; restore(); },
  };
}

test('the scope is kept in the address with the search, and follow-ups never read a missing date as due', () => {
  assert.equal(writeScopedState({ scope: 'mine', q: 'ada', stack: ['eyJu'] }), '?scope=mine&q=ada&c=eyJu');
  assert.equal(writeScopedState({ scope: 'mine' }), '?scope=mine');
  assert.equal(writeScopedState({ q: 'ada' }), '?q=ada');
  assert.deepEqual([readScope('?scope=mine&q=a'), readScope('?scope=team'), readScope('')], ['mine', 'all', 'all']);
  assert.deepEqual([followUpLine({ open_follow_ups: 0 }), followUpLine({ open_follow_ups: 1 }), followUpLine({ open_follow_ups: 2, next_due_on: '2026-12-02' })], ['None', '1 open', '2 open · next due 2026-12-02']);
  assert.equal(linkFailure({ status: 403, code: 'support_session_refused' }).kind, 'refused');
  assert.match(linkFailure({ status: 500 }, 'write').text, /could not be confirmed/, 'a lost answer is not said to have changed nothing');
});

test('the client sends one confirmed contact, and names it when removing', async () => {
  const calls = [];
  const restore = installDocument();
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push([init.method || 'GET', String(url).replace(/^.*\/api/, '/api'), init.body && JSON.parse(init.body)]); return new Response('{}', { status: 200 }); };
  try {
    await networkDirectoryApi.relationships({ kind: 'mine', q: 'ada', cursor: null, limit: 50 });
    await networkDirectoryApi.bookContacts('');
    await networkDirectoryApi.personLinks('per/1');
    await networkDirectoryApi.linkContact('per-1', { ...contact('101', 'Ada E.'), book_kind: 'contacts' });
    await networkDirectoryApi.unlinkContact(contact('101', 'Ada E.'));
  } finally { globalThis.fetch = oldFetch; restore(); }
  assert.deepEqual(calls, [
    ['GET', '/api/network/directory/book-links?q=ada&limit=50', undefined],
    ['GET', '/api/network/directory/book-links/contacts', undefined],
    ['GET', '/api/network/directory/book-links/people/per%2F1', undefined],
    ['POST', '/api/network/directory/book-links', { person_uid: 'per-1', book_kind: 'contacts', book_record_id: '101', confirmed: true }],
    ['DELETE', '/api/network/directory/book-links/network_connections/101', undefined],
  ]);
});

test('both scopes show the server’s own total, Team relationships stays unavailable, and switching keeps the search', async () => {
  const t = await page('/network/people?q=ex', { relationships: async () => ({ entries: [], total: 1204, next_cursor: null, unavailable: { total: 0, contacts: [] } }) });
  try {
    assert.equal(t.text(t.scope('Discoverable people')), 'Discoverable people 137');
    assert.equal(t.text(t.scope('My relationships')), 'My relationships 1,204');
    assert.equal(t.props(t.scope('Team relationships')).disabled, true);
    assert.equal(t.text(t.scope('Team relationships')), 'Team relationships', 'no count');
    await act(async () => t.props(t.scope('My relationships')).onClick({}));
    await t.settle();
    assert.equal(where, '/network/people?scope=mine&q=ex');
    assert.equal(t.props(t.scope('My relationships'))['aria-pressed'], 'true');
    assert.equal(t.text(t.scope('Discoverable people')), 'Discoverable people 137');
  } finally { await t.done(); }
});

test('My relationships lists each person with the contacts linked to them, on desktop and phone', async () => {
  for (const phone of [false, true]) {
    const t = await page('/network/people?scope=mine', {
      relationships: async () => ({ entries: [{ ...person('per-1', 'Ada Example'), contacts: [contact('101', 'Ada E.', { organization: 'Alpha', open_follow_ups: 2, next_due_on: '2026-12-02', last_activity_at: '2026-10-28 09:00:00' }), contact('103', 'Ada (old)')] }], total: 1, next_cursor: null, unavailable: { total: 0, contacts: [] } }),
    }, { phone });
    try {
      assert.match(t.text(), /1 person you linked/);
      for (const s of ['Ada Example', 'Ada E. · Alpha', 'Ada (old)', '2 open · next due 2026-12-02', '2026-10-28']) assert.ok(t.text().includes(s), `${phone}: ${s}`);
      assert.match(t.text(), /Not recorded|not recorded/, 'no activity is not a date');
      assert.match(t.text(), /Saving someone does not add them here/);
      assert.ok(!t.has('data-unavailable-links'));
    } finally { await t.done(); }
  }
});

test('an unread My relationships is Unavailable, never 0 or empty; linking nobody is its own state', async () => {
  const t = await page('/network/people?scope=mine', { relationships: async () => { throw fail(500); } });
  try {
    assert.match(t.text(t.scope('My relationships')), /Unavailable/);
    assert.match(t.text(), /not a claim that you have linked nobody/);
    assert.ok(!t.has('data-mine-empty'));
  } finally { await t.done(); }
  const none = await page('/network/people?scope=mine');
  try { assert.ok(none.has('data-mine-empty')); assert.equal(none.text(none.scope('My relationships')), 'My relationships 0'); } finally { await none.done(); }
  const count = await page('/network/people', { relationships: async () => { throw fail(500); } });
  try { assert.match(count.text(count.scope('My relationships')), /Unavailable/); assert.match(count.text(), /Ada Example/, 'the directory still lists'); } finally { await count.done(); }
});

test('a contact is linked only after it is chosen and confirmed, then the count and the list follow', async () => {
  const t = await page('/network/people/per-1?scope=mine');
  const wrote = () => t.calls.filter(([k]) => k === 'linkContact' || k === 'unlinkContact');
  try {
    assert.ok(t.has('data-no-links'));
    await t.press('Link a contact');
    assert.match(t.text(), /3 of 41 contacts\. Search to narrow the list\./);
    assert.match(t.text(), /linked to Bo Example/);
    assert.match(t.text(), /linked to someone no longer in the directory/);
    assert.equal(t.button('Choose Bo E.'), undefined, 'a contact already linked cannot be chosen');
    await t.press('Choose Ada E.');
    assert.ok(t.has('data-confirm-link'));
    assert.match(t.text(), /Only you can see the link\. Nobody is contacted, and neither record changes\./);
    assert.deepEqual(wrote(), [], 'choosing writes nothing');
    await t.press('Yes, link them');
    assert.deepEqual(wrote().map(([k, uid, c]) => [k, uid, c.book_record_id]), [['linkContact', 'per-1', '101']]);
    assert.match(t.text(), /Linked Ada E\. to Ada Example\. Nobody was contacted\./);
    assert.ok(!t.has('data-confirm-link'));
    assert.equal(t.text(t.scope('My relationships')), 'My relationships 1');
    await t.press('Remove link to Ada E.');
    assert.equal(wrote().length, 2);
    assert.ok(t.has('data-no-links'));
    assert.equal(t.text(t.scope('My relationships')), 'My relationships 0');
  } finally { await t.done(); }
});

test('linking from the Discoverable list updates the My relationships count beside it', async () => {
  const t = await page('/network/people/per-1');
  try {
    assert.equal(t.text(t.scope('My relationships')), 'My relationships 0');
    await t.press('Link a contact'); await t.press('Choose Ada E.'); await t.press('Yes, link them');
    assert.equal(t.text(t.scope('My relationships')), 'My relationships 1');
  } finally { await t.done(); }
});

test('a refused link says why and keeps the choice; a support session is offered no control', async () => {
  const t = await page('/network/people/per-1', { linkContact: async () => { throw fail(409, 'contact_already_linked'); } });
  try {
    await t.press('Link a contact'); await t.press('Choose Ada E.'); await t.press('Yes, link them');
    assert.match(t.text(), /linked to someone else\. Remove that link first/);
    assert.ok(t.has('data-confirm-link'));
    assert.doesNotMatch(t.text(), /Nobody was contacted/);
  } finally { await t.done(); }
  const s = await page('/network/people/per-1', { personLinks: async () => { throw fail(403, 'support_session_refused'); } });
  try { assert.ok(s.has('data-links-refused')); assert.equal(s.button('Link a contact'), undefined); } finally { await s.done(); }
});

test('a link to a person no longer shown is outside the count and can be removed', async () => {
  let gone = false;
  const t = await page('/network/people?scope=mine', {
    relationships: async () => ({ entries: [], total: 0, next_cursor: null, unavailable: gone ? { total: 0, contacts: [] } : { total: 1, contacts: [contact('101', 'Ada E.')] } }),
    unlinkContact: async () => { gone = true; return { removed: true }; },
  });
  try {
    assert.match(t.text(), /1 of your contacts is linked to someone the directory no longer shows/);
    assert.equal(t.text(t.scope('My relationships')), 'My relationships 0');
    await t.press('Remove link from Ada E.');
    assert.equal(t.calls.find(([k]) => k === 'unlinkContact')[1].book_record_id, '101');
    assert.ok(!t.has('data-unavailable-links'));
  } finally { await t.done(); }
});
