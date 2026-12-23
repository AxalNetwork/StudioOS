/** D10818 (#10818) — the Channels tab to DS2 and MK10: each card's button, owner initials, and a missing result in words. */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { renderedText } from './_renderedText.mjs';
import ChannelsTab, { ChannelConnectionCard } from '../src/pages/cycles/distribution/ChannelsTab.jsx';
import { CONNECTION_PILLS, connectionAction } from '../src/pages/cycles/distribution/channelsModel.js';
import { growChannelsApi } from '../src/lib/api/growChannels.js';

const h = React.createElement;
const card = (connection) => renderToStaticMarkup(h(MemoryRouter, null, h(ChannelConnectionCard, { connection: { name: 'X', reason: null, permission: null, identity: null, ...connection }, onAction() {} })));

test('every connector on main opens its own page, and nothing else does', () => {
  for (const key of ['whatsapp', 'telegram', 'mercury', 'facebook', 'x', 'tiktok']) {
    const href = `/account/connectors/${key}`;
    assert.deepEqual(connectionAction({ status: 'not_connected', href }), { retry: false, disabled: false, href, label: 'Connect' });
  }
  for (const href of ['/account/connectors/x/more', '/account/connectors/other', 'https://example.test/account/connectors/x', null]) assert.equal(connectionAction({ status: 'not_connected', href }).disabled, true, String(href));
});

test('a card has a button only where there is something to press', () => {
  for (const status of ['not_offered', 'unavailable']) { assert.equal(connectionAction({ status, href: '/email' }), null); assert.doesNotMatch(card({ status, href: null }), /<button/); }
  assert.deepEqual(connectionAction({ status: 'unreadable', href: null }), { label: 'Try again', retry: true, disabled: false, href: null });
  for (const status of ['error', 'expired', 'paused']) assert.equal(connectionAction({ status, href: '/email' }).label, 'Reconnect');
  assert.match(renderedText(card({ status: 'needs_approval' })), /Needs approval/);
  for (const status of ['connected', 'expired', 'error', 'not_connected', 'not_offered', 'needs_approval', 'unreadable', 'paused', 'unavailable']) assert.ok(CONNECTION_PILLS[status]?.label, status);
});

test('the table draws initials, an earned zero and a missing tag; Try again reads the cards again without leaving', async () => {
  const restore = installDocument(); const previous = growChannelsApi.channels;
  let reads = 0; const channel = (uid, over) => ({ uid, name: uid, status: 'active', owner: null, purpose: null, last_activity: null, results: null, campaigns: [], ...over });
  growChannelsApi.channels = async () => { reads += 1; return { can_write: false, members: [], connections: [{ key: 'email', name: 'Email', status: reads === 1 ? 'unreadable' : 'not_connected', reason: null, permission: null, identity: null, href: '/email' }],
    channels: [channel('a', { owner: { user_id: 2, name: 'Cal Cofounder', avatar: null }, results: 0 }), channel('b', { owner: { user_id: 3, name: null, avatar: null }, results_reason: 'Not recorded: no UTM tag' })] }; };
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  try {
    await act(async () => root.render(h(MemoryRouter, null, h(ChannelsTab, { projectId: 7 }))));
    const words = (n) => n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(words).join('') : n.textContent || '';
    const text = () => words(host);
    assert.match(text(), /CCCal Cofounder/); assert.match(text(), /0 leads/); assert.match(text(), /Not recorded: no UTM tag/);
    const all = (n, out = []) => { if (n.tagName === 'BUTTON') out.push(n); for (const c of n.childNodes || []) all(c, out); return out; };
    const again = all(host).find((b) => words(b) === 'Try again');
    const props = again[Object.keys(again).find((k) => k.startsWith('__reactProps'))];
    await act(async () => { props.onClick(); });
    assert.equal(reads, 2); assert.match(text(), /Not connected/); assert.doesNotMatch(text(), /Continue to settings/);
  } finally { await act(async () => root.unmount()); growChannelsApi.channels = previous; restore(); }
});
