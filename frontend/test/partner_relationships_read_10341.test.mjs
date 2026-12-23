/**
 * #10341: a failed read of the firm's relationship book is never drawn as an empty book. Every record is made up.
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/partner_relationships_read_10341.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { RelationshipsPanel } from '../src/pages/RelationshipsPage.jsx';

const h = React.createElement;
const json = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });

async function mount(handle) {
  const restore = installDocument();
  localStorage.setItem('user', JSON.stringify({ id: 90, role: 'partner', name: 'Ada' }));
  const previous = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia };
  const seen = [];
  globalThis.fetch = async (u, init = {}) => {
    const url = new URL(String(u), 'http://x');
    const call = { method: (init.method || 'GET').toUpperCase(), path: url.pathname, query: url.search };
    seen.push(call);
    return handle(call);
  };
  globalThis.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async () => { for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  await act(async () => root.render(h(MemoryRouter, null, h(RelationshipsPanel))));
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1];
  const byTestId = (id) => walk(document.body).find((n) => props(n)?.['data-testid'] === id);
  // The tile whose label is `label`: the label's parent box.
  const tile = (label) => textOf(walk(document.body).find((n) => n.nodeType === 1
    && textOf(n) === label && n.parentNode && props(n.parentNode)?.className?.includes('rounded-[10px]'))?.parentNode);
  return {
    seen, text: () => textOf(document.body), byTestId, textOf, tile,
    async press(re, within = document.body) {
      const b = walk(within).find((n) => typeof props(n)?.onClick === 'function' && re.test(textOf(n)));
      assert.ok(b, `no button ${re}`);
      await act(async () => { await props(b).onClick({ preventDefault() {} }); }); await settle();
    },
    async close() { await act(async () => root.unmount()); Object.assign(globalThis, previous); restore(); },
  };
}

const COUNTED = ['Contacts', 'Unassigned', 'Platform-sourced'];
const CONTACT = { uid: 'c1', name: 'Invented Person', organization: 'Kite Labs', role_title: 'CFO', source: 'firm', firm_owner: null, last_interaction_at: null, interaction_count: 0 };
const OWNERS = { items: [{ user_id: 90, name: 'Ada', is_me: true }] };

/** Answers each book read with the next of `books` ('fail' is a 500), then repeats the last. */
function world(books, owners = OWNERS) {
  let n = 0;
  return async (c) => {
    if (c.path === '/api/partnernet/book/owners') return owners === 'fail' ? json({ detail: 'x' }, 500) : json(owners);
    if (c.path === '/api/partnernet/book') {
      const b = books[Math.min(n, books.length - 1)]; n += 1;
      return b === 'fail' ? json({ detail: 'The book store is down.' }, 500) : json(b);
    }
    return json({});
  };
}

test('a failed book read: every counted tile is unavailable, no zero, and the table says it could not be read', async () => {
  const m = await mount(world(['fail']));
  try {
    for (const label of COUNTED) {
      assert.match(m.tile(label), /Unavailable.*Not counted: your book could not be read\./, label);
      assert.doesNotMatch(m.tile(label), /\d/, `${label} shows no figure`);
    }
    assert.doesNotMatch(m.text(), /across 0 organizations|Your book is empty/);
    const box = m.textOf(m.byTestId('relationship-book-unreadable'));
    assert.match(box, /Your book could not be read\. ?That is not a sign that it is empty\. The book store is down\./);
    assert.match(m.tile('Firm-wide warmth score'), /Not recorded/, 'a figure that never exists is not a failed read');
  } finally { await m.close(); }
});

test('Try again reads the book again, and the figures come back', async () => {
  const m = await mount(world(['fail', { items: [CONTACT] }]));
  try {
    await m.press(/Try again/, m.byTestId('relationship-book-unreadable'));
    assert.equal(m.seen.filter((c) => c.path === '/api/partnernet/book').length, 2);
    assert.equal(m.byTestId('relationship-book-unreadable'), undefined);
    assert.match(m.tile('Contacts'), /^Contacts1across 1 organization$/);
    assert.match(m.text(), /Invented Person/);
  } finally { await m.close(); }
});

test('a book that answered with nothing keeps its zeros and its empty sentence', async () => {
  const m = await mount(world([{ items: [] }]));
  try {
    assert.match(m.tile('Contacts'), /^Contacts0across 0 organizations$/);
    assert.match(m.text(), /Your book is empty\./);
    assert.doesNotMatch(m.text(), /could not be read/);
  } finally { await m.close(); }
});

test('a failed roster read alone leaves the counts standing', async () => {
  const m = await mount(world([{ items: [CONTACT] }], 'fail'));
  try {
    assert.match(m.tile('Contacts'), /^Contacts1across/);
    assert.match(m.text(), /The firm roster could not be read, so ownership cannot be changed here\./);
    assert.equal(m.byTestId('relationship-book-unreadable'), undefined);
  } finally { await m.close(); }
});
