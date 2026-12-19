// #10476 — the inbox header and the mark-all control read the ACCOUNT unread
// count (`/notifications/unread-count`), never whichever rows happen to be
// loaded. Loaded rows can all be read while older unread rows exist.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/inbox_unread_count.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inboxSubtitle, markAllEnabled } from '../src/pages/inbox/inboxReadModel.js';

const read = (p) => readFileSync(p, 'utf8');
const PAGE = read('frontend/src/pages/InboxPage.jsx');
const BELL = read('frontend/src/components/NotificationBell.jsx');
const API = read('frontend/src/lib/api.js');

test('every loaded row read with account count 1 still says "1 unread" and enables mark-all', () => {
  // No rows are passed: the figure cannot come from loaded rows.
  assert.match(inboxSubtitle({ count: 1 }), /1 unread\./);
  assert.equal(markAllEnabled({ count: 1 }), true);
  assert.match(inboxSubtitle({ count: 3 }), /3 unread\./);
});

test('an unreadable count shows no number and disables mark-all', () => {
  const text = inboxSubtitle({ count: null, countUnreadable: true });
  assert.ok(!/\d+ unread/.test(text), 'no invented figure');
  assert.equal(markAllEnabled({ count: null, countUnreadable: true }), false);
  assert.equal(markAllEnabled({ count: 2, countUnreadable: true }), false);
  assert.equal(markAllEnabled({ count: 0 }), false);
  assert.equal(markAllEnabled({ count: 2, busy: true }), false);
});

test('the page reads the account count and never derives unread from loaded rows', () => {
  assert.ok(PAGE.includes('notificationsUnreadCount'), 'the page must read the existing count route');
  assert.ok(PAGE.includes('inboxSubtitle({ listUnreadable: unreadable, count: accountUnread, countUnreadable })'));
  assert.ok(!PAGE.includes('items.filter((n) => !n.read_at).length'), 'the header must not count loaded rows');
  assert.ok(!BELL.includes('items.filter((n) => !n.read_at).length'), 'the bell must not count loaded rows either');
});

test('the list client can pass the stable cursor through to the worker', () => {
  assert.ok(API.includes("qs.set('before', opts.before)"), 'listNotifications must forward `before`');
});
