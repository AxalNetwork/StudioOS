/** #10824 (D10824): Inbox to DS8 and MK8b. The waiting suggested reply, its three decisions, the refused support session, and empty apart from unreadable. */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { mountContracts } from './_contracts_dom.mjs';
import InboxTab, { InboxNeedsYou, ReplyComposer, useInboxUnread } from '../src/pages/cycles/distribution/InboxTab.jsx';
import { INBOX_EMPTY, INBOX_REFUSED, otherChannels, placeReply, readRefused, repliesFor } from '../src/pages/cycles/distribution/inboxModel.js';

const h = React.createElement;
const contact = (uid) => ({ uid, name: `Synthetic ${uid}`, organization: 'Synthetic Co' });
const THREADS = ['a', 'b'].map((uid) => ({ contact: contact(uid), channel: 'email', last_at: '2026-11-03T10:00:00Z', last_line: `Line ${uid}`, unread: false }));
const detail = (uid, over = {}) => ({ state: 'ready', feedback_state: 'ready', recipient: 'synthetic@example.test', can_write: true, accounts: [{ uid: 'mailbox-a', address: 'own@example.test', status: 'active' }],
  thread: { contact: contact(uid), campaign: null, messages: [{ key: 'contact:1', direction: 'inbound', channel: 'email', at: '2026-11-03T10:00:00Z', subject: 'A demo', body: 'Is Thursday good?' }] }, ...over });
const reply = (uid, contactUid, text = `Reply ${uid}`) => ({ uid, status: 'proposed', payload: { kind: 'reply', text, ...(contactUid ? { contact_uid: contactUid } : {}) } });
const inbox = (over = {}) => ({ list: async () => ({ state: 'ready', threads: THREADS, unread_count: 0, channels: [] }), thread: async (_p, uid) => detail(uid), read: async () => ({ ok: true }), ...over });
const asks = (rows, over = {}) => {
  const calls = [];
  return { calls, proposals: async () => ({ proposals: rows() }), decide: async (uid, body) => { calls.push([uid, body]); const p = reply(uid, 'a'); return { proposal: { ...p, status: 'accepted', ...(body.edited ? { decided_payload: { kind: 'reply', ...body.edited } } : {}) } }; }, ...over };
};
const settle = async (m) => { for (let i = 0; i < 4; i += 1) await m.flush(); };
const node = (m, label) => m.nodes().find((n) => m.props(n)?.['aria-label'] === label);
const type = (m, label, value) => act(async () => { m.props(node(m, label)).onChange({ target: { value } }); });
const COMPOSER = 'Write a reply, or ask Eadwyn.';
async function opened(ask, api = inbox(), uid = 'a') {
  const mail = { sent: [], confirmSend: async () => { mail.sent.push('confirm'); return { nonce: 'n' }; }, send: async () => { mail.sent.push('send'); return { sent: { uid: 's' } }; } };
  const heard = [];
  const m = await mountContracts(h(InboxTab, { projectId: 7, api, ask, mail }));
  globalThis.dispatchEvent = (e) => { heard.push(e.type); return true; };
  await settle(m);
  const row = m.nodes().filter((n) => n.tagName === 'BUTTON' && m.props(n)?.className?.startsWith('inbox-thread'))[uid === 'a' ? 0 : 1];
  await act(async () => { m.props(row).onClick(); });
  await settle(m);
  return { m, mail, heard };
}

test.afterEach(() => { delete globalThis.dispatchEvent; });

test('a waiting reply shows in its own prospect’s thread only', async () => {
  const rows = () => [reply('p1', 'a', 'Thursday works.'), reply('p2', null, 'No prospect recorded'), { ...reply('p3', 'a'), status: 'accepted' }];
  const a = await opened(asks(rows));
  try {
    assert.match(a.m.text(), /Eadwyn’s suggested reply · never sent without Accept.*Thursday works\./);
    assert.ok(a.m.text().indexOf('Thursday works.') < a.m.text().indexOf('Mailbox'), 'it sits above the composer');
    assert.doesNotMatch(a.m.text(), /No prospect recorded|more suggestion/);
  } finally { await a.m.unmount(); }
  const b = await opened(asks(rows), inbox(), 'b');
  try { assert.doesNotMatch(b.m.text(), /suggested reply/i); } finally { await b.m.unmount(); }
});

test('Accept records the decision and fills the composer under what was typed; nothing is sent', async () => {
  const ask = asks(() => [reply('p1', 'a', 'Reply p1')]);
  const { m, mail, heard } = await opened(ask);
  try {
    await type(m, COMPOSER, 'My own line');
    await m.click('Accept'); await settle(m);
    assert.deepEqual(ask.calls, [['p1', { project: 7, decision: 'accept', edited: undefined }]]);
    assert.equal(m.props(node(m, COMPOSER)).value, 'My own line\n\nReply p1');
    assert.doesNotMatch(m.text(), /suggested reply/i);
    assert.deepEqual(heard, ['distribution-proposals-changed'], 'the header count re-reads');
    assert.deepEqual(mail.sent, []);
    await m.click('Send');
    assert.deepEqual(mail.sent, [], 'Send opens the confirmation only');
  } finally { await m.unmount(); }
});

test('Edit sends the changed words with the decision; Cancel edit keeps the suggestion', async () => {
  const ask = asks(() => [reply('p1', 'a')]);
  const { m, mail } = await opened(ask);
  try {
    await m.click('Edit'); await m.click('Cancel edit');
    assert.match(m.text(), /Reply p1/); assert.deepEqual(ask.calls, []);
    await m.click('Edit'); await type(m, 'Edit the suggested reply', 'Friday works.');
    await m.click('Accept edit'); await settle(m);
    assert.deepEqual(ask.calls, [['p1', { project: 7, decision: 'edit', edited: { text: 'Friday works.' } }]]);
    assert.equal(m.props(node(m, COMPOSER)).value, 'Friday works.');
    assert.deepEqual(mail.sent, []);
  } finally { await m.unmount(); }
});

test('Discard records the decision, leaves the composer alone and brings up the next suggestion', async () => {
  let rows = [reply('p1', 'a'), reply('p4', 'a')];
  const ask = asks(() => rows);
  const { m } = await opened(ask);
  try {
    assert.match(m.text(), /1 more suggestion waits for this thread/);
    rows = rows.slice(1);
    await m.click('Discard');
    assert.equal(ask.calls[0][1].decision, 'discard');
    assert.equal(m.props(node(m, COMPOSER)).value, '');
  } finally { await m.unmount(); }
});

test('a decision that fails fills nothing and says so', async () => {
  const { m } = await opened(asks(() => [reply('p1', 'a')], { decide: async () => { throw new Error('Synthetic private text'); } }));
  try {
    await m.click('Accept'); await settle(m);
    assert.equal(m.props(node(m, COMPOSER)).value, '');
    assert.match(m.text(), /could not be decided\. Nothing was sent/); assert.match(m.text(), /Reply p1/);
    assert.doesNotMatch(m.text(), /Synthetic private/);
  } finally { await m.unmount(); }
});

test('unreadable suggestions are named; a reader who cannot write never asks for them', async () => {
  const bad = await opened(asks(() => null));
  try { assert.match(bad.m.text(), /Unreadable: suggested replies could not be read/); } finally { await bad.m.unmount(); }
  let read = 0;
  const reader = await opened(asks(() => { read += 1; return []; }), inbox({ thread: async (_p, uid) => detail(uid, { can_write: false }) }));
  try { assert.equal(read, 0); assert.match(reader.m.text(), /read only/); } finally { await reader.m.unmount(); }
});

test('a support session is refused in its own words; empty and unreadable stay apart', async () => {
  const refusal = Object.assign(new Error('x'), { status: 403, code: 'support_session_refused' });
  const seen = [];
  const m = await mountContracts(h(InboxTab, { projectId: 7, api: inbox({ list: async () => { throw refusal; } }), ask: asks(() => []), onUnreadChange: (d) => seen.push(d.state) }));
  try {
    await settle(m);
    assert.ok(m.text().includes(INBOX_REFUSED)); assert.doesNotMatch(m.text(), /Unreadable|No replies yet|Search replies|Try again/);
    assert.deepEqual(seen, ['refused']);
  } finally { await m.unmount(); }
  assert.equal(readRefused({ status: 403, code: 'project_not_found' }), false);
  assert.equal(readRefused(new Error('x')), false);
  const empty = await mountContracts(h(InboxTab, { projectId: 7, api: inbox({ list: async () => ({ state: 'ready', threads: [], unread_count: 0 }) }), ask: asks(() => []) }));
  try { await settle(empty); assert.ok(empty.text().includes(INBOX_EMPTY)); assert.doesNotMatch(empty.text(), /Unreadable|Choose a thread/); } finally { await empty.unmount(); }
  const failed = await mountContracts(h(InboxTab, { projectId: 7, api: inbox({ list: async () => { throw Object.assign(new Error('x'), { status: 503 }); } }), ask: asks(() => []) }));
  try { await settle(failed); assert.match(failed.text(), /Unreadable/); assert.ok(!failed.text().includes(INBOX_EMPTY)); assert.ok(!failed.text().includes(INBOX_REFUSED)); } finally { await failed.unmount(); }
});

test('the Overview row says the refusal, not that the count is unreadable', async () => {
  const api = { unread: async () => { throw Object.assign(new Error('x'), { status: 403, code: 'support_session_refused' }); } };
  function Probe() { return h(InboxNeedsYou, { reading: useInboxUnread(7, { api }) }); }
  const m = await mountContracts(h(Probe));
  try { await m.flush(); assert.equal(m.text().trim(), INBOX_REFUSED); } finally { await m.unmount(); }
});

test('the model: channels under the threads, placement and matching', () => {
  const all = ['email', 'whatsapp', 'linkedin', 'telegram', 'sms', 'voice'].map((channel) => ({ channel, state: 'not_connected' }));
  assert.deepEqual(otherChannels(all).map((c) => c.channel), ['email', 'whatsapp', 'linkedin', 'telegram']);
  assert.deepEqual(otherChannels([{ channel: 'email', state: 'connected' }, { channel: 'sms', state: 'recorded' }]).map((c) => c.channel), ['sms']);
  assert.equal(placeReply('  ', 'A'), 'A'); assert.equal(placeReply('One \n', 'A'), 'One\n\nA');
  assert.deepEqual(repliesFor([reply('p', undefined)], undefined), []);
  assert.deepEqual(repliesFor([{ ...reply('p', 'a'), payload: { kind: 'post', text: 'x', contact_uid: 'a' } }], 'a'), []);
});

test('while the Ask panel is open the same suggestion is not drawn twice', async () => {
  const m = await mountContracts(h(ReplyComposer, { projectId: 7, detail: detail('a'), proposal: reply('p1', 'a'), DraftIntent: ({ onClose }) => h('button', { onClick: onClose }, 'Close Ask') }));
  try {
    assert.match(m.text(), /Reply p1/);
    await m.click('Ask'); assert.doesNotMatch(m.text(), /Reply p1/);
    await m.click('Close Ask'); assert.match(m.text(), /Reply p1/);
  } finally { await m.unmount(); }
});
