/** D6708 (#6708, INC13–INC18): the founder's formation case, saved on the server, behind the launch flag. */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';

const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };

const { AnswerStep, ChoiceSheet, OptionsStep, PeopleStep, ReviewStep, SpecialistStep } = await import('../src/pages/incorporate/CaseSteps.jsx');
const model = await import('../src/pages/incorporate/caseFlowModel.js');
const flowApi = await import('../src/pages/incorporate/caseFlowApi.js');
const adapter = await import('../src/pages/incorporate/incorporateAdapter.js');
const { caseFlowOn } = await import('../src/pages/incorporate/IncorporateFlow.jsx');
const { DRAFT_KEY } = await import('../src/pages/incorporate/incorporateModel.js');

const render = (el) => renderToStaticMarkup(el);
const h = React.createElement;
const noop = () => {};

// Synthetic fixtures only: no real country fact, fee, partner or counsel text.
const prefill = {
  values: { project: { id: 41, name: 'Fixture project' }, company_name: 'Fixture project', operating_countries: [],
    founders: [{ user_id: 1, name: 'Founder A', residence_country: 'GB', nationality: null }, { user_id: 2, name: 'Founder B', residence_country: 'EE', nationality: null }] },
  provenance: { project: 'projects', 'founders.0.name': 'users.name', 'founders.0.residence_country': 'users.country', 'founders.1.residence_country': 'users.country' },
};
const answered = { lives_confirmed: true, runs: '1', runs_country: '', funding: 'investors', investor_request: 'no', investor_document: '', activity: 'none', exists: 'nothing' };
const option = { form_key: 'fx_ltd', label: 'Fixture form', scenario: 2, path: 'simple', structure_gate: 'not_required', reasons: ['Reason one from the rules'], what_would_change_it: ['A change from the rules'], requirements: [{ key: 'director_min', value: '1', status: 'recorded', source: { title: 'Fixture source', url: null }, checked_on: '2026-11-03' }], offer_mode: 'orderable', waiver_eligible: false };
const catalogueForm = (availability) => ({ key: 'fx_ltd', label: 'Fixture form', availability, jurisdiction: { country: 'GB' }, fees: [{ key: 'service_fee', label: 'Service fee', payee: 'axal', collected_by: 'axal', currency: 'usd', amount_cents: 12300, timing: 'at_order' }] });
const quote = {
  form_key: 'fx_ltd',
  lines: [
    { key: 'service_fee', label: 'Service fee', amount_cents: 12300, currency: 'usd', payee: 'axal', collected_by: 'axal', timing: 'at_order' },
    { key: 'partner:formation', label: 'Partner fee', amount_cents: 4500, currency: 'gbp', payee: 'partner', payee_name: 'Fixture partner', collected_by: 'partner', billed_by: 'Fixture partner', timing: 'at_filing' },
    { key: 'government', label: 'Government fee', amount_cents: null, currency: 'gbp', payee: 'government', collected_by: 'government', timing: 'at_filing' },
  ],
  totals: [{ currency: 'usd', amount_cents: 12300, complete: true }, { currency: 'gbp', amount_cents: 4500, complete: false }],
  charge: { currency: 'usd', amount_cents: 12300, lines: ['service_fee'] },
};
const met = { complete: true, ownership: '100%', ownershipComplete: true, needs: [] };

const typedFields = (html) => (html.match(/<input(?![^>]*type="(?:radio|checkbox|hidden)")[^>]*>|<textarea/g) || []).length;

test('at most five questions on one screen, each pre-filled value with its source', () => {
  assert.ok(model.QUESTIONS.length <= model.MAX_QUESTIONS_ON_SCREEN && model.MAX_QUESTIONS_ON_SCREEN === 5);
  const known = model.knownRows(prefill, { viewerId: 1 });
  const html = render(h(AnswerStep, { known, founders: model.answeredFounders(prefill), choices: model.emptyChoices(), setChoice: noop, editing: null, setEditing: noop, edits: {}, setEdit: noop, countries: ['GB', 'EE'], held: false }));
  assert.equal((html.match(/data-testid="case-question"/g) || []).length, 5);
  assert.match(html, /Fixture project<\/dd><dd[^>]*>from your project/);
  assert.match(html, /Where you live/);
  assert.match(html, /from Founder B’s profile/);
  assert.match(html, /To confirm · pre-filled from your profiles/);
  assert.match(html, /0 of 5 answered/);
  // A pre-filled answer counts only once confirmed.
  assert.equal(model.answeredCount({ ...answered, lives_confirmed: false }, model.answeredFounders(prefill)), 4);
  assert.equal(model.answeredCount(answered, model.answeredFounders(prefill)), 5);
});

test('the simple path with a pre-filled project asks for at most 12 typed fields', () => {
  const founders = model.answeredFounders(prefill);
  const steps = [
    render(h(AnswerStep, { known: model.knownRows(prefill), founders, choices: answered, setChoice: noop, editing: null, setEditing: noop, edits: {}, setEdit: noop, countries: [], held: false })),
    render(h(ChoiceSheet, { card: model.optionCard(option, catalogueForm('orderable')), notShown: false, record: [], reason: '', setReason: noop, onConfirm: noop, onBack: noop })),
    render(h(PeopleStep, { requirements: met, people: [], toAdd: founders, shares: {}, setShare: noop, onAddFounder: noop, onRemove: noop, details: {}, setDetail: noop })),
    render(h(ReviewStep, { recap: [], quote, read: 'ready', payable: true, payment: adapter.casePayment(), onPay: noop, onEdit: noop })),
  ];
  const counts = steps.map(typedFields);
  assert.deepEqual(counts, [0, 1, 4, 0]);
  assert.ok(counts.reduce((a, b) => a + b, 0) <= 12);
});

/** One mocked Worker holding cases by subject, shared by two "devices". */
function mockWorker() {
  const cases = new Map();
  const calls = [];
  const byUid = (uid) => [...cases.values()].find((c) => c.case.uid === uid);
  const cases_ = {
    create: async (subject) => {
      calls.push(['create', subject]);
      const key = JSON.stringify(subject);
      if (!cases.has(key)) cases.set(key, { case: { uid: `fc_${cases.size + 1}`, stage: 'draft', revision: 0, held: false }, answers: null, prefill });
      return structuredClone(cases.get(key));
    },
    get: async (uid) => structuredClone(byUid(uid)),
    saveAnswers: async (uid, answers, revision) => {
      calls.push(['answers', uid]);
      const c = byUid(uid);
      if (revision !== c.case.revision) throw Object.assign(new Error('moved'), { status: 409, code: 'formation_case_moved' });
      c.case.revision += 1;
      c.answers = { uid: `fa_${c.case.revision}`, values: structuredClone(answers) };
      return structuredClone(c);
    },
    options: async (uid) => { calls.push(['options', uid]); return { suggestion_uid: 'fs_1', notice_hash: 'a'.repeat(64), notice: { key: 'k', version: 'D4421', text: 'Notice from the read' }, options: [option], not_shown: [] }; },
    choose: async (uid, body) => { calls.push(['choice', uid, body]); return { choice_uid: 'fc_choice_1', stage: 'chosen' }; },
  };
  return { client: { cases: cases_ }, calls, cases };
}

test('starting on one device and opening on another resumes the same case', async () => {
  const worker = mockWorker();
  const a = await flowApi.openCase(worker.client, flowApi.caseSubject({ projectId: 41 }));
  assert.equal(a.step, 0);
  const saved = await flowApi.saveAnswers(worker.client, a, answered, {});
  assert.equal(saved.revision, 1);
  assert.equal(saved.view.answers.values.management_country, 'GB');
  assert.equal(saved.view.answers.values.written_us_investor_requirement, false);
  const b = await flowApi.openCase(worker.client, flowApi.caseSubject({ projectId: 41 }));
  assert.equal(b.uid, a.uid);
  assert.deepEqual(b.choices, answered);
  assert.equal(b.step, 1);
  assert.equal(worker.cases.size, 1);
  // A stale device never overwrites: it is reloaded and told.
  await assert.rejects(flowApi.saveAnswers(worker.client, a, { ...answered, exists: 'spinout' }, {}), (e) => e.code === 'formation_case_moved' && e.state.revision === 1);
  assert.equal(worker.cases.values().next().value.answers.values.questions.exists, 'nothing');
});

test('the device draft moves into the case once, then is cleared; a failed save keeps it', async () => {
  const worker = mockWorker();
  store.set(DRAFT_KEY, JSON.stringify({ step: 2, answers: { raisingVc: 'yes_us' }, selectedId: 'fx_ltd', form: { company_name: 'Fixture Co', registered_agent_address: '1 Fixture Street' } }));
  const opened = await flowApi.openCase(worker.client, { project_id: 41 });
  const moved = await flowApi.migrateDraft(worker.client, opened, globalThis.localStorage);
  assert.deepEqual(moved.details, { company_name: 'Fixture Co', registered_office: '1 Fixture Street' });
  assert.equal(moved.view.answers.values.migrated_from_device, true);
  assert.equal(moved.view.answers.values.raisingVc, undefined, 'no recommendation is carried');
  assert.equal(store.has(DRAFT_KEY), false);
  assert.equal(await flowApi.migrateDraft(worker.client, moved, globalThis.localStorage), moved);
  // A case that already has its details keeps them; a draft found later is cleared, not saved over them.
  store.set(DRAFT_KEY, JSON.stringify({ step: 1, form: { company_name: 'Older device' } }));
  assert.equal(await flowApi.migrateDraft(worker.client, moved, globalThis.localStorage), moved);
  assert.equal(store.has(DRAFT_KEY), false);
  assert.equal(worker.cases.values().next().value.answers.values.details.company_name, 'Fixture Co');
  store.set(DRAFT_KEY, JSON.stringify({ step: 1, form: { company_name: 'Kept' } }));
  const broken = { cases: { saveAnswers: async () => { throw new Error('offline'); } } };
  assert.equal(await flowApi.migrateDraft(broken, opened, globalThis.localStorage), opened);
  assert.equal(store.has(DRAFT_KEY), true);
  store.delete(DRAFT_KEY);
});

// The code, not its comments: the header comments name the rules they keep.
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const NEW_FILES = ['CaseFlow.jsx', 'CaseSteps.jsx', 'caseFlowModel.js', 'caseFlowApi.js'].map((f) => [f, code(readFileSync(new URL(`../src/pages/incorporate/${f}`, import.meta.url), 'utf8'))]);

test('no option, fact, fee or country is defined in the case flow (lint for country names and currency amounts)', () => {
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  const countries = [];
  for (let i = 65; i <= 90; i++) for (let j = 65; j <= 90; j++) {
    const code = String.fromCharCode(i, j);
    let name; try { name = names.of(code); } catch { continue; }
    if (name && name !== code && !/Unknown/.test(name)) countries.push(name);
  }
  assert.ok(countries.length > 200);
  const money = /[$£€¥]\s?\d|\b\d[\d,.]*\s?(?:USD|GBP|EUR|SGD)\b/;
  for (const [file, src] of NEW_FILES) {
    for (const name of countries) assert.ok(!new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(src), `${file} names ${name}`);
    assert.doesNotMatch(src, money, `${file} types an amount`);
  }
});

test('a form that is not orderable has no pay action; nothing pays while a seam is unavailable', () => {
  const card = (a) => model.optionCard(option, catalogueForm(a));
  const payable = (availability, payment) => model.canPay({ payment, orderable: card(availability).orderable, requirements: met, quote, held: false });
  const open = { available: true, value: { pay: noop } };
  for (const a of ['information_only', 'guided']) {
    assert.equal(payable(a, open), false);
    assert.doesNotMatch(render(h(ReviewStep, { recap: [], quote, read: 'ready', payable: payable(a, open), payment: open, onPay: noop, onEdit: noop })), /data-testid="case-pay"/);
  }
  assert.equal(payable('orderable', open), true);
  assert.match(render(h(ReviewStep, { recap: [], quote, read: 'ready', payable: true, payment: open, onPay: noop, onEdit: noop })), /data-testid="case-pay"[^>]*>Pay \$123 USD/);
  // Blocking requirements, an unknown charge or a held case close payment before it.
  assert.equal(model.canPay({ payment: open, orderable: true, requirements: { ...met, complete: false }, quote, held: false }), false);
  assert.equal(model.canPay({ payment: open, orderable: true, requirements: met, quote: { ...quote, charge: { currency: 'usd', amount_cents: null } }, held: false }), false);
  assert.equal(model.canPay({ payment: open, orderable: true, requirements: met, quote, held: true }), false);
  // Part 2: the seam is answered by #9663's order route, and an unavailable seam still pays nothing.
  assert.equal(adapter.casePayment().available, true);
  assert.equal(payable('orderable', adapter.unavailable('off', 'x')), false);
  for (const a of ['information_only', 'guided']) assert.equal(payable(a, adapter.casePayment()), false);
});

test('no model is called on the options or choice steps', async () => {
  for (const [file, src] of NEW_FILES) {
    assert.doesNotMatch(src, /AskButton|askPanel|\/ai\/|lib\/api\/agents|eadwyn/i, `${file} reaches a model`);
  }
  const original = globalThis.fetch;
  const paths = [];
  globalThis.fetch = async (url, init) => { paths.push(`${init?.method || 'GET'} ${new URL(url, 'https://example.test').pathname}`); return Response.json({ suggestion_uid: 'fs', notice_hash: 'a'.repeat(64), options: [], not_shown: [] }); };
  try {
    const client = flowApi.defaultClient();
    await flowApi.readOptions(client, 'fc_1');
    await flowApi.readOptions(client, 'fc_1', 'fx_ltd');
    await flowApi.choose(client, 'fc_1', { suggestion_uid: 'fs' });
  } finally { globalThis.fetch = original; }
  assert.deepEqual(paths, ['GET /api/formation/cases/fc_1/options', 'GET /api/formation/cases/fc_1/options', 'POST /api/formation/cases/fc_1/choice']);
});

test('with the flag off, unknown, embedded or on a branch, the case flow and its rule output are not shown', () => {
  assert.equal(adapter.SWITCH_NOT_READ.available, false);
  assert.equal(caseFlowOn({ hostname: 'app.axal.vc' }), false, 'a switch not read is off');
  assert.equal(caseFlowOn({ hostname: 'app.axal.vc', flag: adapter.SWITCH_NOT_READ }), false);
  assert.equal(caseFlowOn({ hostname: 'app.axal.vc', flag: { available: true, value: false } }), false);
  assert.equal(caseFlowOn({ hostname: 'app.axal.vc', flag: { available: true, value: true } }), true);
  assert.equal(caseFlowOn({ hostname: 'london.axal.vc', flag: { available: true, value: true } }), false, 'hidden on a branch studio');
  assert.equal(caseFlowOn({ embedded: true, hostname: 'app.axal.vc', flag: { available: true, value: true } }), false, '/spinout-lab/incorporate is unchanged');
  assert.equal(model.optionsRefusal({ code: 'options_off' }).kind, 'off');
  const off = render(h(OptionsStep, { read: 'empty', cards: [], notShown: [], notice: null, onChoose: noop, onChangeAnswers: noop, showAll: false, setShowAll: noop, catalogueRows: [], onOpen: noop, onRetry: noop }));
  assert.doesNotMatch(off, /Why this is here|What would change it|case-option-/);
  // The legacy compare step shows the Worker's jurisdictions, never the case's rule output.
  const legacy = readFileSync(new URL('../src/pages/incorporate/IncorporateFlow.jsx', import.meta.url), 'utf8');
  assert.match(legacy, /caseFlowOn\(\{ embedded, flag \}\)/);
  assert.doesNotMatch(legacy, /caseFlowOn\(\{ embedded \}\)/, 'every gate reads the switch');
});

test('legal lines come from the notice read; none is typed in the case flow', () => {
  const props = { read: 'ready', cards: [model.optionCard(option, catalogueForm('orderable'))], notShown: [], onChoose: noop, onChangeAnswers: noop, showAll: false, setShowAll: noop, catalogueRows: [], onOpen: noop, onRetry: noop };
  assert.match(render(h(OptionsStep, { ...props, notice: { text: 'Notice from the read' } })), /data-testid="case-notice">Notice from the read</);
  assert.doesNotMatch(render(h(OptionsStep, { ...props, notice: null })), /case-notice/);
  for (const [file, src] of NEW_FILES) assert.doesNotMatch(src, /not legal advice|legal advice|we recommend|best for you|tax rate|saving/i, `${file} types a legal or advisory line`);
  const waiver = { text: 'Waiver text from the read', sha256: 'b'.repeat(64) };
  const spec = model.optionCard({ ...option, path: 'specialist' }, catalogueForm('orderable'));
  assert.match(render(h(SpecialistStep, { card: spec, waiver, onBack: noop, onWaiver: noop })), /Waiver text from the read/);
  assert.doesNotMatch(render(h(SpecialistStep, { card: spec, waiver: null, onBack: noop, onWaiver: noop })), /case-waiver|Pay|\$/);
  // The consent and notice wording waits on counsel: no consent checkbox is drawn.
  const people = render(h(PeopleStep, { requirements: met, people: [{ id: 1, name: 'Founder A', roles: ['director'], residence_country: 'GB', ownership_bps: 6000 }, { id: 2, name: 'Founder B', roles: ['director'], residence_country: 'EE', ownership_bps: 4000 }], toAdd: [], shares: {}, setShare: noop, onAddFounder: noop, onRemove: noop, details: {}, setDetail: noop }));
  assert.match(people, /Wording pending counsel/);
  assert.doesNotMatch(people, /type="checkbox"/);
  assert.match(people, /case-cofounder-notice/);
});

test('options: the rule output, the catalogue availability and who files; a specialist option has no self choice', () => {
  const legacy = model.optionCard(option, catalogueForm('orderable'), ['fx_ltd']);
  assert.equal(legacy.files, model.LEGACY_DESK);
  assert.equal(model.optionCard(option, catalogueForm('information_only')).availability.label, 'Not available to order yet');
  assert.equal(legacy.requirements[0].source, 'Fixture source · checked 3 Nov 2026');
  const html = render(h(OptionsStep, { read: 'ready', cards: [legacy], notShown: [{ form_key: 'fx_other', label: 'Other form', reason: 'Not selected by the recorded circumstances; open the form to compare it' }], notice: null, onChoose: noop, onChangeAnswers: noop, showAll: true, setShowAll: noop, catalogueRows: model.allCountries({ forms: [catalogueForm('orderable'), { ...catalogueForm('guided'), key: 'fx_b', label: 'B form', jurisdiction: { country: 'EE' } }] }), onOpen: noop, onRetry: noop }));
  assert.match(html, /Reason one from the rules/);
  assert.match(html, /A change from the rules/);
  assert.match(html, /Not shown, and why/);
  assert.ok(html.indexOf('case-all-fx_b') < html.indexOf('case-all-fx_ltd'), 'alphabetical by country, not ranked');
  const suggestion = { suggestion_uid: 'fs_1', notice_hash: 'a'.repeat(64) };
  assert.deepEqual(model.choiceBody({ suggestion, card: legacy, reason: ' mine ', revision: 3 }), { suggestion_uid: 'fs_1', form_key: 'fx_ltd', notice_hash: 'a'.repeat(64), own_reason: 'mine', revision: 3, confirmation: 'self' });
  const spec = model.optionCard({ ...option, path: 'specialist' }, catalogueForm('orderable'));
  assert.equal(model.choiceBody({ suggestion, card: spec, reason: 'x', revision: 3 }), null);
  assert.equal(model.choiceBody({ suggestion, card: spec, reason: 'x', revision: 3, waiver: { sha256: 'b'.repeat(64) } }).confirmation, 'waiver');
});

test('review: fee lines by who collects, one total per currency, the charge equals the Axal lines', () => {
  const groups = model.feeGroups(quote);
  assert.deepEqual(groups.map((g) => g.key), ['axal', 'partner', 'filing']);
  assert.equal(groups[1].title, 'Billed to you by Fixture partner');
  assert.equal(groups[2].lines[0].amount, 'Not recorded');
  const c = model.chargeLine(quote);
  assert.equal(c.many, true);
  assert.equal(c.charge, '$123 USD');
  const html = render(h(ReviewStep, { recap: [['Choice', 'Fixture form', 1]], quote, read: 'ready', payable: false, payment: adapter.casePayment(), onPay: noop, onEdit: noop }));
  assert.match(html, /Lines in different currencies are never added together/);
  assert.match(html, /Total in GBP · known lines only/);
  assert.match(html, /case-no-pay/);
  assert.equal(model.chargeLine({ ...quote, charge: null }).charge, null);
});

test('people: blocking requirements close payment, shares are never invented', () => {
  const r = model.requirementState({ requirements: { ownership_bps: 6000, ownership_complete: false, needs: [{ requirement: 'resident_director', partner_covers: true }] } });
  assert.equal(r.complete, false);
  assert.equal(r.ownership, '60%');
  const html = render(h(PeopleStep, { requirements: r, people: [], toAdd: [], shares: {}, setShare: noop, onAddFounder: noop, onRemove: noop, details: {}, setDetail: noop }));
  assert.match(html, /Resident director/);
  assert.match(html, /Payment stays closed until these are met/);
  assert.equal(model.bpsOf('60'), 6000);
  assert.equal(model.bpsOf('33.33'), 3333);
  for (const bad of ['', 'abc', '101', '-1', '1.234']) assert.equal(model.bpsOf(bad), null);
  assert.deepEqual(model.foundersToAdd(prefill, [{ user_id: 1 }]).map((f) => f.user_id), [2]);
});
