/**
 * D10479 (#10479) — the public Directory (`PublicDirectoryPage.jsx`) draws
 * only the latest read, sends only the filter the Worker applies, and shows
 * the cap when the read returned only its first rows.
 *
 *   - with one search held, a later search and then an emptied box leave only
 *     the last response on the page; a held response that lands late is dropped
 *     (D7011: the search box is drawn once the directory is known to list someone,
 *     and Enter searches at once);
 *   - no Category, Capacity, Pricing tier or Max hourly rate control is drawn,
 *     and no read sends `category`, `capacity`, `pricing`, `verified_only` or
 *     `rate_max`;
 *   - a capped read says "Showing the first 200 of N listed".
 *
 * Mounted on a stubbed `fetch`; every name is invented.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/public_directory_latest_wins.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import * as directory from '../src/pages/PublicDirectoryPage.jsx';

const PublicDirectoryPage = directory.default;
const directoryCapLine = (d) => directory.directoryCapLine(d);

const h = React.createElement;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const row = (slug, name) => ({ slug, name, company: null, headline: null, categories: [], kyb_verified: false, featured: false });
const API = '/api/public/partners';
const UNSUPPORTED = ['category', 'capacity', 'pricing', 'verified_only', 'rate_max'];

/** Each partners read waits on its own gate; `release(i, body)` answers read i. */
async function mount() {
  const restore = installDocument('', { focus: true });
  const html = document.documentElement;
  html.classList = { contains: () => false, add() {}, remove() {}, toggle() {} };
  html.dataset = {};
  const make = document.createElement;
  document.createElement = (tag) => Object.assign(make(tag), { remove() { this.parentNode?.removeChild(this); } });
  document.head = document.createElement('head');
  document.head.querySelector = () => null;
  document.head.querySelectorAll = () => [];
  const previous = { matchMedia: globalThis.matchMedia, error: console.error, fetch: globalThis.fetch };
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  console.error = () => {};
  const reads = [];
  globalThis.fetch = (u) => {
    const url = new URL(String(u), 'http://x');
    if (url.pathname !== API) return Promise.resolve(json({}));
    let resolve;
    const p = new Promise((r) => { resolve = r; });
    reads.push({ params: Object.fromEntries(url.searchParams), resolve });
    return p;
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async (n = 8) => { for (let i = 0; i < n; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: ['/directory'] }, h(Routes, null, h(Route, { path: '/directory', element: h(PublicDirectoryPage) })))); });
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const textOf = (n) => (n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1];
  const find = (pred, what) => { const el = walk(container).find(pred); assert.ok(el, `no ${what}`); return el; };
  return {
    reads,
    settle,
    text: () => textOf(container),
    nodes: () => walk(container),
    async release(i, body) { await act(async () => { reads[i].resolve(json(body)); }); await settle(); },
    /** Types, then Enter: the search goes out at once, not after the typing delay. */
    async search(value) {
      const box = () => find((n) => n.tagName === 'INPUT' && props(n)?.['aria-label'] === 'Search the directory', 'search box');
      await act(async () => { props(box()).onChange({ target: { value } }); });
      await act(async () => { props(box()).onKeyDown({ key: 'Enter' }); });
      await settle(2);
    },
    async click(label) {
      const btn = find((n) => n.tagName === 'BUTTON' && textOf(n).trim() === label, `${label} button`);
      await act(async () => { props(btn).onClick(); });
      await settle(2);
    },
    hasButton: (label) => walk(container).some((n) => n.tagName === 'BUTTON' && textOf(n).trim() === label),
    async unmount() {
      await act(async () => root.unmount());
      globalThis.fetch = previous.fetch; globalThis.matchMedia = previous.matchMedia; console.error = previous.error;
      restore();
    },
  };
}

const FIRST = { partners: [row('p-first', 'First Read Example')], total: 1 };

test('with a search held, a later search and then an emptied box leave only the last response', async () => {
  const m = await mount();
  try {
    assert.equal(m.reads.length, 1, 'the page reads once on mount');
    await m.release(0, FIRST);
    await m.search('counsel');
    assert.deepEqual(m.reads[1].params, { q: 'counsel' });
    await m.search('ledger');
    assert.deepEqual(m.reads[2].params, { q: 'ledger' });
    await m.search('');
    assert.deepEqual(m.reads[3].params, {});

    // The last read answers first; the two held searches land late and are dropped.
    await m.release(3, { partners: [row('p-wren', 'Wren Example')], total: 1 });
    assert.ok(m.text().includes('Wren Example'));
    await m.release(2, { partners: [row('p-search', 'Search Result Example')], total: 1 });
    await m.release(1, { partners: [], total: 0 });
    assert.ok(m.text().includes('Wren Example'), 'the last response stays');
    assert.ok(!m.text().includes('Search Result Example'), 'a superseded search never replaces the last response');
    assert.ok(!m.text().includes('No listing matches'), 'nor does a superseded empty one');
    assert.ok(!m.text().includes('Loading directory'), 'a late response does not leave the page loading');
  } finally { await m.unmount(); }
});

test('a held read that fails late does not replace the last response with an error', async () => {
  const m = await mount();
  try {
    await m.release(0, FIRST);
    await m.search('held');
    await m.search('vell');
    await m.release(2, { partners: [row('p-vell', 'Vell Example')], total: 1 });
    await act(async () => { m.reads[1].resolve(json({ error: 'partners_unreadable', message: 'Unreadable: the partner directory could not be read.' }, 400)); });
    await m.settle();
    assert.ok(m.text().includes('Vell Example'));
    assert.ok(!m.text().includes('We could not load this list'), 'a superseded failure is not drawn');
  } finally { await m.unmount(); }
});

test('a superseded response landing first leaves the page loading the latest read', async () => {
  const m = await mount();
  try {
    await m.release(0, FIRST);
    await m.search('stale');
    await m.search('quint');
    // The first search lands while the second is still out: it must not end the loading state.
    await m.release(1, { partners: [row('p-stale', 'Stale Example')], total: 1 });
    assert.ok(m.text().includes('Loading directory'), 'loading follows the latest request');
    assert.ok(!m.text().includes('No one is listed'), 'a superseded read does not draw an empty directory');
    assert.ok(!m.text().includes('Stale Example'));
    await m.release(2, { partners: [row('p-quint', 'Quint Example')], total: 1 });
    assert.ok(m.text().includes('Quint Example'));
    assert.ok(!m.text().includes('Loading directory'));
  } finally { await m.unmount(); }
});

test('Try again re-reads, and only its response is drawn', async () => {
  const m = await mount();
  try {
    await m.release(0, FIRST);
    await m.search('lowe');
    await act(async () => { m.reads[1].resolve(json({ error: 'filter_unsupported', message: 'Refused.' }, 400)); });
    await m.settle();
    assert.ok(m.hasButton('Try again'));
    await m.click('Try again');
    assert.deepEqual(m.reads[2].params, { q: 'lowe' }, 'Try again repeats the last read');
    await m.release(2, { partners: [row('p-lowe', 'Lowe Example')], total: 1 });
    assert.ok(m.text().includes('Lowe Example'));
  } finally { await m.unmount(); }
});

test('no unsupported filter control is drawn and no read sends one', async () => {
  const m = await mount();
  try {
    await m.release(0, { partners: [row('p-a', 'Alder Example')], total: 1 });
    assert.ok(!m.hasButton('Filters'), 'no Filters toggle: its panel would hold no control');
    for (const label of ['Category', 'Capacity', 'Pricing tier', 'Max hourly rate (USD)']) {
      assert.ok(!m.text().includes(label), `${label} is not drawn`);
    }
    assert.ok(!m.nodes().some((n) => n.tagName === 'SELECT'), 'no select control');
    await m.search('alder');
    await m.release(1, { partners: [], total: 0 });
    await m.click('Clear filters');
    assert.equal(m.reads.length, 3);
    for (const r of m.reads) {
      for (const k of UNSUPPORTED) assert.ok(!(k in r.params), `no read sends ${k}: ${JSON.stringify(r.params)}`);
    }
  } finally { await m.unmount(); }
});

test('a capped read says it shows the first rows of the exact total; an uncapped one draws no count', async () => {
  assert.equal(directoryCapLine({ total: 201, capped: true, cap: 200 }), 'Showing the first 200 of 201 listed. Search to find the rest.');
  assert.equal(directoryCapLine({ total: 3 }), '', 'D7011: no count beside the rows');
  assert.equal(directoryCapLine({ total: 3, capped: false, cap: 200 }), '', 'nor when the read was not cut short');
  assert.equal(directoryCapLine({ capped: true, cap: 200 }), '', 'no total, no line');
  assert.equal(directoryCapLine(null), '');

  const m = await mount();
  try {
    const partners = Array.from({ length: 200 }, (_, i) => row(`p-${i}`, `Partner ${i} Example`));
    await m.release(0, { partners, total: 1203, capped: true, cap: 200 });
    assert.ok(m.text().includes('Showing the first 200 of 1,203 listed'), m.text().slice(0, 400));
  } finally { await m.unmount(); }
});
