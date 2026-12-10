/** D6708 part 2 (#6708): the launch switch and paying a case through INC3, over #9663's routes (D9663). */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';

const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };

const { AnswerStep, ChoiceSheet, PeopleStep, ReviewStep, TAP } = await import('../src/pages/incorporate/CaseSteps.jsx');
const model = await import('../src/pages/incorporate/caseFlowModel.js');
const flowApi = await import('../src/pages/incorporate/caseFlowApi.js');
const adapter = await import('../src/pages/incorporate/incorporateAdapter.js');
const { caseTitle, payText } = await import('../src/pages/incorporate/CaseFlow.jsx');
const { useFormationOptionsSwitch } = await import('../src/pages/incorporate/IncorporateFlow.jsx');
const { default: PaymentCard, BEFORE_ORDER } = await import('../src/pages/incorporate/IncorporatePayment.jsx');
const { DECLINED } = await import('../src/pages/incorporate/incorporateModel.js');
const { formationCasesApi } = await import('../src/lib/api/formationCases.js');

const h = React.createElement;
const render = (el) => renderToStaticMarkup(el);
const noop = () => {};

// Synthetic fixtures only.
const quote = {
  quote_uid: 'fq_fixture-1', form_key: 'fx_ltd',
  lines: [{ key: 'service_fee', label: 'Service fee', amount_cents: 12300, currency: 'usd', payee: 'axal', collected_by: 'axal', timing: 'at_order' }],
  totals: [{ currency: 'usd', amount_cents: 12300, complete: true }],
  charge: { currency: 'usd', amount_cents: 12300, lines: ['service_fee'] },
};
const met = { complete: true, ownership: '100%', ownershipComplete: true, needs: [] };

/** A mocked Worker: one case, its founder steps (D9663 §2) and the order route (§3). */
function worker(stage = 'chosen', { refuse = null } = {}) {
  const c = { uid: 'fc_fixture', stage, revision: 4 };
  const calls = [];
  const client = {
    cases: {
      get: async (uid) => { calls.push(['get', uid]); return { case: { ...c } }; },
      advance: async (uid, to, body) => {
        calls.push([to, uid, body]);
        if (refuse === to) throw Object.assign(new Error('moved'), { status: 409, code: 'formation_case_moved' });
        if (body.revision !== c.revision) throw Object.assign(new Error('moved'), { status: 409, code: 'formation_case_moved' });
        c.stage = to; c.revision += 1;
        return { stage: to, revision: c.revision, moved: true };
      },
    },
    order: async (body) => { calls.push(['order', body]); return { incorporation_id: 77, client_secret: 'pi_fixture_secret', amount_cents: 12300, currency: 'usd' }; },
  };
  return { client, calls, c };
}

test('the launch switch reads GET /api/formation/options-switch; a failed read is off', async () => {
  assert.deepEqual(await adapter.formationOptionsSwitch(async () => ({ on: true })), { available: true, value: true });
  assert.deepEqual(await adapter.formationOptionsSwitch(async () => ({ on: false })), { available: true, value: false });
  assert.deepEqual(await adapter.formationOptionsSwitch(async () => ({ on: 'yes' })), { available: true, value: false }, 'only a true `on` is on');
  const failed = await adapter.formationOptionsSwitch(async () => { throw new Error('offline'); });
  assert.equal(failed.available, false);
  const original = globalThis.fetch;
  const paths = [];
  globalThis.fetch = async (url, init) => { paths.push(`${init?.method || 'GET'} ${new URL(url, 'https://example.test').pathname}`); return Response.json({ on: true }); };
  try { assert.deepEqual(await adapter.formationOptionsSwitch(), { available: true, value: true }); } finally { globalThis.fetch = original; }
  assert.deepEqual(paths, ['GET /api/formation/options-switch']);
});

test('the switch is not read embedded (/spinout-lab and the Legal Engine), on a branch studio or with no subject', () => {
  const seen = [];
  function Probe(props) { seen.push(useFormationOptionsSwitch(props)); return null; }
  const read = async () => { throw new Error('must not be read'); };
  render(h(Probe, { needed: true, embedded: true, hostname: 'app.axal.vc', read }));
  render(h(Probe, { needed: true, hostname: 'london.axal.vc', read }));
  render(h(Probe, { needed: false, hostname: 'app.axal.vc', read }));
  render(h(Probe, { needed: true, hostname: 'app.axal.vc', read }));
  assert.deepEqual(seen.slice(0, 3), [adapter.SWITCH_NOT_READ, adapter.SWITCH_NOT_READ, adapter.SWITCH_NOT_READ]);
  assert.equal(seen[3], null, 'on HQ with a subject the page waits for the read');
  const flow = readFileSync(new URL('../src/pages/incorporate/IncorporateFlow.jsx', import.meta.url), 'utf8');
  assert.match(flow, /needed: !hqRead && \(!!companyUid \|\| params\.has\('project'\)\), embedded/);
  // `/spinout-lab/incorporate` is its own page and never renders this flow.
  assert.doesNotMatch(readFileSync(new URL('../src/pages/SpinoutLabIncorporatePage.jsx', import.meta.url), 'utf8'), /IncorporateFlow|CaseFlow|incorporate\/IncorporatePage/);
});

test('pay: chosen → details → quoted at the revision read, then the order with case_uid only', async () => {
  const w = worker('chosen');
  const res = await flowApi.payCase(w.client, { uid: 'fc_fixture' }, { quoteUid: 'fq_fixture-1', details: { company_name: ' Fixture Co ', registered_office: '1 Fixture Street' } });
  assert.equal(res.client_secret, 'pi_fixture_secret');
  assert.deepEqual(w.calls, [
    ['get', 'fc_fixture'],
    ['details', 'fc_fixture', { revision: 4 }],
    ['quoted', 'fc_fixture', { revision: 5, quote_uid: 'fq_fixture-1' }],
    ['order', { case_uid: 'fc_fixture', company_name: 'Fixture Co', registered_agent_address: '1 Fixture Street' }],
  ]);
  const order = w.calls.at(-1)[1];
  for (const k of ['jurisdiction_id', 'project_id', 'company_uid', 'amount_cents']) assert.equal(k in order, false, `the order never sends ${k}`);
  // A case already quoted (a retry, another device) is not moved again.
  const q = worker('quoted');
  await flowApi.payCase(q.client, { uid: 'fc_fixture' }, { quoteUid: 'fq_fixture-1', details: { company_name: 'Fixture Co' } });
  assert.deepEqual(q.calls.map((c) => c[0]), ['get', 'order']);
  assert.equal(q.calls[1][1].registered_agent_address, null);
});

test('pay: a refused step orders nothing', async () => {
  const moved = worker('details', { refuse: 'quoted' });
  await assert.rejects(flowApi.payCase(moved.client, { uid: 'fc_fixture' }, { quoteUid: 'fq_fixture-1', details: { company_name: 'Fixture Co' } }), (e) => e.code === 'formation_case_moved');
  assert.equal(moved.calls.some((c) => c[0] === 'order'), false);
  const early = worker('options_shown');
  await assert.rejects(flowApi.payCase(early.client, { uid: 'fc_fixture' }, { quoteUid: 'fq_fixture-1', details: { company_name: 'Fixture Co' } }), (e) => e.code === 'formation_case_stage');
  assert.deepEqual(early.calls.map((c) => c[0]), ['get']);
  for (const [opts, code] of [[{ details: { company_name: 'Fixture Co' } }, 'formation_quote_required'], [{ quoteUid: 'fq_fixture-1', details: { company_name: '  ' } }, 'company_name_required']]) {
    const w = worker('chosen');
    await assert.rejects(flowApi.payCase(w.client, { uid: 'fc_fixture' }, opts), (e) => e.code === code);
    assert.equal(w.calls.length, 0);
  }
  assert.match(payText({ code: 'formation_case_moved' }), /Nothing was charged/);
  assert.match(payText({ code: 'formation_form_not_orderable' }), /cannot be ordered right now/);
  assert.equal(payText(new Error('TypeError: x is undefined')), 'The payment could not be started. Try again in a moment.', 'no raw error is shown');
});

test('after the choice the case moves to details once; the routes are #9663 mounts', async () => {
  const w = worker('chosen');
  assert.deepEqual(await flowApi.toDetails(w.client, 'fc_fixture'), { stage: 'details', revision: 5 });
  assert.deepEqual(await flowApi.toDetails(w.client, 'fc_fixture'), { stage: 'details', revision: 5 });
  assert.equal(w.calls.filter((c) => c[0] === 'details').length, 1);
  assert.throws(() => formationCasesApi.advance('fc_1', 'paid', { revision: 1 }), /details or quoted/);
  const original = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => { seen.push([`${init?.method || 'GET'} ${new URL(url, 'https://example.test').pathname}`, init?.body ? JSON.parse(init.body) : null]); return Response.json({ stage: 'details', revision: 2, moved: true, client_secret: 'pi_fixture_secret' }); };
  try {
    const client = flowApi.defaultClient();
    await client.cases.advance('fc_1', 'details', { revision: 1 });
    await client.cases.advance('fc_1', 'quoted', { revision: 2, quote_uid: 'fq_1' });
    await client.order({ case_uid: 'fc_1', company_name: 'Fixture Co', registered_agent_address: null });
  } finally { globalThis.fetch = original; }
  assert.deepEqual(seen.map((s) => s[0]), ['POST /api/formation/cases/fc_1/details', 'POST /api/formation/cases/fc_1/quoted', 'POST /api/legal/incorporation/order']);
  assert.deepEqual(seen[2][1], { case_uid: 'fc_1', company_name: 'Fixture Co', registered_agent_address: null });
});

test('a quoted case resumes on Review and pay; details on People', () => {
  assert.equal(model.resumeStep({ case: { stage: 'quoted' } }), 3);
  assert.equal(model.resumeStep({ case: { stage: 'details' } }), 2);
  assert.equal(model.resumeStep({ case: { stage: 'chosen' } }), 2);
});

test('owner A (#6708): only a case whose saved answers answer all five reopens on the options; one with a question skipped reopens on step 1', () => {
  const prefill = { values: { founders: [{ user_id: 11, name: 'Odalys Brennick', residence_country: 'PT' }] } };
  const all = { lives_confirmed: true, runs: '11', runs_country: '', funding: 'own', investor_request: 'no', investor_document: '', activity: 'none', exists: 'nothing' };
  const at = (questions) => model.resumeStep({ case: { stage: null }, prefill, answers: { values: { questions } } });
  assert.equal(at(all), 1);
  for (const k of ['lives_confirmed', 'funding', 'activity', 'exists']) assert.equal(at({ ...all, [k]: k === 'lives_confirmed' ? false : '' }), 0, `${k} skipped`);
  assert.equal(at({ ...all, runs: '' }), 0, 'who runs it skipped');
  assert.equal(at({}), 0);
});

test('review: a form that is not orderable has no pay action; once ordered, INC3 takes over', () => {
  const payment = adapter.casePayment();
  const props = { recap: [], quote, read: 'ready', payment, onPay: noop, onEdit: noop };
  const notOrderable = model.canPay({ payment, orderable: model.optionCard({ form_key: 'fx_ltd', reasons: [], what_would_change_it: [], requirements: [] }, { key: 'fx_ltd', availability: 'information_only' }).orderable, requirements: met, quote, held: false });
  assert.equal(notOrderable, false);
  const none = render(h(ReviewStep, { ...props, payable: notOrderable }));
  assert.doesNotMatch(none, /case-pay"|case-pay-next/);
  assert.match(none, /case-no-pay/);
  const open = render(h(ReviewStep, { ...props, payable: true }));
  assert.match(open, /data-testid="case-pay"[^>]*>Pay \$123 USD/);
  assert.match(open, /case-pay-next/);
  // On a phone the pay action is pinned at the bottom (INC24), not repeated in the body.
  const pinned = render(h(ReviewStep, { ...props, payable: true, pinned: true }));
  assert.doesNotMatch(pinned, /data-testid="case-pay"/);
  assert.match(pinned, /case-pay-next/);
  const ordered = render(h(ReviewStep, { ...props, payable: false, ordered: true }));
  assert.doesNotMatch(ordered, /case-pay|case-no-pay/);
  // INC3: the same payment card as the legacy flow.
  assert.match(render(h(PaymentCard, { order: null })), new RegExp(BEFORE_ORDER.slice(0, 30)));
  assert.match(render(h(PaymentCard, { order: { client_secret: 'pi_fixture_secret' }, declined: true, onRetry: noop })), new RegExp(DECLINED));
  const legacy = readFileSync(new URL('../src/pages/incorporate/IncorporateFlow.jsx', import.meta.url), 'utf8');
  const flow = readFileSync(new URL('../src/pages/incorporate/CaseFlow.jsx', import.meta.url), 'utf8');
  for (const src of [legacy, flow]) assert.match(src, /<PaymentCard order=\{order\}/);
  assert.doesNotMatch(legacy, /<AxalCheckout clientSecret=/, 'the order payment lives in IncorporatePayment.jsx only');
});

test('phone 390: subject first, 44px targets, the people table as cards', () => {
  assert.equal(caseTitle({ values: { project: { name: 'Fixture project' } } }, 'project'), 'Convert Fixture project into a company');
  assert.equal(caseTitle({ values: { company_name: 'Fixture Co' } }, 'company'), 'Incorporate Fixture Co');
  assert.equal(caseTitle({ values: { project: { name: 'Fixture project' }, company_name: 'Fixture Co' } }, 'project'), 'Convert Fixture project into a company', 'a project subject is named by its project');
  assert.equal(caseTitle({ values: {} }, 'company'), 'Incorporate your company');
  assert.equal(TAP, 'min-h-[44px] sm:min-h-0');
  const founders = [{ user_id: 1, name: 'Founder A', residence_country: 'GB' }];
  const answer = render(h(AnswerStep, { known: [], founders, choices: model.emptyChoices(), setChoice: noop, editing: null, setEditing: noop, edits: {}, setEdit: noop, countries: [], held: false }));
  for (const b of answer.match(/<button[^>]*>/g)) assert.match(b, /min-h-\[44px\]/, b);
  for (const l of answer.match(/<label[^>]*>/g)) assert.match(l, /min-h-\[44px\]/, l);
  const people = render(h(PeopleStep, { requirements: met, people: [{ id: 1, name: 'Founder A', roles: ['director'], residence_country: 'GB', ownership_bps: 10000 }], toAdd: [], shares: {}, setShare: noop, onAddFounder: noop, onRemove: noop, details: {}, setDetail: noop }));
  assert.match(people, /data-testid="case-person-1"/);
  assert.match(people.match(/<li[^>]*case-person-1[^>]*>/)[0], /rounded-axal-md border[^"]*sm:border-0/);
  // The choice sheet is a bottom sheet on a phone, titled for its dialog.
  const sheet = render(h(ChoiceSheet, { card: model.optionCard({ form_key: 'fx_ltd', reasons: [], what_would_change_it: [], requirements: [] }, { key: 'fx_ltd', label: 'Fixture form', availability: 'orderable' }), notShown: false, record: [], reason: '', setReason: noop, onConfirm: noop, onBack: noop }));
  assert.match(sheet, /aria-labelledby="case-choice-title"/);
  assert.match(sheet, /items-end[^"]*sm:items-center/);
});

test('dark: every surface the case flow draws carries its dark token', () => {
  for (const f of ['CaseFlow.jsx', 'CaseSteps.jsx', 'IncorporatePayment.jsx']) {
    const src = readFileSync(new URL(`../src/pages/incorporate/${f}`, import.meta.url), 'utf8');
    for (const m of src.matchAll(/\b(bg-white|bg-axal-ground|bg-axal-lavender|border-axal-hairline|text-axal-ink|text-axal-muted)\b/g)) {
      const line = src.slice(src.lastIndexOf('\n', m.index) + 1, src.indexOf('\n', m.index));
      assert.match(line, /dark:/, `${f}: ${m[1]} without a dark token`);
    }
  }
});
