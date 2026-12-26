/**
 * D11104 part 2 (#11104): the screens of one provider switched off by HQ.
 *
 *  1. A member's paused connection says Axal paused it, offers no fix that cannot work, and still disconnects.
 *  2. HQ · Platform → Switches lists the providers: one that is off, or could not be read, is always drawn; the count
 *     never reads an unread switch as on or off; the words are the provider's, not Eadwyn's.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  attentionReason, connectionStatus, disconnectNote, firstPartyConnection, pausedNote, toolRow, toolState,
} from '../src/pages/account/connectorsModel.js';
import { manageItems, pageAction } from '../src/pages/account/connectorPageModel.js';
import { switchProvider } from '../src/lib/platformSwitches.js';
import { ProviderSwitches, SwitchCard } from '../src/pages/hq/PlatformSwitchesPage.jsx';

const NOTE = 'Axal has paused HubSpot for every customer.';
const conn = (over = {}) => ({ uid: 'u1', provider_key: 'hubspot', status: 'active', last_error: null, config: {}, ...over });
const hubspot = (c) => ({ key: 'hubspot', display_name: 'HubSpot', auth_type: 'oauth2', status: 'available', available: true, capabilities: [], connection: c });
const PAUSED = { paused_by_axal: true, paused_message: NOTE };

test('a paused connection reads as Axal\'s pause, never as the member\'s error', () => {
  for (const over of [{}, { last_error: 'unauthorized' }, { status: 'error' }]) {
    const c = conn({ ...over, ...PAUSED });
    assert.equal(attentionReason(c), '');
    assert.deepEqual(connectionStatus(c, hubspot(c)), { label: 'Paused by Axal', tone: 'neutral', why: '' });
    assert.equal(toolState(hubspot(c)), 'connected');
    assert.deepEqual(toolRow(hubspot(c)).pill, ['Paused by Axal', 'neutral']);
    assert.equal(toolRow(hubspot(c)).detail, NOTE);
    assert.equal(pageAction(hubspot(c)).kind, 'status', 'no Reconnect that would be refused');
    assert.deepEqual(manageItems(hubspot(c)).map((i) => i.id), ['disconnect']);
  }
  const on = conn({ last_error: 'unauthorized' });
  assert.equal(connectionStatus(on, hubspot(on)).label, 'Needs attention', 'once released, its own state shows again');
  assert.equal(pausedNote(on), '');
  assert.equal(pausedNote(conn({ paused_by_axal: true })), 'Axal has paused this service for every customer.');
});

test('the disconnect note says the provider is not told, only while paused', () => {
  assert.match(disconnectNote(hubspot(conn(PAUSED))), /^Data already in StudioOS stays\..*HubSpot is not told: remove Axal in your HubSpot settings too\.$/);
  assert.doesNotMatch(disconnectNote(hubspot(conn())), /not told/);
});

test('Google and Microsoft carry the pause from their own status', () => {
  const g = firstPartyConnection('google', { connected: true, ...PAUSED });
  assert.equal(connectionStatus(g, {}).label, 'Paused by Axal');
  assert.equal(connectionStatus(firstPartyConnection('microsoft', { connected: true }), {}).label, 'Connected');
});

const sw = (key, name, state = 'off', operator = {}) => ({
  key: `provider_off:${key}`, label: `${name} off`, state, set_by: 'operator', effect: `No customer's ${name} connection is used.`, writable: true,
  operator: state === 'unreadable' ? { available: false, reason: 'The store did not answer.' }
    : { available: true, thrown: state === 'on', reason: state === 'on' ? 'Breach' : null, set_by_name: 'Ada', set_at: state === 'on' ? '2026-12-25 10:00:00' : null, revision: 1, ...operator },
});
const list = (providers, picked = '') => renderToStaticMarkup(React.createElement(ProviderSwitches, {
  providers, picked, reach: 'A branch keeps working.', onPick: () => {}, propagationSeconds: 30, reasonMin: 10, onDone: () => {},
}));
const cards = (html) => (html.match(/data-testid="hq-switch-card"/g) || []).length;

test('the provider list draws what is off, what is unread and what was picked', () => {
  const calm = [sw('hubspot', 'HubSpot'), sw('slack', 'Slack')];
  assert.equal(cards(list(calm)), 0);
  assert.match(list(calm), /None of 2 is switched off\./);
  assert.equal(cards(list(calm, 'provider_off:slack')), 1);
  const mixed = [sw('hubspot', 'HubSpot', 'on'), sw('slack', 'Slack'), sw('stripe', 'Stripe', 'unreadable')];
  assert.equal(cards(list(mixed)), 2);
  assert.match(list(mixed), /1 of 3 switched off\. 1 could not be read\./);
  assert.match(list(mixed), /HubSpot \(off\)<\/option>/);
  const blind = list([sw('stripe', 'Stripe', 'unreadable')]);
  assert.doesNotMatch(blind, /None of|switched off\./, 'unread is not "none"');
  assert.match(blind, /1 could not be read/);
});

test('a provider\'s card speaks of the provider and draws no deployment half', () => {
  const card = (s) => renderToStaticMarkup(React.createElement(SwitchCard, { sw: s, propagationSeconds: 30, reasonMin: 10, onDone: () => {} }));
  for (const state of ['off', 'on', 'unreadable']) {
    const html = card(sw('hubspot', 'HubSpot', state));
    assert.doesNotMatch(html, /Eadwyn/, state);
    assert.doesNotMatch(html, /hq-switch-deploy|at deploy/, state);
    assert.match(html, /set by HQ/, 'a switch nobody threw does not say it was thrown');
  }
  assert.match(card(sw('hubspot', 'HubSpot')), /every customer&#x27;s HubSpot connection on HQ&#x27;s deployment stops/);
  assert.match(card(sw('hubspot', 'HubSpot', 'on')), /Release: HubSpot off/);
  assert.equal(switchProvider({ key: 'eadwyn_off', label: 'Eadwyn off' }), null);
});
