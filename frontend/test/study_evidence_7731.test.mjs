/**
 * D7731 (#7731, canvas D7703-p2 RST-08) — the study's Evidence and findings section.
 * The section is mounted with its API modules mocked: the Worker's answers are the
 * only source of figures, kinds and link states, and a sentinel in each record field
 * catches any field a refused or gone reference must not show.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import EvidenceAndFindings from '../src/pages/research/study/sections/EvidenceAndFindings.jsx';
import { researchObservationsApi } from '../src/lib/api/researchObservations.js';
import { researchStudyRefsApi } from '../src/lib/api/researchStudyRefs.js';
import { researchStudyQuestionsApi } from '../src/lib/api/researchStudyQuestions.js';
import { researchProjectFindingsApi } from '../src/lib/api/researchProjectFindings.js';
import { researchStudyStatusApi } from '../src/lib/api/researchStudyStatus.js';
import {
  FIGURE_KINDS, REVENUE_CAVEAT, figureOf, missingPart, nothingHeld, questionEvidence, refStateView, searchFilters,
} from '../src/pages/research/study/studyEvidenceRead.js';
import { mountContracts } from './_contracts_dom.mjs';

const txt = (node) => (node.nodeType === 3 ? node.textContent || '' : node.childNodes?.length ? node.childNodes.map(txt).join('') : node.textContent || '');
const SRC = { source_id: 'eurostat_sbs', source_name: 'Eurostat SBS', source_url: 'https://ec.europa.eu/eurostat', methodology_url: 'https://ec.europa.eu/eurostat/sbs-methods',
  license_or_usage_note: 'Reuse with attribution', limitations: 'Enterprises, not establishments', observation_status: 'estimate',
  retrieved_at: '2026-11-12T00:00:00Z', geography_code: 'DE', industry_scheme: 'nace_rev2', industry_code: '86.23' };
const enterprises = { id: 501, ...SRC, metric_key: 'sbs_enterprises', metric_label: 'Enterprises - number', value: 41200, unit: 'enterprises',
  scale: 'units', currency: null, statistical_unit: 'enterprise', period: '2023' };
const turnover = { id: 502, ...SRC, metric_key: 'sbs_net_turnover', metric_label: 'Net turnover - million euro', value: 14600, unit: 'EUR',
  scale: 'millions', currency: 'EUR', statistical_unit: 'enterprise', period: '2023' };
const persons = { id: 503, ...SRC, metric_key: 'sbs_persons_employed', metric_label: 'Persons employed - number', value: 196500, unit: 'persons',
  scale: 'units', currency: null, statistical_unit: 'enterprise', period: '2023' };
const ok = (uid, kind, pinned, extra = {}) => ({ uid, kind, state: 'ok', topic: 'size', label: `${kind} label`, source_label: `${uid} source label`,
  pinned_version: String(pinned?.id ?? '1'), current_version: String(pinned?.id ?? '1'), is_current: true, pinned, added_at: '2026-11-19 10:00:00', ...extra });
const FIVE = [
  ok('ref-dir', 'directory_market', { slug: 'dental', name: 'Dental software', supplied_count: 12 }),
  ok('ref-ent', 'market_observation', enterprises),
  ok('ref-tur', 'market_observation', turnover),
  ok('ref-siz', 'sizing_version', { version_number: 3 }),
  ok('ref-per', 'market_observation', persons),
];
const data = {
  study: { product: 'Booking', version: 4 }, venture: null,
  segments: [{ uid: 'seg-a', name: 'Solo practices', beachhead: true, customer_countries: ['DE'], industry_codes: ['86.23'], industry_scheme: 'nace_rev2' }],
};
const question = (links = [], extra = {}) => ({ uid: 'q-size', topic: 'size', text: 'How many practices?', status: 'open', version: 7, links, ...extra });

async function mount(t, options = {}) {
  const calls = { list: [], add: [], remove: [], addLink: [], removeLink: [], one: [], acknowledge: [] };
  let refs = options.refs ?? [];
  let questions = options.questions ?? [question()];
  t.mock.method(researchStudyRefsApi, 'list', async () => (options.refsError ? Promise.reject(options.refsError) : { refs, total: refs.length }));
  t.mock.method(researchStudyRefsApi, 'add', async (uid, body) => { calls.add.push([uid, body]); refs = [...refs, ok('ref-new', 'market_observation', enterprises)]; return {}; });
  t.mock.method(researchStudyRefsApi, 'remove', async (uid, refUid) => {
    calls.remove.push([uid, refUid]); refs = refs.filter((r) => r.uid !== refUid);
    // The Worker keeps the link and reports its reference removed.
    questions = questions.map((q) => ({ ...q, links: q.links.map((l) => (l.ref_uid === refUid ? { ...l, ref_removed: true, target_label: 'reference removed' } : l)) }));
    return { removed: refUid };
  });
  t.mock.method(researchStudyQuestionsApi, 'list', async () => ({ recorded: true, study_version: 4, counts: { total: questions.length, answered: 0, open: questions.length }, questions }));
  t.mock.method(researchStudyQuestionsApi, 'addLink', async (uid, qUid, body) => { calls.addLink.push([uid, qUid, body]); return {}; });
  t.mock.method(researchStudyQuestionsApi, 'removeLink', async (...args) => { calls.removeLink.push(args); return {}; });
  t.mock.method(researchProjectFindingsApi, 'list', async () => ({ items: options.findings ?? [], proposals: [] }));
  t.mock.method(researchStudyStatusApi, 'needsReview', async () => (options.review ? options.review() : { recorded: true, references: [], findings_question_changed: [] }));
  t.mock.method(researchStudyStatusApi, 'acknowledge', async (uid, refUid, note) => { calls.acknowledge.push([uid, refUid, note]); return { review: {} }; });
  t.mock.method(researchObservationsApi, 'one', async (id) => {
    calls.one.push(id);
    if (options.one) return options.one(id);
    return { observation: [enterprises, turnover, persons].find((o) => String(o.id) === String(id)), source: {}, revisions: [{ id: 777, position: 'newer' }] };
  });
  t.mock.method(researchObservationsApi, 'metrics', async () => ({ items: [{ metric_key: 'sbs_enterprises', source_id: 'eurostat_sbs', definition: 'Enterprises active in the reference year' }] }));
  t.mock.method(researchObservationsApi, 'list', async (filters) => {
    calls.list.push(filters);
    return options.search ? options.search(filters) : { items: [enterprises, turnover], total: 2, limit: 50, offset: 0 };
  });
  const ui = await mountContracts(React.createElement(EvidenceAndFindings, { projectUid: 'proj-1', data: options.data ?? data, archived: Boolean(options.archived) }));
  t.after(() => ui.unmount());
  await ui.flush();
  const byTest = (id) => ui.nodes().find((n) => ui.props(n)?.['data-testid'] === id);
  const submit = async (id) => { const form = byTest(id); assert.ok(form, id); await act(async () => { await ui.props(form).onSubmit({ preventDefault() {} }); }); await ui.flush(); };
  return { ui, calls, byTest, submit };
}

test('the five kinds of figure each carry their own label, placed by the Worker type and what is counted', async (t) => {
  const { ui, byTest } = await mount(t, { refs: FIVE });
  const expect = { companies_listed: 'ref-dir', eligible_customers: 'ref-ent', observed_spending: 'ref-tur', modelled: 'ref-siz', activity_proxy: 'ref-per' };
  for (const k of FIGURE_KINDS) {
    const group = byTest(`evidence-group-${k.key}`);
    assert.ok(group, k.key);
    assert.ok(txt(group).includes(k.label), `${k.key} carries ${k.label}`);
    assert.ok(txt(group).includes(`${expect[k.key]} source label`), `${expect[k.key]} sits under ${k.label}`);
    for (const [other, uid] of Object.entries(expect)) if (other !== k.key) assert.ok(!txt(group).includes(`${uid} source label`), `${uid} is not under ${k.label}`);
  }
  assert.deepEqual(FIGURE_KINDS.map((k) => k.label),
    ['Companies Axal lists', 'Eligible customers', 'Observed spending or revenue', 'Modelled TAM, SAM or SOM', 'Activity proxy'], 'five distinct words');
  // Turnover of an activity is the revenue of its enterprises, not customer spending.
  assert.ok(txt(byTest('evidence-group-observed_spending')).includes(REVENUE_CAVEAT));
  assert.ok(!txt(byTest('evidence-group-eligible_customers')).includes(REVENUE_CAVEAT));
  assert.match(ui.text(), /EUR 14600 millions/);
});

test('the kind never comes from the metric name', () => {
  const renamed = { ...persons, metric_key: 'sbs_enterprises', metric_label: 'Enterprises - number' };
  assert.equal(figureOf(ok('x', 'market_observation', renamed)).kind, 'activity_proxy');
  const countNamedTurnover = { ...enterprises, metric_key: 'sbs_net_turnover', metric_label: 'Net turnover' };
  assert.equal(figureOf(ok('x', 'market_observation', countNamedTurnover)).kind, 'eligible_customers');
  const spending = { ...turnover, statistical_unit: 'consumer_unit', metric_label: 'Enterprises' };
  assert.deepEqual(figureOf(ok('x', 'market_observation', spending)), { kind: 'observed_spending', caveat: null });
  assert.equal(figureOf(ok('x', 'market_figure', { figure: 'som' })).kind, 'modelled');
  assert.equal(figureOf(ok('x', 'discovery_interview', {})), null);
  assert.equal(figureOf({ uid: 'x', kind: 'market_observation', state: 'refused' }), null);
});

test('a refused reference reads Refused and a gone one No longer available, with none of the record fields', async (t) => {
  const refused = { uid: 'ref-refused', kind: 'market_figure', state: 'refused' };
  const gone = { uid: 'ref-gone', kind: 'directory_market', state: 'gone', topic: 'size', label: 'SENTINEL-LABEL', note: 'SENTINEL-NOTE',
    quality_rationale: 'SENTINEL-WHY', pinned_version: 'SENTINEL-PIN', added_at: '2026-11-02 08:00:00' };
  const { ui, byTest } = await mount(t, { refs: [refused, gone] });
  const r = byTest('evidence-ref-state-ref-refused');
  const g = byTest('evidence-ref-state-ref-gone');
  assert.ok(r && g);
  assert.match(txt(r), /Refused/);
  assert.match(txt(r), /Saved market figure/);
  assert.match(txt(g), /No longer available/);
  assert.match(txt(g), /Directory market/);
  assert.doesNotMatch(ui.text(), /SENTINEL/);
  assert.equal(refStateView(gone).word, 'No longer available');
  assert.deepEqual(Object.keys(refStateView(refused)).sort(), ['kindWord', 'sentence', 'state', 'word']);
  for (const k of FIGURE_KINDS) assert.doesNotMatch(txt(byTest(`evidence-group-${k.key}`)), /Saved market figure|Directory market/);
});

test('a failed reference read is Unavailable with Retry, never an empty list', async (t) => {
  const { ui, byTest } = await mount(t, { refsError: Object.assign(new Error('Busy'), { status: 503 }) });
  assert.match(ui.text(), /Unavailable/);
  assert.match(ui.text(), /Retry/);
  assert.equal(byTest('evidence-attached'), undefined);
  assert.doesNotMatch(ui.text(), /No reference attached/);
});

test('contradicting evidence is drawn beside supporting evidence on the same question', async (t) => {
  const links = [
    { uid: 'l-sup', direction: 'supports', target_kind: 'reference', ref_uid: 'ref-ent', ref_removed: false },
    { uid: 'l-con', direction: 'contradicts', target_kind: 'reference', ref_uid: 'ref-tur', ref_removed: false },
  ];
  const { byTest } = await mount(t, { refs: FIVE, questions: [question(links)] });
  const sup = byTest('evidence-question-q-size-supports');
  const con = byTest('evidence-question-q-size-contradicts');
  assert.ok(sup && con);
  assert.equal(sup.parentNode, con.parentNode, 'one grid holds both');
  assert.ok(sup.parentNode.childNodes.indexOf(con) === sup.parentNode.childNodes.indexOf(sup) + 1, 'contradicting sits next to supporting');
  assert.match(txt(sup), /Supporting · 1/);
  assert.match(txt(sup), /ref-ent source label/);
  assert.match(txt(con), /Contradicting · 1/);
  assert.match(txt(con), /ref-tur source label/);
});

test('removing a reference removes it from the question it was linked to, as the Worker reports', async (t) => {
  const links = [{ uid: 'l-sup', direction: 'supports', target_kind: 'reference', ref_uid: 'ref-ent', ref_removed: false }];
  const { ui, calls, byTest } = await mount(t, { refs: FIVE, questions: [question(links)] });
  assert.equal(ui.props(byTest('evidence-link-l-sup'))['data-live'], 'true');
  await act(async () => { ui.props(byTest('button-remove-ref-ref-ent')).onClick(); });
  await ui.flush();
  assert.deepEqual(calls.remove, [['proj-1', 'ref-ent']]);
  assert.equal(byTest('evidence-ref-ref-ent'), undefined);
  const link = byTest('evidence-link-l-sup');
  assert.equal(ui.props(link)['data-live'], 'false');
  assert.match(txt(link), /Reference removed/);
  assert.match(txt(byTest('evidence-question-q-size-supports')), /Supporting · 0/);
  // The pure reading: a removed reference is never counted as live evidence.
  const by = questionEvidence(question([{ ...links[0], ref_removed: true }]), new Map(FIVE.map((r) => [r.uid, r])));
  assert.deepEqual(by.supports.map((r) => [r.label, r.live]), [['Reference removed', false]]);
});

test('one country and one activity code find an enterprise count, attach it, and the inspector shows its provenance', async (t) => {
  const { ui, calls, byTest, submit } = await mount(t);
  await ui.click('Find');
  await ui.flush();
  assert.deepEqual(calls.list[0], { geography: 'DE', industry_code: '86.23', vintages: 'current', limit: 50 }, 'the codes as stored');
  assert.ok(byTest('evidence-result-501'));
  assert.match(txt(byTest('evidence-result-501')), /Eligible customers/);
  assert.match(txt(byTest('evidence-result-502')), new RegExp(REVENUE_CAVEAT));
  await act(async () => { ui.props(byTest('button-attach-501')).onClick(); });
  await submit('evidence-attach-sheet');
  assert.deepEqual(calls.add, [['proj-1', { kind: 'market_observation', source_key: '501', topic: 'size', segment_uid: 'seg-a', note: null, quality_rationale: null }]]);
  assert.ok(byTest('evidence-attached-501'), 'the result reads Attached once the Worker lists it');
  await act(async () => { ui.props(byTest('button-inspect-501')).onClick(); });
  await ui.flush();
  assert.deepEqual(calls.one, [501], 'the inspector reads the observation itself');
  const page = ui.text();
  for (const word of ['Period measured', '2023', 'Unit', 'enterprises', 'What it counts', 'enterprise', 'Status', 'Estimate', 'Eurostat SBS',
    'Methodology link', 'Usage note', 'Reuse with attribution', 'Limitations', 'Enterprises, not establishments',
    'Enterprises active in the reference year', '777']) {
    assert.ok(page.includes(word), `the inspector shows ${word}`);
  }
});

test('a search that holds nothing says so, names what is missing and shows no number', async (t) => {
  const { ui, calls, byTest } = await mount(t, {
    search: (f) => ({ items: [], total: f.period_from ? 0 : f.industry_code ? 3 : 9, limit: 50, offset: 0 }),
  });
  await ui.fill('Period', '2024');
  await ui.click('Find');
  await ui.flush();
  const box = byTest('evidence-nothing-held');
  assert.ok(box);
  assert.match(txt(box), /No observation is held for DE and 86\.23 in 2024\./);
  assert.match(txt(box), /Missing: the period\./);
  assert.match(txt(box), /No placeholder number/);
  assert.equal(byTest('evidence-results'), undefined);
  assert.doesNotMatch(txt(box).replace(/86\.23|2024/g, ''), /\d/, 'no number on the screen');
  assert.deepEqual(calls.list.map((f) => [f.period_from ?? null, f.industry_code ?? null]), [['2024', '86.23'], [null, '86.23']]);
  assert.equal(missingPart({ year: '', withoutPeriod: 0, withoutCode: 4 }), 'activity code');
  assert.equal(missingPart({ year: '2024', withoutPeriod: 0, withoutCode: 0 }), 'geography');
  assert.match(nothingHeld({ country: 'DE', code: '86.23', year: '', missing: 'geography' }).missing, /Missing: the geography/);
  assert.equal(searchFilters({ country: 'DE', code: '' }), null);
  assert.ok(searchFilters({ country: 'DE', code: '86.23', year: '23' }).error);
});

test('a segment with no activity code names it and runs no search', async (t) => {
  const noCode = { ...data, segments: [{ ...data.segments[0], industry_codes: [] }] };
  const { ui, calls, byTest } = await mount(t, { data: noCode });
  assert.match(txt(byTest('evidence-scope-gaps')), /Missing: the activity code/);
  await assert.rejects(ui.click('Find'), /Disabled button: Find/);
  assert.equal(calls.list.length, 0);
});

test('an archived project is read-only', async (t) => {
  const links = [{ uid: 'l-sup', direction: 'supports', target_kind: 'reference', ref_uid: 'ref-ent', ref_removed: false }];
  const fresh = { ...persons, id: 599 };
  const { ui, byTest } = await mount(t, { refs: FIVE, questions: [question(links)], archived: true,
    search: () => ({ items: [fresh], total: 1, limit: 50, offset: 0 }) });
  await ui.click('Find');
  assert.ok(byTest('evidence-result-599'), 'the search still runs when archived');
  await ui.flush();
  for (const id of ['button-attach-599', 'button-remove-ref-ref-ent', 'button-mark-ref-ref-ent', 'button-mark-open']) assert.equal(byTest(id), undefined, id);
  assert.ok(!ui.nodes().some((n) => n.tagName === 'BUTTON' && /Remove link/.test(txt(n))));
  assert.ok(byTest('link-open-evidence') && byTest('link-open-findings'));
});

test('marking a reference links it to the question at its version, and the tabs stay linked', async (t) => {
  const { ui, calls, byTest, submit } = await mount(t, { refs: FIVE });
  await act(async () => { ui.props(byTest('button-mark-ref-ref-tur')).onClick(); });
  const contra = ui.nodes().find((n) => n.tagName === 'INPUT' && ui.props(n)?.value === 'contradicts');
  await act(async () => { ui.props(contra).onChange(); });
  await submit('evidence-mark-sheet');
  assert.deepEqual(calls.addLink, [['proj-1', 'q-size', { target_kind: 'reference', ref_uid: 'ref-tur', direction: 'contradicts', note: null, version: 7 }]]);
  assert.equal(ui.props(byTest('link-open-evidence')).href, '/research/projects/proj-1/evidence');
  assert.equal(ui.props(byTest('link-open-findings')).href, '/research/projects/proj-1/findings');
});

test('an attached observation opens the inspector on its pinned id; a failed read is Unavailable, not a sheet of Not recorded', async (t) => {
  const { ui, calls, byTest } = await mount(t, { refs: FIVE, one: () => Promise.reject(Object.assign(new Error('Busy'), { status: 503 })) });
  await act(async () => { ui.props(byTest('button-inspect-ref-ref-tur')).onClick(); });
  await ui.flush();
  assert.deepEqual(calls.one, ['502']);
  const box = byTest('evidence-inspect-state');
  assert.ok(box);
  assert.match(txt(box), /Unavailable/);
  assert.doesNotMatch(txt(box), /Not recorded/);
});

test('a reply for an earlier scope is dropped: switching segment mid-search shows no stale row', async (t) => {
  const two = { ...data, segments: [data.segments[0], { uid: 'seg-fr', name: 'French practices', customer_countries: ['FR'], industry_codes: ['86.23'] }] };
  let release;
  const { ui, calls, byTest } = await mount(t, { data: two, search: () => new Promise((r) => { release = r; }) });
  await ui.click('Find');
  assert.equal(calls.list[0].geography, 'DE');
  await act(async () => { ui.props(byTest('select-evidence-segment')).onChange({ target: { value: 'seg-fr' } }); });
  await act(async () => { release({ items: [enterprises], total: 1, limit: 50, offset: 0 }); });
  await ui.flush();
  assert.equal(byTest('evidence-result-501'), undefined, 'the DE row never shows under FR');
  assert.equal(byTest('evidence-nothing-held'), undefined);
  assert.equal(ui.props(byTest('select-evidence-country')).value, 'FR');
});

test('a late wider read is dropped too, and a year change clears the shown results', async (t) => {
  let release;
  const { ui, byTest } = await mount(t, {
    search: (f) => (f.limit === 1 ? new Promise((r) => { release = r; }) : { items: [], total: 0, limit: 50, offset: 0 }),
  });
  await ui.fill('Period', '2024');
  await ui.click('Find');
  await ui.fill('Period', '2023');
  await act(async () => { release({ items: [], total: 5, limit: 1, offset: 0 }); });
  await ui.flush();
  assert.equal(byTest('evidence-nothing-held'), undefined, 'no sentence about 2024 under 2023');
});

test('an unreadable wider read is Unavailable with Retry, never a measured absence', async (t) => {
  const { ui, byTest } = await mount(t, {
    search: (f) => (f.limit === 1 ? { items: [] } : { items: [], total: 0, limit: 50, offset: 0 }),
  });
  await ui.click('Find');
  await ui.flush();
  assert.equal(byTest('evidence-nothing-held'), undefined);
  assert.doesNotMatch(ui.text(), /Missing: the geography/);
  assert.match(ui.text(), /Unavailable/);
  assert.match(ui.text(), /Retry/);
});

test('a reference that needs review says why in the Worker reasons, and Acknowledge needs a note', async (t) => {
  const flag = { ref_uid: 'ref-siz', kind: 'sizing_version', state: 'ok', reasons: ['newer_version', 'inputs_superseded'], pinned_version: '3', current_version: '4',
    superseded_inputs: [{ scenario: 'base', input_key: 'population', estimate_no: 1, used: true, observation_id: 501, newest_observation_id: 777, newest_period: '2024' }],
    questions: [], decisions: [], can_acknowledge: true, can_remove: true };
  const { ui, calls, byTest, submit } = await mount(t, { refs: FIVE, review: () => ({ recorded: true, references: [flag], findings_question_changed: [] }) });
  const box = byTest('evidence-review-ref-siz');
  assert.ok(box);
  assert.match(txt(box), /Needs review/);
  assert.match(txt(box), /A newer version exists: 4\. This study relies on 3\./);
  assert.match(txt(box), /Input population \(base, estimate 1, used\) cites observation 501; a newer one is held: 777, period 2024\./);
  assert.equal(byTest('evidence-review-ref-ent'), undefined, 'only what the Worker flags');
  await act(async () => { ui.props(byTest('button-acknowledge-ref-siz')).onClick(); });
  assert.equal(ui.props(byTest('button-acknowledge-save')).disabled, true, 'no note, no acknowledgement');
  await submit('evidence-acknowledge-sheet');
  assert.deepEqual(calls.acknowledge, []);
  await ui.fill('Your note', 'Version 4 keeps the same practice count.');
  await submit('evidence-acknowledge-sheet');
  assert.deepEqual(calls.acknowledge, [['proj-1', 'ref-siz', 'Version 4 keeps the same practice count.']]);
});

test('a reference the Worker will not let be acknowledged says why and offers no Acknowledge', async (t) => {
  const flag = { ref_uid: 'ref-siz', kind: 'sizing_version', state: 'ok', reasons: ['replaced'], pinned_version: '3', current_version: null,
    superseded_inputs: [], questions: [], decisions: [], can_acknowledge: false, can_remove: true };
  const { byTest } = await mount(t, { refs: FIVE, review: () => ({ recorded: true, references: [flag] }) });
  assert.match(txt(byTest('evidence-review-ref-siz')), /no current version is kept/);
  assert.equal(byTest('button-acknowledge-ref-siz'), undefined);
});

test('an archived project offers no Acknowledge', async (t) => {
  const flag = { ref_uid: 'ref-siz', kind: 'sizing_version', state: 'ok', reasons: ['newer_version'], pinned_version: '3', current_version: '4',
    superseded_inputs: [], questions: [], decisions: [], can_acknowledge: true, can_remove: true };
  const { byTest } = await mount(t, { refs: FIVE, archived: true, review: () => ({ recorded: true, references: [flag] }) });
  assert.ok(byTest('evidence-review-ref-siz'));
  assert.equal(byTest('button-acknowledge-ref-siz'), undefined);
});

test('a failed needs-review read is Unavailable, never no review needed', async (t) => {
  const { byTest } = await mount(t, { refs: FIVE, review: () => Promise.reject(Object.assign(new Error('Busy'), { status: 503 })) });
  assert.match(txt(byTest('evidence-attached')), /Unavailable/);
});
