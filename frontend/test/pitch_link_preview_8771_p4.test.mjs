/**
 * D8771 part 4 (#8771; PTX05, PTX08) — from a finished export to the recipient's view of the same version.
 *
 *   The completed export offers "Preview v7 as an investor link". It opens Share on that version, not on the
 *   deck's current one, and Share's own preview reads the cards the link would send for it, with the investor
 *   copy's settings: the appendix on, speaker notes off.
 *
 * The deck and its figures are invented.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/pitch_link_preview_8771_p4.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { readCounter, waitForAct } from './_waitUntil.mjs';
import '../src/pages/raise/pitch/PitchPresent.jsx'; // the preview loads its card renderer lazily
import { DeckHomeSheets } from '../src/pages/raise/pitch/StudioHome.jsx';
import ExportDialog from '../src/pages/raise/pitch/ExportDialog.jsx';

const h = React.createElement;
const card = (n) => ({ uid: `c${n}`, title: `Card ${n}`, notes: n === 2 ? 'Private: the lead has not confirmed yet.' : undefined, blocks: [{ id: `t${n}`, kind: 'text', style: 'paragraph', text: `Line ${n}`, grid: { c1: 1, c2: 12, r1: 2, r2: 3 } }] });
const CARDS = [card(1), card(2), card(3)];
const V7 = { id: 10, project_id: 3, version: 7, title: 'Seed deck', is_current: 0, created_at: '2026-11-20 10:00:00' };
const V8 = { id: 11, project_id: 3, version: 8, title: 'Seed deck', is_current: 1, created_at: '2026-11-21 10:00:00' };
const json = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body), blob: async () => new Blob([]) });
const file = () => ({ ok: true, status: 200, headers: { get: (k) => (k === 'X-Content-SHA256' ? 'b'.repeat(64) : null) }, json: async () => null, blob: async () => new Blob(['PK']) });

async function mounted(el) {
  const restore = installDocument();
  const previous = { fetch: globalThis.fetch, createObjectURL: URL.createObjectURL };
  const requests = [];
  URL.createObjectURL = () => 'blob:x';
  const reads = readCounter();
  globalThis.fetch = reads.wrap(async (u, o = {}) => {
    const url = String(u);
    requests.push({ url, method: o.method || 'GET', body: o.body ? JSON.parse(o.body) : null });
    if (url.includes('/exports')) return json({ exports: [] });
    if (/\/decks\/1[01]\/export$/.test(url) && o.method === 'POST') return file();
    if (url.includes('/preflight/link-cards')) return json({ deck_id: 10, version: 7, theme: null, slides: CARDS.map(({ notes: _n, ...c }) => c) });
    if (/\/decks\/1[01](\?|$)/.test(url)) return json({ deck: { id: Number(url.match(/decks\/(\d+)/)[1]), version: 7, slides: CARDS, theme: null } });
    return json({});
  });
  const make = document.createElement.bind(document);
  document.createElement = (tag) => { const n = make(tag); if (tag === 'a') { n.click = () => {}; n.remove ||= () => {}; } return n; };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(h(MemoryRouter, null, el)));
  const flush = () => waitForAct(() => reads.out === 0, { label: 'the reads to answer', describe: () => `${reads.out} read(s) out` });
  await flush();
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(document.body); };
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const text = (n) => (n?.nodeType === 3 ? n.textContent : n?.childNodes?.length ? n.childNodes.map(text).join('') : n?.textContent || '');
  const byId = (id) => nodes().find((n) => props(n)['data-testid'] === id);
  return {
    requests, flush, has: (id) => Boolean(byId(id)), textOf: (id) => text(byId(id)),
    async act(id, name, arg) { const n = byId(id); assert.ok(n, `no ${id}`); await act(async () => { props(n)[name](arg ?? { preventDefault() {}, stopPropagation() {} }); }); await flush(); },
    async exported() {
      await waitForAct(() => !byId('pitch-export-checking'), { label: 'the check' });
      if (byId('pitch-export-gate-anyway')) await this.act('pitch-export-gate-anyway', 'onChange', { target: { checked: true } });
      await this.act('pitch-export-run', 'onClick');
      assert.ok(byId('pitch-export-completed'), 'the export finished');
    },
    until: (ready, label) => waitForAct(ready, { label }),
    async close() { await act(async () => root.unmount()); globalThis.fetch = previous.fetch; URL.createObjectURL = previous.createObjectURL; restore(); },
  };
}

test('1. a finished export opens Share on the version it made, and its preview says what the investor copy says', async () => {
  const v = await mounted(h(DeckHomeSheets, { sheet: 'export', projectId: 3, versions: [V8, V7], current: V8, readOnly: false, phone: false, onClose() {}, onRestored() {} }));
  try {
    await v.act('pitch-export-version', 'onChange', { target: { value: '10' } });
    assert.ok(!v.has('pitch-export-link-preview'), 'nothing to preview before a file is made');
    await v.exported();
    assert.match(v.textOf('pitch-export-done-what'), /^PDF of v7 · Investor copy · 4 pages$/, 'three cards and Sources');
    assert.equal(v.textOf('pitch-export-link-preview'), 'Preview v7 as an investor link ›');
    await v.act('pitch-export-link-preview', 'onClick');
    assert.ok(!v.has('pitch-export-completed') && v.has('pitch-share-preview'), 'Share took its place');
    await v.until(() => /Line 1/.test(v.textOf('pitch-share-preview')), 'the first card drawn');
    const read = v.requests.filter((r) => r.url.includes('/preflight/link-cards'));
    assert.ok(read.length && read.every((r) => r.url.includes('/decks/10/')), 'the cards of v7, never of the current v8');
    assert.deepEqual([read[0].body.include?.notes ?? false, read[0].body.include?.sources ?? true], [false, true], 'the investor copy\'s settings');
    assert.equal(v.textOf('pitch-share-preview-cards'), '3 cards · appendix included · speaker notes hidden');
    assert.match(v.textOf('pitch-share-preview-header'), /v7/);
    assert.doesNotMatch(v.textOf('pitch-share-preview'), /Private/);
    assert.ok(!v.requests.some((r) => r.method === 'POST' && /investor-links|\/share/.test(r.url)), 'no link is made by looking');
  } finally { await v.close(); }
});

test('2. a version that names no venture offers no preview', async () => {
  const v = await mounted(h(ExportDialog, { versions: [{ ...V7, project_id: null }], current: { ...V7, project_id: null }, onClose() {} }));
  try { await v.exported(); assert.ok(!v.has('pitch-export-link-preview')); } finally { await v.close(); }
});
