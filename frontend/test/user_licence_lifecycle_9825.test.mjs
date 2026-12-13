/** D9825: user licence transition menu, account scoping and renewal payloads for the mounted Worker contract. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { RENEWABLE, STATUSES, TRANSITIONS } from '../../cloudflare-worker/src/services/userLicences.ts';
import { availableActions, renewalBody, selectLifecycle } from '../src/pages/admin/licences/userLicenceLifecycleModel.js';

test('D9825 offers exactly the Worker transitions from each status, with renewal first where allowed', () => {
  for (const status of STATUSES) {
    const actions = Object.keys(TRANSITIONS);
    const expected = actions.filter((action) => TRANSITIONS[action].from.includes(status));
    if (RENEWABLE.includes(status)) expected.unshift('renew');
    assert.deepEqual(availableActions({ licence: { status, revision: 7 }, actions }), expected, status);
  }
});

test('D9825 suppresses writes with no revision or a status action absent from the Worker response', () => {
  assert.deepEqual(availableActions({ licence: { status: 'proposed', revision: null }, actions: ['activate'] }), []);
  assert.deepEqual(availableActions({ licence: { status: 'proposed', revision: 0 }, actions: ['terminate'] }), ['terminate']);
});

test('D9825 selects the current licence and its own history by UID, including a genuinely empty term list', () => {
  const first = { uid: 'other', terms: [{ term_no: 3 }] };
  const current = { uid: 'current', terms: [] };
  const matching = { id: 10, licence_uid: 'current' };
  const history = [{ id: 9, licence_uid: 'other' }, matching];
  const answer = { licences: [first, current], history, actions: ['suspend'] };
  assert.deepEqual(selectLifecycle(answer, 'current'), { licence: current, others: [first], history: [matching], actions: ['suspend'] });
  assert.throws(() => selectLifecycle(answer, 'wrong'));
  assert.throws(() => selectLifecycle({ ...answer, licences: [{ uid: 'current' }] }, 'current'));
});

test('D9825 renewal sends the read revision, dates, agreement, terms and explicit reason', () => {
  const form = { starts_on: '2027-07-01', ends_on: '', agreement_version: ' v3 ', pairs: [{ name: ' Notice ', value: ' 60 days ' }] };
  assert.deepEqual(renewalBody(form, 6, 'Written agreement'), {
    errors: {},
    body: { expected_revision: 6, starts_on: '2027-07-01', ends_on: null, agreement_version: 'v3', renewal_terms: { Notice: '60 days' }, reason: 'Written agreement' },
  });
});

test('D9825 renewal stops non-increasing dates and duplicate or incomplete terms on their fields', () => {
  const starts_on = '2027-07-01';
  const form = { starts_on, ends_on: starts_on, agreement_version: '', pairs: [{ name: 'Notice', value: '60 days' }, { name: ' Notice ', value: '90 days' }] };
  assert.deepEqual(renewalBody(form, 6, 'Written agreement').errors, {
    ends_on: 'The end date must be after the start date.', renewal_terms: 'Use each renewal term label once.',
  });
  assert.deepEqual(Object.keys(renewalBody({ ...form, starts_on: '', pairs: [{ name: 'Notice', value: '' }] }, 6, 'Written agreement').errors), ['starts_on', 'renewal_terms']);
});
