// D9831 (#9831) — Remove on /inbox (N3 to N8): one row after an inline confirm
// with Keep focused, or a reviewed batch removed one at a time; the bell offers
// no Remove, and its badge drops only for an unread row.
//
// Mounted with the real hook, list, proposal and review sheet against a fake
// client; invented sample notices only, no network, no model call.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/inbox_remove_9831.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import { installDocument } from './_contracts_dom.mjs';
import NotificationList from '../src/components/NotificationList.jsx';
import { CleanupProposal, RemoveReviewSheet, useInboxRemove } from '../src/pages/inbox/InboxRemove.jsx';
import { proposalFor, runBatch } from '../src/pages/inbox/inboxRemoveModel.js';
import { NOTIFICATION_REMOVED_EVENT } from '../src/lib/notificationEvents.js';

const h = React.createElement;
const read = (p) => readFileSync(p, 'utf8');
const DAY = 86_400_000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString(); // clock-ok: relative
const NEWS = 'followed_entity_news';

const ROWS = () => [
  { id: 1, title: 'Capital call №3 issued · [Fund II]', body: '[€412,000] called.', type: 'capital_call_issued', created_at: ago(0.1), read_at: null, link: '/funds/f2' },
  { id: 2, title: 'Ticket [#4127] answered', body: 'Support replied.', type: 'ticket_update', created_at: ago(3), read_at: ago(2), link: '/support' },
  { id: 7, title: '[Sample Startup B] raised a seed round', body: '', type: NEWS, created_at: ago(34), read_at: ago(30), link: '/u/b' },
  { id: 8, title: '[Sample Founder C] posted a hiring update', body: '', type: NEWS, created_at: ago(37), read_at: ago(30), link: '/u/c' },
  { id: 9, title: '[Sample Startup D] shared an update', body: '', type: NEWS, created_at: ago(41), read_at: ago(30), link: '/u/d' },
  { id: 10, title: '[Sample Startup E] is hiring', body: '', type: NEWS, created_at: ago(45), read_at: null, link: '/u/e' },
];

/** A fake client: `plan[id]` is 'ok' (default), 'gone', or a status to fail with once per listed attempt. */
function fakeApi(plan = {}) {
  const calls = []; let inFlight = 0; let maxInFlight = 0;
  return {
    calls, get maxInFlight() { return maxInFlight; },
    async remove(id) {
      calls.push(id); inFlight += 1; maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setImmediate(r));
      inFlight -= 1;
      const p = plan[id];
      const step = Array.isArray(p) ? p.shift() : p;
      if (typeof step === 'number') throw Object.assign(new Error('Request failed'), { status: step, code: 'notifications_unreadable' });
      return { deleted: step === 'gone' ? 0 : 1 };
    },
  };
}

function Harness({ api }) {
  const [items, setItems] = React.useState(ROWS);
  const r = useInboxRemove({ items, setItems, onOpen() {}, onMarkRead() {}, api });
  const [review, setReview] = React.useState(null);
  return h('div', null,
    h('p', { 'data-testid': 'status' }, r.status),
    h('p', { 'data-testid': 'unread' }, String(items.filter((n) => !n.read_at).length)),
    h('p', { 'data-testid': 'ids' }, items.map((n) => n.id).join(',')),
    h(CleanupProposal, { items, onAccept: setReview }),
    h(NotificationList, { items, onItemClick() {}, actionFor: r.actionFor }),
    review && h(RemoveReviewSheet, { proposal: review, notices: items, removeById: r.removeById, onClose: () => setReview(null) }));
}

async function mount(el) {
  const restore = installDocument('', { focus: true });
  // Window events, so the page's announcement reaches a listener.
  const bus = new EventTarget();
  const events = [];
  globalThis.addEventListener = bus.addEventListener.bind(bus);
  globalThis.removeEventListener = bus.removeEventListener.bind(bus);
  globalThis.dispatchEvent = (e) => { events.push(e.detail); return bus.dispatchEvent(e); };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await new Promise((r) => setImmediate(r)); });
  await act(async () => { root.render(h(MemoryRouter, null, el)); });
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => walk(container).find((n) => pr(n)['data-testid'] === id);
  const txt = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(txt).join(' ') : n.textContent || '');
  return {
    events, has: (id) => Boolean(by(id)), text: (id) => txt(by(id)).replace(/\s+/g, ' ').trim(), all: () => txt(container).replace(/\s+/g, ' '),
    focusedId: () => pr(document.activeElement || {})['data-testid'],
    async click(id) { const n = by(id); if (!n) throw new Error(`Missing ${id}`); await act(async () => { await pr(n).onClick?.({ preventDefault() {} }); }); await settle(); },
    async untick(rowId) { const n = by(rowId)?.childNodes?.[0]; if (!n) throw new Error(`Missing ${rowId}`); await act(async () => { pr(n).onChange?.({ target: {} }); }); await settle(); },
    async clickText(t) {
      const n = walk(container).find((x) => x.tagName === 'BUTTON' && txt(x).replace(/\s+/g, ' ').trim() === t);
      if (!n) throw new Error(`No button reads ${t}`);
      await act(async () => { await pr(n).onClick?.({ preventDefault() {} }); }); await settle();
    },
    settle,
    async unmount() { await act(async () => root.unmount()); restore(); },
  };
}

test('the bell offers no Remove: it passes no actionFor, and its rows render none', () => {
  const html = renderToStaticMarkup(h(NotificationList, { items: ROWS(), onItemClick() {} }));
  assert.doesNotMatch(html, /Remove/);
  const bell = read('frontend/src/components/NotificationBell.jsx');
  assert.doesNotMatch(bell, /actionFor|notificationRemovalApi|useInboxRemove/);
});

test('Remove asks inline in the row with Keep focused; Keep removes nothing', async () => {
  const api = fakeApi();
  const m = await mount(h(Harness, { api }));
  try {
    assert.equal(m.has('inbox-confirm-2'), false);
    await m.click('inbox-remove-2');
    assert.match(m.text('inbox-confirm-2'), /^Remove this notification\? It cannot be brought back\. Remove Keep$/);
    assert.equal(m.focusedId(), 'inbox-keep-2', 'Keep has focus');
    await m.click('inbox-keep-2');
    assert.equal(m.has('inbox-confirm-2'), false);
    assert.deepEqual(api.calls, [], 'nothing was sent');
    assert.match(m.text('ids'), /^1,2,7,8,9,10$/);
  } finally { await m.unmount(); }
});

test('removing an unread row drops the unread count and announces it once; a read row leaves the count alone', async () => {
  const api = fakeApi();
  const m = await mount(h(Harness, { api }));
  try {
    assert.equal(m.text('unread'), '2');
    await m.click('inbox-remove-1');
    await m.click('inbox-confirm-remove-1');
    assert.equal(m.text('ids'), '2,7,8,9,10');
    assert.equal(m.text('unread'), '1');
    assert.equal(m.text('status'), 'Notification removed.');
    assert.deepEqual(m.events, [{ id: 1, unread: true }], 'one announcement, unread');
    await m.click('inbox-remove-2');
    await m.click('inbox-confirm-remove-2');
    assert.equal(m.text('unread'), '1', 'a read row does not change the count');
    assert.deepEqual(m.events, [{ id: 1, unread: true }, { id: 2, unread: false }]);
    assert.deepEqual(api.calls, [1, 2]);
  } finally { await m.unmount(); }
});

test('the bell\'s badge drops by one for an unread removal, and not for a read one', async () => {
  const restore = installDocument('', { focus: true });
  const bus = new EventTarget();
  Object.assign(globalThis, { addEventListener: bus.addEventListener.bind(bus), removeEventListener: bus.removeEventListener.bind(bus), dispatchEvent: bus.dispatchEvent.bind(bus) });
  // The bell's unread read answers [4]; nothing reaches the network.
  const { api } = await import('../src/lib/api.js');
  const realCount = api.notificationsUnreadCount;
  api.notificationsUnreadCount = async () => ({ count: 4 });
  const { default: NotificationBell } = await import('../src/components/NotificationBell.jsx');
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = () => act(async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setImmediate(r)); });
  const txt = (n) => (n.nodeType === 3 || !n.childNodes?.length ? n.textContent || '' : n.childNodes.map(txt).join(''));
  try {
    await act(async () => { root.render(h(MemoryRouter, null, h(NotificationBell, {}))); });
    await settle();
    assert.equal(txt(container).trim(), '4');
    const send = async (detail) => { await act(async () => { bus.dispatchEvent(new CustomEvent(NOTIFICATION_REMOVED_EVENT, { detail })); }); await settle(); };
    await send({ id: 1, unread: true });
    assert.equal(txt(container).trim(), '3', '[4] → [3]');
    await send({ id: 2, unread: false });
    assert.equal(txt(container).trim(), '3', 'a read row leaves it');
  } finally {
    await act(async () => root.unmount());
    api.notificationsUnreadCount = realCount;
    restore();
  }
});

test('a refused removal (503) keeps the row with "Not removed." and Try again; already removed leaves quietly', async () => {
  const api = fakeApi({ 2: [503, 'ok'], 7: 'gone' });
  const m = await mount(h(Harness, { api }));
  try {
    await m.click('inbox-remove-2');
    await m.click('inbox-confirm-remove-2');
    assert.match(m.text('ids'), /(^|,)2(,|$)/, 'the row is preserved');
    assert.match(m.text('inbox-failed-2'), /^Not removed\. Try again$/);
    assert.equal(m.text('status'), '');
    await m.clickText('Try again');
    assert.doesNotMatch(m.text('ids'), /(^|,)2(,|$)/);
    assert.deepEqual(api.calls, [2, 2]);
    // Removed in another tab: the row leaves, with no message.
    await m.click('inbox-remove-7');
    await m.click('inbox-confirm-remove-7');
    assert.doesNotMatch(m.text('ids'), /(^|,)7(,|$)/);
    assert.equal(m.text('status'), '');
  } finally { await m.unmount(); }
});

test('the batch is reviewed first, removed one at a time, and Try again for the rest sends only the failures', async () => {
  const api = fakeApi({ 8: [503, 'ok'] });
  const m = await mount(h(Harness, { api }));
  try {
    assert.match(m.text('inbox-proposal'), /3 read notices from .+ are older than 30 days\. Review them for removal\?/);
    assert.match(m.text('inbox-proposal'), /Eadwyn never removes anything itself\./);
    await m.click('inbox-proposal-accept');
    assert.deepEqual(api.calls, [], 'Accept only opens the review');
    assert.match(m.all(), /Remove 3 notifications/);
    for (const id of [7, 8, 9]) assert.ok(m.has(`inbox-review-row-${id}`));
    assert.equal(m.has('inbox-review-row-10'), false, 'an unread notice is never offered');
    // Untick one to keep it: the checkbox is the row's first child.
    await m.untick('inbox-review-row-9');
    await m.click('inbox-review-remove');
    assert.deepEqual(api.calls, [7, 8], 'the ticked ones, in order; the unticked one is never sent');
    assert.equal(api.maxInFlight, 1, 'one at a time');
    assert.match(m.text('inbox-review-progress'), /^1 of 2 removed\. 1 could not be removed\./);
    assert.match(m.text('inbox-review-row-8'), /Not removed$/);
    assert.match(m.text('inbox-review-row-9'), /Kept$/);
    await m.click('inbox-review-retry');
    assert.deepEqual(api.calls, [7, 8, 8], 'Try again sends only the failure');
    assert.match(m.text('inbox-review-progress'), /^2 of 2 removed\./);
    assert.equal(m.text('ids'), '1,2,9,10');
    assert.equal(m.text('unread'), '2', 'read notices only: the unread count is unchanged');
  } finally { await m.unmount(); }
});

test('the proposal rule: read notices of one kind older than the age, never unread; the batch stops when asked', async () => {
  const now = Date.now(); // clock-ok: relative
  assert.deepEqual(proposalFor(ROWS(), {}, now), { kind: NEWS, days: 30, ids: [7, 8, 9] });
  assert.deepEqual(proposalFor(ROWS(), { days: 40 }, now), { kind: NEWS, days: 40, ids: [9] });
  assert.equal(proposalFor(ROWS(), { days: 90 }, now), null);
  const sent = [];
  let stopAfter = 1;
  const r = await runBatch([7, 8, 9], async (id) => { sent.push(id); return 'removed'; }, { shouldStop: () => sent.length >= stopAfter });
  assert.deepEqual([sent, r.removed, r.stopped], [[7], 1, true]);
  stopAfter = 9;
  const r2 = await runBatch([7, 8, 9], async (id) => (id === 8 ? 'failed' : 'removed'));
  assert.deepEqual([r2.removed, r2.failed], [2, [8]]);
});

test('a row that opens nothing says "Nothing to open"; one with a link does not', () => {
  const html = renderToStaticMarkup(h(NotificationList, { items: [{ ...ROWS()[1], link: null }, ROWS()[0]], onItemClick() {} }));
  assert.equal((html.match(/Nothing to open/g) || []).length, 1);
  assert.match(html, /<span class="sr-only">Unread<\/span>/);
});
