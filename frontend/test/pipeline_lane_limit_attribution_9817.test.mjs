/**
 * #9817 (PP-13; #9819's `wip_limit_changes`) — who last changed a negotiation
 * lane's limit, as the Lane limits sheet says it: legacy limits Not recorded,
 * a cleared limit "Cleared", a deleted editor's time kept with no name.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/pipeline_lane_limit_attribution_9817.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { mountContracts } from './_contracts_dom.mjs';
import LaneLimitsSheet from '../src/pages/partner/pipeline/LaneLimitsSheet.jsx';
import { laneLimitAttribution, laneLimitChange } from '../src/pages/partner/pipeline/negotiationLaneLimits.js';

const AT = '2026-12-05T13:51:00Z';

test('#9817 PP-13: a legacy limit with no change row reads Not recorded · who set it, with no setter or date invented', () => {
  assert.deepEqual(laneLimitAttribution(null, 5), { kind: 'legacy', text: 'Not recorded · who set it' });
  assert.equal(laneLimitAttribution(null, 0).kind, 'legacy', 'a saved 0 is a limit too');
  assert.equal(laneLimitAttribution(null, null), null, 'a lane never limited says nothing');
});

test('#9817: a set limit names its editor and keeps the recorded time', () => {
  const a = laneLimitAttribution({ set_by_name: '[Editor One]', set_at: AT }, 3);
  assert.equal(a.text, 'Set by [Editor One]');
  assert.equal(a.verb, 'Set');
  assert.equal(a.at, AT);
});

test('#9817: a cleared limit says Cleared, never Set, and keeps who cleared it', () => {
  const a = laneLimitAttribution({ set_by_name: '[Editor Two]', set_at: AT }, null);
  assert.equal(a.kind, 'cleared');
  assert.equal(a.text, 'Cleared by [Editor Two]');
  assert.equal(a.verb, 'Cleared');
});

test('#9817: a deleted editor keeps the recorded time and reads Not recorded for the name, never a guessed setter', () => {
  const set = laneLimitAttribution(laneLimitChange({ set_by_name: null, set_at: AT }), 4);
  assert.equal(set.text, 'Not recorded · who set it');
  assert.equal(set.at, AT);
  assert.equal(laneLimitAttribution({ set_by_name: null, set_at: AT }, null).text, 'Not recorded · who cleared it');
});

test('#9817: the sheet draws each line, dates a recorded change, and says nothing for a lane never limited or unreadable', async () => {
  const lane = (key, name, limit, change = null) => ({ key, name, limit, change, count: 1 });
  const m = await mountContracts(React.createElement(LaneLimitsSheet, {
    lanes: [
      lane('scoping', 'Scoping', null),
      lane('terms', 'Terms', null, { set_by_name: '[Editor Two]', set_at: AT }),
      lane('legal', 'Legal', 1),
      lane('ready_to_sign', 'Ready to sign', undefined, { set_by_name: '[Editor One]', set_at: AT }),
    ],
    busy: false, readOnly: false, onReadOnly() {}, onSave() {}, onClose() {},
  }), '/pipeline/negotiations');
  try {
    const textOf = (n) => (n.nodeType === 3 || !n.childNodes?.length ? n.textContent || '' : n.childNodes.map(textOf).join(''));
    // Text or null, never the node: printing a mounted node in a failure walks the whole React tree.
    const line = (key) => {
      const node = m.nodes().find((n) => m.props(n)?.['data-testid'] === `lane-limit-attribution-${key}`);
      return node ? textOf(node) : null;
    };
    const day = new Date(AT).toLocaleDateString(undefined, { timeZone: 'UTC' });
    assert.equal(line('terms'), `Cleared by [Editor Two] · Cleared on ${day}`);
    assert.equal(line('legal'), 'Not recorded · who set it');
    assert.equal(line('scoping'), null, 'a lane never limited names nobody');
    assert.equal(line('ready_to_sign'), null, 'an unreadable limit names nobody');
  } finally { await m.unmount(); }
});
