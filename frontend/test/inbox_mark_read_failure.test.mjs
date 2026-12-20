// #10476 — a failed mark-read must not clear unread state. A refused write
// (HTTP >= 400) leaves the row unread with a retry message; a network failure
// is uncertain, so the surfaces re-read the list and the account count.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/inbox_mark_read_failure.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { markReadFailure, markRowsRead } from '../src/pages/inbox/inboxReadModel.js';

const h = React.createElement;
const read = (p) => readFileSync(p, 'utf8');
const PAGE = read('frontend/src/pages/InboxPage.jsx');
const BELL = read('frontend/src/components/NotificationBell.jsx');

test('refused writes (HTTP >= 400) and network failures are different outcomes', () => {
  assert.equal(markReadFailure(Object.assign(new Error('no'), { status: 503 })).kind, 'refused');
  assert.equal(markReadFailure(Object.assign(new Error('no'), { status: 400 })).kind, 'refused');
  assert.equal(markReadFailure(new TypeError('fetch failed')).kind, 'uncertain');
  assert.equal(markReadFailure(Object.assign(new Error('aborted'), { name: 'AbortError' })).kind, 'uncertain');
  assert.match(markReadFailure(Object.assign(new Error('no'), { status: 503 })).message, /Try again/);
});

test('markRowsRead marks only the asked rows — the success path never touches the rest', () => {
  const rows = [
    { id: 1, read_at: null },
    { id: 2, read_at: '2026-12-01 10:00:00' },
    { id: 3, read_at: null },
  ];
  const out = markRowsRead(rows, [1], '2026-12-15 10:00:00');
  assert.equal(out[0].read_at, '2026-12-15 10:00:00');
  assert.equal(out[1].read_at, '2026-12-01 10:00:00');
  assert.equal(out[2].read_at, null);
});

async function mountBell(apiImpl) {
  const restore = installDocument('', { focus: true });
  const { api } = await import('../src/lib/api.js');
  const names = ['notificationsUnreadCount', 'listNotifications', 'markNotificationsRead'];
  const saved = Object.fromEntries(names.map((n) => [n, api[n]]));
  Object.assign(api, apiImpl);
  const { default: NotificationBell } = await import('../src/components/NotificationBell.jsx');
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const settle = () => act(async () => { for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r)); });
  await act(async () => { root.render(h(MemoryRouter, null, h(NotificationBell, {}))); });
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => walk(container).find((n) => pr(n)['data-testid'] === id);
  const txt = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(txt).join('') : n.textContent || '');
  const click = async (n) => {
    assert.ok(n, 'node to click');
    await act(async () => { await pr(n).onClick?.({ preventDefault() {} }); });
    await settle();
  };
  const clickText = async (text) => {
    const el = walk(container).find((x) => x.tagName === 'BUTTON' && txt(x).includes(text));
    assert.ok(el, `button containing ${text}`);
    await click(el);
  };
  return {
    container,
    text: () => txt(container),
    has: (id) => Boolean(by(id)),
    unreadRows: () => walk(container).filter((n) => String(pr(n).className || '').includes('bg-violet-50/40')).length,
    open: async () => { await click(by('notification-bell')); },
    clickText,
    unmount: async () => {
      await act(async () => root.unmount());
      Object.assign(api, saved);
      restore();
    },
  };
}

test('a refused mark-read (503) leaves the row unread, keeps the badge and shows the retry message', async () => {
  const calls = { list: 0, count: 0, mark: 0 };
  const m = await mountBell({
    notificationsUnreadCount: async () => { calls.count += 1; return { count: 1 }; },
    listNotifications: async () => { calls.list += 1; return { notifications: [{ id: 5, title: 'Row five', body: null, type: 'ticket_update', created_at: '2026-12-12T10:00:00.000Z', read_at: null, link: null }] }; },
    markNotificationsRead: async () => { calls.mark += 1; throw Object.assign(new Error('Request failed'), { status: 503 }); },
  });
  try {
    await m.open();
    assert.equal(calls.list, 1);
    await m.clickText('Row five');
    assert.equal(calls.mark, 1);
    assert.match(m.text(), /Could not mark that read\. Try again\./);
    assert.ok(m.has('bell-mark-status'), 'the message has a status home');
    assert.equal(m.unreadRows(), 1, 'the row is still rendered unread');
    assert.equal(calls.list, 1, 'a refusal is known — no re-read');
  } finally { await m.unmount(); }
});

test('a network failure mid mark-read is uncertain, so the bell re-reads list and count', async () => {
  const calls = { list: 0, count: 0, mark: 0 };
  const m = await mountBell({
    notificationsUnreadCount: async () => { calls.count += 1; return { count: 1 }; },
    listNotifications: async () => { calls.list += 1; return { notifications: [{ id: 5, title: 'Row five', body: null, type: 'ticket_update', created_at: '2026-12-12T10:00:00.000Z', read_at: null, link: null }] }; },
    markNotificationsRead: async () => { calls.mark += 1; throw new TypeError('fetch failed'); },
  });
  try {
    await m.open();
    const beforeList = calls.list;
    const beforeCount = calls.count;
    await m.clickText('Row five');
    assert.equal(calls.mark, 1);
    assert.ok(calls.list > beforeList, 'the list was re-read');
    assert.ok(calls.count > beforeCount, 'the unread count was re-read');
    assert.match(m.text(), /Connection lost while marking read/);
  } finally { await m.unmount(); }
});

test('both surfaces wire the same failure handling, and neither paints over a failed write', () => {
  for (const [name, src, reread] of [
    ['InboxPage', PAGE, 'Promise.all([load(), loadCount()])'],
    ['NotificationBell', BELL, 'Promise.all([loadList(), refreshCount()])'],
  ]) {
    assert.ok(src.includes('markReadFailure(err)'), `${name} must classify the failure`);
    assert.ok(src.includes(reread), `${name} re-reads on the uncertain outcome`);
    assert.ok(
      !/catch \{\}\s*\n?\s*setItems/.test(src),
      `${name} must not fall from a failed write straight into the optimistic paint`,
    );
  }
});
