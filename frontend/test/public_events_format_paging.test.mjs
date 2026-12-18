/**
 * D10480 (#10480) — the public events page (`PublicEventsPage.jsx`) asks the
 * Worker for the chosen format instead of filtering a loaded page, restarts
 * paging when the format changes, offers Load more from the reply's exact
 * `total`, and reads a picked date in the viewer's own zone.
 *
 * Mounted on a stubbed `fetch`; every title is invented.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/public_events_format_paging.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import * as page from '../src/pages/events/PublicEventsPage.jsx';

const h = React.createElement;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const API = '/api/public/events';
const ev = (i, kind = 'virtual') => ({
  id: i, slug: `ev-${i}`, title: `Invented event ${i}`, type: 'workshop', location_kind: kind,
  starts_at: `2091-0${1 + (i % 9)}-1${i % 10}T10:00:00Z`, timezone: 'UTC', price_cents: 0,
});

/** Every events read is recorded; `answer(params)` builds its reply. */
async function mount(answer) {
  const restore = installDocument();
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
  globalThis.fetch = async (u) => {
    const url = new URL(String(u), 'http://x');
    if (url.pathname !== API) return json({});
    const params = Object.fromEntries(url.searchParams);
    reads.push(params);
    return json(answer(params));
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async (n = 8) => { for (let i = 0; i < n; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: ['/events'] }, h(Routes, null, h(Route, { path: '/events', element: h(page.default) })))); });
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const textOf = (n) => (n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1];
  const byLabel = (label) => walk(container).find((n) => props(n)?.['aria-label'] === label);
  return {
    reads,
    text: () => textOf(container),
    hasButton: (label) => walk(container).some((n) => n.tagName === 'BUTTON' && textOf(n).trim() === label),
    async change(label, value) {
      const el = byLabel(label);
      assert.ok(el, `no control labelled ${label}`);
      await act(async () => { props(el).onChange({ target: { value } }); });
      await settle();
    },
    async click(label) {
      const btn = walk(container).find((n) => n.tagName === 'BUTTON' && textOf(n).trim() === label);
      assert.ok(btn, `no ${label} button`);
      await act(async () => { props(btn).onClick(); });
      await settle();
    },
    async unmount() {
      await act(async () => root.unmount());
      globalThis.fetch = previous.fetch; globalThis.matchMedia = previous.matchMedia; console.error = previous.error;
      restore();
    },
  };
}

test('the format goes to the server, and changing it restarts paging from the top', async () => {
  const m = await mount((p) => {
    const offset = Number(p.offset || 0);
    if (p.format === 'virtual') return { events: [ev(900, 'virtual')], total: 1 };
    return { events: Array.from({ length: 50 }, (_, i) => ev(offset + i, i % 2 ? 'virtual' : 'in_person')), total: 120 };
  });
  try {
    assert.ok(!('format' in m.reads[0]), 'no format is sent until one is chosen');
    await m.click('Load more events');
    assert.equal(m.reads.at(-1).offset, '50', 'Load more asks for the next page');
    await m.change('Event format', 'online');
    const last = m.reads.at(-1);
    assert.equal(last.format, 'virtual', 'the page’s "Online" is the Worker’s virtual');
    assert.equal(last.offset, '0', 'a format change restarts from the top');
    assert.ok(m.text().includes('Invented event 900'));
    assert.ok(!m.text().includes('Invented event 1 '), 'the earlier pages are gone, not filtered in place');
    assert.ok(!m.hasButton('Load more events'), 'one matching event of one: nothing more to load');
  } finally { await m.unmount(); }
});

test('Load more follows the exact total, not the page length', async () => {
  // A full page of 50 with total 50: the old rule offered Load more for an empty second page.
  const full = await mount(() => ({ events: Array.from({ length: 50 }, (_, i) => ev(i)), total: 50 }));
  try { assert.ok(!full.hasButton('Load more events'), 'all 50 of 50 are drawn'); } finally { await full.unmount(); }
  // A short page that is not the end (the server capped the page): total says more remain.
  const short = await mount(() => ({ events: Array.from({ length: 30 }, (_, i) => ev(i)), total: 80 }));
  try { assert.ok(short.hasButton('Load more events'), '30 of 80 drawn'); } finally { await short.unmount(); }
});

test('hasMoreEvents reads total, and falls back to a full page only when no total came back', () => {
  assert.equal(page.hasMoreEvents({ offset: 0, pageLength: 50, total: 50, pageSize: 50 }), false);
  assert.equal(page.hasMoreEvents({ offset: 50, pageLength: 20, total: 71, pageSize: 50 }), true);
  assert.equal(page.hasMoreEvents({ offset: 50, pageLength: 21, total: 71, pageSize: 50 }), false);
  assert.equal(page.hasMoreEvents({ offset: 0, pageLength: 50, total: undefined, pageSize: 50 }), true);
  assert.equal(page.hasMoreEvents({ offset: 0, pageLength: 12, total: null, pageSize: 50 }), false);
});

test('a picked date is sent with the viewer’s zone; no date sends no zone', async () => {
  const m = await mount(() => ({ events: [], total: 0 }));
  try {
    assert.ok(!('tz' in m.reads[0]));
    await m.change('From date', '2091-03-01');
    const last = m.reads.at(-1);
    assert.equal(last.from, '2091-03-01');
    assert.equal(last.tz, page.viewerTimeZone());
    assert.ok(last.tz.length > 0);
  } finally { await m.unmount(); }
});

test('no client-side format filter is left in the page', () => {
  const src = readFileSync('frontend/src/pages/events/PublicEventsPage.jsx', 'utf8');
  assert.doesNotMatch(src, /events\.filter\(\(ev\) => eventFormat\(ev\)/);
  assert.doesNotMatch(src, /visibleEvents/);
  assert.doesNotMatch(src, /no total/i, 'the comment that said the endpoint has no total is gone');
  assert.doesNotMatch(src, /not a server-side filter/i, 'the comment that said format is client-side is gone');
});
