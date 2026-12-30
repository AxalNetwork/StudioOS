/**
 * D9280 part 2 (#9280) — Sessions from Eadwyn, inside Validate › Customer research (owner, 2026-12-24).
 *
 *   - each of the member's chat recordings, with what it is, its day, where it stands and its review;
 *   - a read that failed is not "none"; Try again reads again; none says where to record one;
 *   - Show older adds the next page after the last one shown, and a failed one keeps what is listed;
 *   - an answer for a venture no longer open is dropped; the recording in this tab reads from its recorder;
 *   - Customer research mounts it for a writer only, and the Record step says it is listed there.
 *
 * Every name is invented and every call is stubbed.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/chat_sessions_list_9280.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { setRecorder } from '../src/contexts/ActiveRecordingContext.jsx';
import ChatSessions from '../src/pages/cycles/ChatSessions.jsx';
import validate from '../src/pages/cycles/defs/validate.jsx';
import { interviewSessionsApi } from '../src/lib/api/interviewSessions.js';

const h = React.createElement;
const row = (id, over = {}, processing = { stage: 'done' }) => ({ session: { id, conversation_title: `Sync ${id}`, conversation_purpose: 'team_meeting', status: 'structured', started_at: '2026-12-10 09:00:00', ...over }, processing });
const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
const props = (n) => { const k = Object.keys(n).find((x) => x.startsWith('__reactProps$')); return k ? n[k] : {}; };
const words = (root) => walk(root).map((n) => (n.nodeType === 3 ? (n.nodeValue ?? n.textContent ?? '') : (n.childNodes.length ? '' : n.textContent || ''))).join(' ').replace(/\s+/g, ' ');
const recorder = (state) => ({ subscribe: () => () => {}, getSnapshot: () => state, isCapturing: () => false });

async function mount(element, live = { phase: 'idle', session: null }) {
  setRecorder(recorder(live));
  const restore = installDocument();
  const box = document.createElement('div'); document.body.appendChild(box);
  const root = createRoot(box);
  const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });
  const draw = async (el) => { await act(async () => { root.render(h(MemoryRouter, null, el)); }); await settle(); };
  await draw(element);
  const byId = (id) => walk(box).find((n) => props(n)['data-testid'] === id);
  const press = async (label) => {
    const b = walk(box).find((n) => n.tagName?.toLowerCase() === 'button' && words(n) === label);
    assert.ok(b, `${label} is not drawn: ${words(box)}`); await act(async () => { props(b).onClick({}); }); await settle();
  };
  const rows = () => walk(box).map((n) => props(n)['data-testid']).filter((t) => /^chat-session-\d+$/.test(t || '')).map((t) => Number(t.slice(13)));
  const hrefs = () => walk(box).filter((n) => n.tagName?.toLowerCase() === 'a').map((n) => props(n).href);
  return { draw, settle, byId, press, rows, hrefs, text: () => words(box), done: async () => { await act(async () => root.unmount()); restore(); setRecorder(null); } };
}
const list = (conversations, projectId = 4) => h(ChatSessions, { projectId, api: { conversations } });

test('each recording says what it is, its day and where it stands, and opens its review', async () => {
  const m = await mount(list(async () => ({ items: [row(9), row(8, { conversation_title: null, conversation_purpose: 'founder_notes', started_at: null, created_at: '2026-12-09 08:00:00' }, { stage: 'failed' }), row(7, { status: 'recorded', started_at: null }, null)], more: false })));
  try {
    assert.deepEqual(m.rows(), [9, 8, 7]);
    assert.match(m.text(), /Sync 9 Team meeting · 2026-12-10 ✓ Ready/);
    assert.match(m.text(), /Title not recorded Founder notes · 2026-12-09 ! Processing stopped/);
    assert.match(m.text(), /Sync 7 Team meeting · date not recorded — Stopped/);
    assert.deepEqual(m.hrefs(), ['/validate/session/9', '/validate/session/8', '/validate/session/7']);
    assert.doesNotMatch(m.text(), /Show older/);
  } finally { await m.done(); }
});

test('a failed or unreadable read is not "none", and Try again reads again; none says where to record', async () => {
  for (const bad of [async () => { throw new Error('500'); }, async () => ({}), async () => null]) {
    let n = 0;
    const m = await mount(list(async (...a) => { n += 1; return n === 1 ? bad(...a) : { items: [], more: false }; }));
    try {
      assert.match(m.text(), /Unavailable: your sessions could not be read/); assert.doesNotMatch(m.text(), /None recorded/);
      await m.press('Try again');
      assert.match(m.text(), /None recorded in this venture yet/); assert.doesNotMatch(m.text(), /Unavailable/);
      assert.deepEqual(m.hrefs(), ['/studio']);
    } finally { await m.done(); }
  }
});

test('Show older adds the page after the last one shown; one that fails keeps the list and can be pressed again', async () => {
  const asked = []; let fail = true;
  const m = await mount(list(async (id, opts) => {
    asked.push([id, opts?.before ?? null]);
    if (opts?.before == null) return { items: [row(9), row(8)], more: true };
    if (fail) { fail = false; throw new Error('500'); }
    return { items: [row(7)], more: false };
  }));
  try {
    await m.press('Show older');
    assert.deepEqual(m.rows(), [9, 8]); assert.match(m.text(), /older sessions could not be read/);
    await m.press('Show older');
    assert.deepEqual(m.rows(), [9, 8, 7]);
    assert.deepEqual(asked, [[4, null], [4, 8], [4, 8]]);
    assert.doesNotMatch(m.text(), /Show older|could not be read/);
  } finally { await m.done(); }
});

test('a late answer for the venture before is dropped, first page or older', async () => {
  const late = [];
  const read = (id, opts) => (id === 4 && opts?.before == null ? Promise.resolve({ items: [row(9)], more: true })
    : id === 4 ? new Promise((r) => late.push(() => r({ items: [row(1)], more: false }))) : id === 5 ? new Promise((r) => late.push(() => r({ items: [row(2)], more: false }))) : Promise.resolve({ items: [row(30)], more: false }));
  const m = await mount(list(read));
  try {
    await m.press('Show older').catch(() => {});
    await m.draw(list(read, 5)); await m.draw(list(read, 6));
    assert.equal(late.length, 2);
    late.forEach((go) => go()); await m.settle();
    assert.deepEqual(m.rows(), [30]);
  } finally { await m.done(); }
});

test('the recording this tab holds reads from its recorder, not as open in another tab', async () => {
  const item = row(9, { status: 'recording' }, null);
  const other = await mount(list(async () => ({ items: [item], more: false })));
  try { assert.match(other.text(), /Open in another tab/); } finally { await other.done(); }
  const here = await mount(list(async () => ({ items: [item], more: false })), { phase: 'recording', session: item.session });
  try { assert.match(here.text(), /● Recording/); assert.doesNotMatch(here.text(), /another tab/); } finally { await here.done(); }
});

test('Customer research draws it under the interviews for a writer with a venture, and for nobody else', () => {
  const names = (parts, projectId = 4) => {
    const el = validate.parts.get('customer-research')({ parts }, { projectId, reload() {}, openDialog() {} });
    return React.Children.toArray(el.props.children).map((c) => c.type?.displayName || c.type?.name);
  };
  const name = (list) => list.findIndex((n) => /lazyStep/.test(n || ''));
  const writer = names({ can_write: true });
  assert.equal(writer[name(writer) - 1], 'InterviewsSection');
  assert.equal(name(names({ can_write: false })), -1);
  assert.equal(name(names(undefined)), -1);
  assert.equal(name(names({ can_write: true }, null)), -1);
});

test('the client asks for the older page by the last id, and the Record step says where the list is', async () => {
  const restore = installDocument(); const urls = []; const saved = globalThis.fetch;
  globalThis.fetch = async (u) => { urls.push(String(u)); return new Response('{"items":[]}', { status: 200, headers: { 'content-type': 'application/json' } }); };
  try { await interviewSessionsApi.conversations(4); await interviewSessionsApi.conversations(4, { before: 8 }); } finally { globalThis.fetch = saved; restore(); }
  assert.deepEqual(urls.map((u) => u.slice(u.indexOf('/sessions/'))), ['/sessions/conversations?project_id=4', '/sessions/conversations?project_id=4&before=8']);
  const step = readFileSync(new URL('../src/components/advisor/RecordSession.jsx', import.meta.url), 'utf8');
  assert.match(step, /listed in Validate › Customer research/); assert.doesNotMatch(step, /Not listed in Customer research/);
});
