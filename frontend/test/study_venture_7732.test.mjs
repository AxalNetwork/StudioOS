// D7732 (#7732) — the study's Customers and demand and Entry strategy and risks sections, mounted on synthetic
// D7722 reads. Every name, figure and month below is a bracketed fixture.
//
// Run with:
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/study_venture_7732.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import CustomersAndDemand from '../src/pages/research/study/sections/CustomersAndDemand.jsx';
import EntryAndRisks from '../src/pages/research/study/sections/EntryAndRisks.jsx';
import { researchStudyVentureApi } from '../src/lib/api/researchStudyVenture.js';
import { researchStudiesApi } from '../src/lib/api/researchStudies.js';
import { researchStudyQuestionsApi } from '../src/lib/api/researchStudyQuestions.js';
import {
  demandSegments, directionOf, errorState, evidenceEntry, openRiskQuestions, paybackCell, readinessRows, stageRows,
} from '../src/pages/research/study/studyVentureRead.js';
import { mountContracts } from './_contracts_dom.mjs';

const h = React.createElement;
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const byTid = (ui, id) => ui.nodes().find((n) => ui.props(n)?.['data-testid'] === id) || null;
const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const states = (ui) => ui.nodes().map((n) => ui.props(n)?.['data-platform-state']).filter(Boolean);
const retry = async (ui) => {
  const b = ui.nodes().find((n) => ui.props(n)?.['data-state-retry'] !== undefined && n.tagName === 'BUTTON');
  assert.ok(b, 'a Retry button');
  await act(async () => { ui.props(b).onClick({ stopPropagation() {} }); });
};
const settle = async (ui) => { for (let i = 0; i < 6; i += 1) await ui.flush(); };

const SEG = { uid: 'seg-a', name: '[Solo practices]', validate_segment: { state: 'readable', id: 4, name: '[Dentists]' }, sample_note: '[Seven calls]',
  sample_limits: '[Germany only]', version: 3, customer_countries: [], industry_codes: [], beachhead: true };
const DATA = { venture: { state: 'readable', id: 9, name: '[Venture]' }, study: { product: '[Booking]' }, segments: [SEG], archived_segments: [] };

// An interview carrying everything a careless read might: a person's name, a company, a note and a quote with no
// consent. Only `phrases` is the Worker's consented projection.
const LEAKY = {
  uid: 'ref-i1', reference_kind: 'discovery_interview', status: 'done', counted: true, date: '[2026-10-02]', fit: '[strong]',
  segment_id: 4, segment_name: '[Dentists]', phrases: ['[We lose two appointments a day]'], direction: ['supports'],
  interviewee_name: '[Maya Ruiz]', name: '[Maya Ruiz]', company: '[Atlas Orchard Dental]', company_name: '[Atlas Orchard Dental]',
  notes: '[Private note about Maya]', note: '[Private note about Maya]', quote: '[Unconsented quote]', raw_quote: '[Unconsented quote]',
};
const PAID_TEST = { uid: 'ref-e1', reference_kind: 'validate_experiment', title: '[Landing page at EUR 49]', method: '[Paid test]',
  result: '[1.2% sign-up]', status: 'done', counted: true, direction: ['contradicts'] };
const WOULD_PAY = { uid: 'ref-d1', reference_kind: 'validate_demand_signal', kind: 'would_pay', status: 'confirmed', stage: 'stated_willingness',
  counted: true, amount_cents: 4900, currency: 'EUR', period: 'month', date: '[2026-10-14]', direction: 'direction not recorded', contact: '[Maya Ruiz]' };
const DEMAND = { state: 'ok', validate: { state: 'ok', withheld: [{ uid: 'r9', kind: 'discovery_interview', state: 'refused' }], segments: [
  { segment: 'seg-a', validate_segment_id: 4, name: '[Solo practices]', sample_note: '[Seven calls]', interviews_held: 7, experiments_with_results: 1,
    stages: { waitlist: null, need: null, stated_willingness: 1, letter_of_intent: null, pre_sale: null, trial: null, repeat: null },
    evidence: [LEAKY, PAID_TEST, WOULD_PAY] },
  { segment: null, validate_segment_id: null, name: 'No segment recorded', sample_note: null, interviews_held: 0, experiments_with_results: 0,
    stages: {}, evidence: [{ uid: 'ref-e2', reference_kind: 'validate_experiment', title: '[Newsletter offer]', status: 'planned', counted: false, direction: 'direction not recorded' }] },
] }, grow: { state: 'ok', readings: [], withheld: [] } };

const CHANNEL = { uid: 'ref-c1', is_current: false,
  attached: { month: '[2026-09]', currency: 'USD', spend_cents: 180000, customers: 10, cac_cents: 18000, cac_reason: null },
  current: { month: '[2026-11]', currency: 'USD', spend_cents: 192000, customers: 8, cac_cents: 24000, cac_reason: null },
  payback: [{ sizing_ref: 'ref-s1', month: '[2026-11]', state: 'recorded', label: 'Payback on revenue', months: 4.444,
    inputs: { channel_cac_cents: 24000, cac_currency: 'USD', annual_revenue_per_account: 648, revenue_currency: 'USD' } }] };
const CHANNEL_NR = { uid: 'ref-c2', is_current: true,
  attached: { month: '[2026-09]', currency: 'USD', spend_cents: 310000, customers: 10, cac_cents: 31000, cac_reason: null },
  current: { month: '[2026-11]', currency: 'USD', spend_cents: 50000, customers: 0, cac_cents: null, cac_reason: '[No customer attributed]' },
  payback: [{ sizing_ref: 'ref-s1', month: '[2026-11]', state: 'not_recorded', reason: '[No customer attributed]', label: 'Payback on revenue', months: null,
    inputs: { channel_cac_cents: null, cac_currency: null, annual_revenue_per_account: 648, revenue_currency: 'USD' } }] };
const READINESS = { uid: 'ref-r1', kind: 'grow_market_readiness', name: '[Germany]', score: null, out_of: 40, parts: [
  { part: 'demand', score: 7, out_of: 10, source: '[Validate interviews]', state: 'recorded' },
  { part: 'partners', score: null, out_of: 10, source: null, state: 'not_recorded' }] };
const ENTRY = { state: 'ok', validate: { state: 'ok', segments: [], withheld: [] }, grow: { state: 'ok', readings: [READINESS], withheld: [] },
  entry_plan: { state: 'ok', channels_state: 'ok', channels: [CHANNEL, CHANNEL_NR], sizing_withheld: [],
    sizing: [{ uid: 'ref-s1', version: 3, is_current: true, capacity_deals_per_month: 20, sales_cycle_months: 1.5, horizon_months: 24, retention_pct: 88, annual_revenue_per_account: 648, currency: 'USD' }] } };
const QUESTIONS = { recorded: true, questions: [
  { uid: 'q1', topic: 'risks', status: 'open', text: '[Will associations refer members?]', gap_note: '[No reply yet]' },
  { uid: 'q2', topic: 'risks', status: 'answered', text: '[Answered risk]' },
  { uid: 'q3', topic: 'pricing', status: 'open', text: '[Pricing question]' }] };

function stubs(t, over = {}) {
  const calls = { demand: 0, entry: 0, save: [], read: 0 };
  t.mock.method(researchStudyVentureApi, 'demand', async () => { calls.demand += 1; return over.demand ? over.demand(calls.demand) : DEMAND; });
  t.mock.method(researchStudyVentureApi, 'entryPlan', async () => { calls.entry += 1; return over.entry ? over.entry(calls.entry) : ENTRY; });
  t.mock.method(researchStudyQuestionsApi, 'list', async () => (over.questions ? over.questions() : QUESTIONS));
  t.mock.method(researchStudiesApi, 'saveSegment', async (uid, segUid, body) => { calls.save.push([uid, segUid, body]); return { ok: true }; });
  t.mock.method(researchStudiesApi, 'read', async () => { calls.read += 1; return DATA; });
  return calls;
}
async function mount(t, Section, props = {}) {
  const ui = await mountContracts(h(Section, { projectUid: 'p1', data: DATA, archived: false, replace() {}, retry() {}, ...props }), '/research/projects/p1/study');
  const once = ui.unmount;
  let done = false;
  ui.unmount = async () => { if (!done) { done = true; await once(); } };
  t.after(() => ui.unmount());
  await settle(ui);
  return ui;
}

test('privacy: an interview’s name, company, note and unconsented quote never reach the page; the consented phrase does', async (t) => {
  // Mutations checked: evidenceEntry spreading the whole record (`...e`) → the name assert fails; quotes read from
  // `quote` as well → the unconsented quote appears; the consented phrase dropped → its assert fails.
  stubs(t);
  const ui = await mount(t, CustomersAndDemand);
  const text = ui.text();
  for (const leak of ['Maya Ruiz', 'Atlas Orchard Dental', 'Private note about Maya', 'Unconsented quote']) assert.doesNotMatch(text, new RegExp(leak.replace(/[[\]]/g, '\\$&')), leak);
  assert.match(textOf(byTid(ui, 'quotes-seg-a')), /We lose two appointments a day/);
  assert.deepEqual(Object.keys(evidenceEntry(LEAKY)).sort(), ['counted', 'date', 'direction', 'fit', 'group', 'kind', 'quotes', 'status', 'uid']);
});

test('the section files read Validate and Grow only through researchStudyVenture.js', () => {
  // Mutation checked: importing cycleValidate.js into CustomersAndDemand.jsx → the import assert fails.
  const allowed = new Set(['researchStudyVenture.js', 'researchStudies.js', 'researchStudyQuestions.js']);
  for (const f of ['CustomersAndDemand.jsx', 'EntryAndRisks.jsx']) {
    const src = read(`frontend/src/pages/research/study/sections/${f}`);
    const apis = [...src.matchAll(/from '([^']*lib\/api[^']*)'/g)].map((m) => m[1].split('/').pop());
    assert.ok(apis.includes('researchStudyVenture.js'), f);
    assert.deepEqual(apis.filter((a) => !allowed.has(a)), [], `${f} imports only the study's own clients`);
    assert.doesNotMatch(src, /\bfetch\(|lib\/api\.js'|cycleValidate|cycleGrow|growCycle/, f);
  }
  assert.doesNotMatch(read('frontend/src/pages/research/study/studyVentureRead.js'), /^import /m, 'the readings import nothing');
});

test('Customers and demand: interview counts and dates per segment, a failed paid test beside positive interviews, stages as recorded', async (t) => {
  // Mutations checked: interviews_held recomputed from the list → it reads 1, not 7; a contradicting experiment
  // filtered out of `measured` → the paid-test assert fails; trial given a value → its Not recorded assert fails;
  // "Would pay" worded as committed → the stated assert fails; the unsegmented group dropped → its assert fails.
  stubs(t);
  const ui = await mount(t, CustomersAndDemand);
  const seg = textOf(byTid(ui, 'segment-seg-a'));
  assert.equal(textOf(byTid(ui, 'held-seg-a')), '7');
  assert.match(textOf(byTid(ui, 'interviews-seg-a')), /\[2026-10-02\]/);
  assert.match(textOf(byTid(ui, 'interview-ref-i1')), /Supports/);
  assert.match(textOf(byTid(ui, 'experiment-ref-e1')), /\[Landing page at EUR 49\].*Result: \[1\.2% sign-up\].*Contradicts/);
  assert.ok(seg.indexOf('Supports') >= 0 && seg.indexOf('Contradicts') >= 0, 'both directions in one segment');
  assert.match(textOf(byTid(ui, 'record-ref-d1')), /Would pay \(stated, not committed\)/);
  assert.equal(textOf(byTid(ui, 'stage-seg-a-stated_willingness')), '1');
  assert.match(textOf(byTid(ui, 'stage-seg-a-trial')), /Validate records no unpaid trial/);
  assert.match(textOf(byTid(ui, 'stage-seg-a-waitlist')), /None attached/);
  assert.match(textOf(byTid(ui, 'segment-none:1')), /No segment recorded.*\[Newsletter offer\].*Direction not recorded/);
  assert.match(textOf(byTid(ui, 'validate-withheld')), /1 attached record is not shown: 1 refused/);
});

test('a refused Validate read reads Refused; a failed read reads Unavailable with Retry; never an empty list', async (t) => {
  // Mutations checked: blockState treating 'refused' as unavailable → no refused state; a thrown read drawn as an
  // empty section → no Retry; Retry not reading again → the call count stays 1.
  stubs(t, { demand: () => ({ ...DEMAND, validate: { state: 'refused' } }) });
  let ui = await mount(t, CustomersAndDemand);
  assert.ok(states(ui).includes('refused'));
  assert.doesNotMatch(ui.text(), /No interview attached/);
  await ui.unmount();
  t.mock.restoreAll();
  const calls = stubs(t, { demand: (n) => { if (n === 1) throw Object.assign(new Error('down'), { status: 503 }); return DEMAND; } });
  ui = await mount(t, CustomersAndDemand);
  assert.ok(byTid(ui, 'demand-unavailable'));
  assert.ok(states(ui).includes('unavailable'));
  await retry(ui);
  await settle(ui);
  assert.equal(calls.demand, 2);
  assert.equal(textOf(byTid(ui, 'held-seg-a')), '7');
});

test('a study with no venture says why and links to Scope, in both sections, and reads nothing', async (t) => {
  // Mutation checked: the read sent with no venture → the call count is 1.
  const calls = stubs(t);
  for (const Section of [CustomersAndDemand, EntryAndRisks]) {
    const ui = await mount(t, Section, { data: { ...DATA, venture: null } });
    assert.match(textOf(byTid(ui, 'venture-none')), /not linked to a venture.*Link the venture in Scope/);
    assert.equal(ui.props(byTid(ui, 'link-scope')).href, '/research/projects/p1/study/scope');
    await ui.unmount();
  }
  assert.equal(calls.demand + calls.entry, 0);
});

test('the sample note and limits save through the study segment’s route, and an archived study is read-only', async (t) => {
  // Mutations checked: the save body losing the segment's version → the version assert fails; archived still
  // offering Save → the archived assert fails.
  const calls = stubs(t);
  let ui = await mount(t, CustomersAndDemand);
  const input = byTid(ui, 'input-sample_note-seg-a');
  await act(async () => { ui.props(input).onChange({ target: { value: '[Nine calls]' } }); });
  await act(async () => { ui.props(byTid(ui, 'sample-seg-a')).onSubmit({ preventDefault() {} }); });
  await settle(ui);
  assert.equal(calls.save.length, 1);
  const [, segUid, body] = calls.save[0];
  assert.equal(segUid, 'seg-a');
  assert.deepEqual([body.sample_note, body.sample_limits, body.version, body.validate_segment_id], ['[Nine calls]', '[Germany only]', 3, 4]);
  assert.equal(calls.read, 1, 'the whole study is read again after a save');
  await ui.unmount();
  ui = await mount(t, CustomersAndDemand, { archived: true });
  assert.equal(byTid(ui, 'save-sample-seg-a'), null);
  assert.match(textOf(byTid(ui, 'sample-seg-a')), /\[Seven calls\]/);
});

test('Entry: a channel’s pinned month beside the measured month, payback only as returned with both inputs named', async (t) => {
  // Mutations checked: the measured reading drawn from `attached` → the 2026-11 assert fails; payback drawn from
  // its inputs when not recorded → "months" appears for the second channel; the inputs line dropped → "revenue per
  // account" is missing.
  stubs(t);
  const ui = await mount(t, EntryAndRisks);
  assert.match(textOf(byTid(ui, 'assumed-ref-c1')), /Assumed then · pinned · \[2026-09\].*CAC \$180/);
  assert.match(textOf(byTid(ui, 'measured-ref-c1')), /Measured now · \[2026-11\].*CAC \$240/);
  assert.equal(textOf(byTid(ui, 'payback-months-ref-c1-0')), '4.4 months');
  const nr = textOf(byTid(ui, 'payback-ref-c2-0'));
  assert.match(nr, /\[No customer attributed\]/);
  assert.doesNotMatch(nr, /\bmonths\b/);
  assert.match(nr, /CAC not recorded · revenue per account 648 USD a year/);
  assert.match(textOf(byTid(ui, 'measured-ref-c2')), /\[No customer attributed\]/);
  assert.match(textOf(byTid(ui, 'sizing-ref-s1')), /Sales capacity20 deals a month.*Retention88 % a year/);
  assert.match(textOf(byTid(ui, 'readiness-ref-r1')), /Demand 7 of 10 · \[Validate interviews\]/);
  assert.match(textOf(byTid(ui, 'readiness-total-ref-r1')), /No total/);
  assert.match(textOf(byTid(ui, 'entry-risks')), /\[Will associations refer members\?\].*gap: \[No reply yet\]/);
  assert.doesNotMatch(textOf(byTid(ui, 'entry-risks')), /Answered risk|Pricing question/);
});

test('Entry: Grow refused reads Refused, an unreadable entry plan reads Unavailable with Retry', async (t) => {
  // Mutations checked: channels_state ignored → the channels render and no refused state; the plan's failure
  // drawn as no channels → no Retry.
  stubs(t, { entry: () => ({ ...ENTRY, grow: { state: 'refused' }, entry_plan: { ...ENTRY.entry_plan, channels: [], channels_state: 'refused' } }) });
  let ui = await mount(t, EntryAndRisks);
  assert.ok(byTid(ui, 'channels-problem'));
  assert.ok(byTid(ui, 'readiness-problem'));
  assert.ok(states(ui).includes('refused'));
  assert.doesNotMatch(ui.text(), /No Grow channel is referenced/);
  await ui.unmount();
  t.mock.restoreAll();
  const calls = stubs(t, { entry: (n) => (n === 1 ? { ...ENTRY, entry_plan: { state: 'unreadable', reason: 'source_read_failed' } } : ENTRY) });
  ui = await mount(t, EntryAndRisks);
  assert.ok(byTid(ui, 'plan-problem'));
  await retry(ui);
  await settle(ui);
  assert.equal(calls.entry, 2);
  assert.ok(byTid(ui, 'channel-ref-c1'));
});

test('the pure readings: stages, payback cells, readiness totals and open risk questions', () => {
  // Mutations checked: paybackCell trusting months without state 'recorded' → the not-recorded case returns 4;
  // readiness summing the parts → total 7; openRiskQuestions keeping answered ones → length 2.
  assert.deepEqual(stageRows({ pre_sale: 2 }).map((r) => [r.key, r.state]),
    [['waitlist', 'none'], ['need', 'none'], ['stated_willingness', 'none'], ['letter_of_intent', 'none'], ['pre_sale', 'value'], ['trial', 'not_recorded'], ['repeat', 'not_recorded']]);
  assert.equal(paybackCell({ state: 'not_recorded', months: 4, reason: 'x', inputs: {} }).months, null);
  assert.equal(paybackCell({ state: 'recorded', months: 4, inputs: {} }).months, 4);
  assert.equal(readinessRows({ state: 'ok', readings: [READINESS] })[0].total, null);
  assert.equal(readinessRows({ state: 'ok', readings: [{ ...READINESS, score: 30 }] })[0].total, 30);
  assert.equal(openRiskQuestions(QUESTIONS).length, 1);
  assert.deepEqual(demandSegments({ state: 'refused' }, [SEG]), []);
});

// Review of #9776: four rules the section tests did not reach. Each assert below fails with its rule removed:
// the `mixed` branch, the 429 exception, `e.counted &&` in `held`, and the finite-months guard in paybackCell.
test('the pure readings: mixed direction, a rate-limited read, counted interviews only, and finite payback months', () => {
  // A record that both supports and contradicts stays together; it is neither read as only one nor dropped.
  assert.equal(directionOf({ direction: ['supports', 'contradicts'] }), 'mixed');
  assert.equal(directionOf({ direction: ['contradicts', 'supports'] }), 'mixed');
  assert.equal(directionOf({ direction: ['contradicts'] }), 'contradicts');

  // A 429 is a failed read that can be retried, never a refusal in the Worker's words; other 4xx are refusals.
  assert.equal(errorState({ status: 429 }), 'unavailable');
  assert.equal(errorState({ status: 403 }), 'refused');
  assert.equal(errorState({ status: 503 }), 'unavailable');

  // Only counted interviews date the "held from / to" range; an uncounted one does not widen it.
  const iv = (uid, date, counted) => ({ uid, reference_kind: 'discovery_interview', status: 'completed', date, counted, direction: ['supports'] });
  const [g] = demandSegments({ state: 'ok', segments: [{ segment: null, name: '[Segment]', stages: {},
    evidence: [iv('a', '2026-10-01', false), iv('b', '2026-10-10', true), iv('c', '2026-10-20', true), iv('d', '2026-11-30', false)] }] }, []);
  assert.equal(g.held_from, '2026-10-10');
  assert.equal(g.held_to, '2026-10-20');

  // A `recorded` payback without a finite month count stays Not recorded; it never reaches the page as a number.
  for (const months of [undefined, null, '4', Number.NaN, Number.POSITIVE_INFINITY]) {
    const cell = paybackCell({ state: 'recorded', months, inputs: {} });
    assert.equal(cell.state, 'not_recorded', `months ${String(months)}`);
    assert.equal(cell.months, null);
  }
});
