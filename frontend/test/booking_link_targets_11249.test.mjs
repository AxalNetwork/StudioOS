/**
 * #11249 (D11249): Practice › Sessions › Booking links. A link is created only from a bookable session type and, for a
 * cohort link, one of the advisor's own cohorts; a link nobody can open says why and is repaired on its card.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { h, mountForm, textOf } from './_form_d695.mjs';
import { api } from '../src/lib/api.js';
import BookingLinksPanel from '../src/pages/advisor/practice/BookingLinksPanel.jsx';

const TYPES = [
  { id: 11, name: 'Strategy hour', price_cents: 5000, is_active: true },
  { id: 12, name: 'Draft type', price_cents: null, is_active: true },
  { id: 13, name: 'Paused type', price_cents: 5000, is_active: false },
  { id: 14, name: 'Open hour', is_included: true, price_cents: 0, is_active: true },
];
const link = (over) => ({ id: 21, slug: 'ada/strategy', session_type_id: 11, audience: 'public', cohort_ref: null, requires_payout_account: false, note: null, is_active: true, opens_count: 0, booking_count: 0, problem: null, cohort: null, ...over });
const COHORTS = { items: [{ cohort_cycle_id: 9, cohort: { year: 2026, month: 11 } }] };

/** The panel over a stubbed client; `sent` holds every write. */
async function panel(t, { links = [], cohorts = async () => COHORTS, patch = async () => ({}) } = {}) {
  const sent = [];
  let reads = 0;
  const real = { ...api };
  Object.assign(api, {
    listMyAdvisorCohorts: () => { reads += 1; return cohorts(reads); },
    createMyAdvisorBookingLink: async (body) => { sent.push(['POST', body]); return {}; },
    updateMyAdvisorBookingLink: async (id, body) => { sent.push(['PATCH', id, body]); return patch(); },
  });
  const v = await mountForm(h(BookingLinksPanel, { links, types: TYPES, onChanged: async () => {} }));
  t.after(async () => { await v.unmount(); Object.assign(api, real); });
  const pick = async (id, value) => {
    const { act } = await import('react');
    await act(async () => v.props(v.by(id)).onChange({ target: { value } })); await v.flush();
  };
  const options = (id) => v.nodes().filter((n) => n.tagName === 'OPTION' && n.parentNode === v.by(id)).map((n) => [textOf(n), Boolean(v.props(n).disabled)]);
  const audience = async (value) => {
    const sel = v.nodes().filter((n) => n.tagName === 'SELECT').find((n) => textOf(n).includes('One cohort only'));
    const { act } = await import('react');
    await act(async () => v.props(sel).onChange({ target: { value } })); await v.flush();
  };
  return { ...v, sent, pick, options, audience, reads: () => reads };
}

test('a new link starts with no session type, and only bookable ones can be chosen', async (t) => {
  const v = await panel(t, { links: [link()] });
  await v.click('New link');
  assert.deepEqual(v.options('link-type-select'), [['Choose a session type', false], ['Strategy hour (has a link)', true],
    ['Draft type (not bookable yet)', true], ['Paused type (not bookable yet)', true], ['Open hour', false]]);
  await v.submit();
  assert.match(v.text(), /Use lowercase/);
  assert.deepEqual(v.sent, []);
  assert.equal(v.reads(), 0, 'the cohorts were read for a public link');
});

test('a type that is not bookable offers no link to create', async (t) => {
  const v = await panel(t);
  assert.match(textOf(v.by('unlinked-a3-12')), /Make this session type bookable above/);
  assert.doesNotMatch(textOf(v.by('unlinked-a3-12')), /Create link/);
  assert.match(textOf(v.by('unlinked-a3-14')), /Create link/);
});

test('a cohort link is picked from the advisor’s own cohorts and sends the cohort’s id', async (t) => {
  const v = await panel(t);
  await v.click('New link');
  await v.pick('link-type-select', '14');
  await v.audience('cohort');
  assert.deepEqual(v.options('link-cohort-select').map(([name]) => name), ['Choose a cohort', 'November 2026']);
  await v.submit();
  assert.match(v.text(), /A cohort link needs the cohort it admits/);
  await v.pick('link-cohort-select', '9');
  await v.submit(); await v.flush();
  assert.deepEqual(v.sent.map(([m, b]) => [m, b.session_type_id, b.audience, b.cohort_ref]), [['POST', 14, 'cohort', '9']]);
});

test('an advisor with no cohort is told so', async (t) => {
  const none = await panel(t, { cohorts: async () => ({ items: [] }) });
  await none.click('New link'); await none.audience('cohort');
  assert.match(textOf(none.by('link-no-cohorts')), /You are not assigned to a cohort/);
});

test('cohorts that could not be read are not called none, and can be read again', async (t) => {
  const failed = await panel(t, { cohorts: async (n) => { if (n === 1) throw new Error('down'); return COHORTS; } });
  await failed.click('New link'); await failed.audience('cohort');
  assert.match(failed.text(), /Your cohorts could not be read\. This is not a claim that you have none\./);
  await failed.click('Retry'); await failed.flush();
  assert.ok(failed.by('link-cohort-select'), 'Try again did not read them');
});

test('a link nobody can open says why and is repaired on its card; a working one shows neither', async (t) => {
  const problem = (code, message) => ({ code, message });
  const v = await panel(t, { links: [
    link({ id: 31, session_type_id: null, problem: problem('session_type_missing', 'Nobody can open this link: it names no session type.') }),
    link({ id: 32, slug: 'ada/batch', audience: 'cohort', cohort_ref: 'Spring cohort', problem: problem('cohort_not_found', 'Nobody can open this link: the cohort it names is not a cohort on record.') }),
    link({ id: 33, slug: 'ada/ok', audience: 'cohort', cohort_ref: '9', cohort: { year: 2026, month: 11 } }),
  ] });
  assert.ok(!v.by('problem-a3-33'));
  assert.match(textOf(v.by('link-a3-33')), /One cohort only \(November 2026\)/);
  assert.match(textOf(v.by('problem-a3-31')), /names no session type/);
  await v.click('Choose another session type');
  assert.equal(v.props(v.by('repair-save-a3-31')).disabled, true, 'Save works with nothing chosen');
  await v.pick('link-type-select', '11');
  await v.click('Save'); await v.flush();
  await v.click('Choose its cohort'); await v.flush();
  await v.pick('link-cohort-select', '9');
  await v.click('Save'); await v.flush();
  assert.deepEqual(v.sent, [['PATCH', 31, { session_type_id: 11 }], ['PATCH', 32, { cohort_ref: '9' }]]);
});

test('a refused repair stays on the card with the Worker’s sentence', async (t) => {
  const v = await panel(t, { links: [link({ id: 31, session_type_id: null, problem: { code: 'session_type_missing', message: 'Nobody can open this link.' } })],
    patch: async () => { throw new Error('This session type is not bookable yet.'); } });
  await v.click('Choose another session type');
  await v.pick('link-type-select', '11');
  await v.click('Save'); await v.flush();
  assert.match(textOf(v.by('problem-a3-31')), /This session type is not bookable yet\./);
  assert.ok(v.by('link-type-select'), 'the form closed over a refusal');
});
