/**
 * D11267 (#11267): a primary licence that is not in force is shown with its status, never as held and never as none.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/withheld_licence_11267.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { LicencesBlock } from '../src/pages/investor/settings/FirmStatusBlocks.jsx';
import { licencesView, withheldLabel, NOT_RECORDED } from '../src/pages/account/licencesModel.js';

const draw = (data) => renderToStaticMarkup(createElement(MemoryRouter, null,
  createElement(LicencesBlock, { read: { kind: 'ok', data }, retry() {} }))).replace(/<[^>]+>/g, '');
const investor = { licence: 'investor', label: 'Investor', is_primary: true };

test('each status has its words; one the Worker did not record is "Not recorded"', () => {
  assert.deepEqual(['suspended', 'expired', 'terminated', 'proposed'].map(withheldLabel), ['Suspended', 'Expired', 'Ended', 'Not started']);
  assert.equal(withheldLabel(null), NOT_RECORDED);
});

test('a missing or malformed list is empty', () => {
  assert.deepEqual(licencesView({ withheld: 'x' }), { held: [], withheld: [], addable: [] });
  assert.deepEqual(licencesView({ withheld: [investor] }).withheld, [investor]);
});

test('Firm Settings names a withheld licence instead of saying that none is recorded', () => {
  const only = draw({ held: [], withheld: [{ ...investor, status: 'suspended' }] });
  assert.match(only, /Investor · Suspended, not in force/);
  assert.doesNotMatch(only, /No licence is recorded/);
  assert.match(draw({ held: [], withheld: [] }), /No licence is recorded/);
  assert.doesNotMatch(draw({ held: [investor], withheld: [] }), /not in force/);
});
