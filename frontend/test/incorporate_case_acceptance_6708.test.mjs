/**
 * #6708 acceptance (D6708, -p2, -p3, -p4): the founder's formation case at
 * `/incorporate`, mounted and walked like a founder would, over a mocked
 * Worker. Each test guards something the acceptance review found drawn in the
 * code but asserted nowhere:
 *
 *   1. the acting party line on each of the four steps;
 *   2. the legacy flow keeps no `incorporate:draft` while the case flow is on;
 *   3. the failure states say so in words, with Try again, never a zero, and
 *      draw no pay action while the fee lines are unread;
 *   4. a pre-filled residence stays editable and the edit is what is saved;
 *   5. no promised duration and no tax figure on any step;
 *   6. the choice sheet closes on Escape.
 *   7. a case saved with skipped questions reopens on step 1 (owner A); a failed
 *      save says so, keeps every answer and stays on step 1;
 *   8. a choice refused because the answers changed asks to compare again;
 *   9. a payment that cannot start says so, holds no order, and Pay stays.
 *
 * Every company, person, case and email here is invented.
 *
 * Run with:  node --import ./frontend/test/_deck-loader.mjs --test frontend/test/incorporate_case_acceptance_6708.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { readCounter, waitForAct } from './_waitUntil.mjs';

const restoreImports = installDocument();
const { default: CaseFlow } = await import('../src/pages/incorporate/CaseFlow.jsx');
const { default: IncorporateFlow } = await import('../src/pages/incorporate/IncorporateFlow.jsx');
const { DRAFT_KEY } = await import('../src/pages/incorporate/incorporateModel.js');
const { CASE_STEPS, PARTNER_FILES } = await import('../src/pages/incorporate/caseFlowModel.js');
restoreImports();

const h = React.createElement;

// ---------------------------------------------------------------- synthetic fixtures

const FOUNDERS = [
  { user_id: 11, name: 'Odalys Brennick', email: 'odalys@quillfern.invalid', residence_country: 'PT', nationality: 'PT' },
  { user_id: 12, name: 'Teodor Vashti', email: 'teodor@quillfern.invalid', residence_country: 'NZ', nationality: 'NZ' },
];
const PREFILL = { values: { project: { name: 'Quillfern Labs' }, founders: FOUNDERS }, provenance: {} };
const ANSWERED = { lives_confirmed: true, runs: '11', runs_country: '', funding: 'own', investor_request: 'no', investor_document: '', activity: 'none', exists: 'nothing' };
const CATALOGUE = {
  forms: [{
    key: 'zz_private', label: 'Quillfern private company', availability: 'orderable', jurisdiction: { country: 'PT' },
    fees: [{ key: 'service_fee', label: 'Service fee', amount_cents: 12300, currency: 'usd', collected_by: 'axal', timing: 'at_order' }],
  }],
};
const OPTIONS = {
  suggestion_uid: 'fs_fixture', notice_hash: 'nh_fixture', notice: { text: 'Information from the playbook, not advice.', version: 'v-fixture' },
  options: [{ form_key: 'zz_private', label: 'Quillfern private company', path: 'self', reasons: ['A founder lives where this form is filed'], what_would_change_it: ['An investor asking for another form'], requirements: [] }],
  not_shown: [],
};
const PEOPLE = {
  revision: 9,
  people: [
    { id: 1, user_id: 11, name: 'Odalys Brennick', roles: ['director', 'shareholder'], residence_country: 'PT', ownership_bps: 6000 },
    { id: 2, user_id: 12, name: 'Teodor Vashti', roles: ['shareholder'], residence_country: 'NZ', ownership_bps: 4000 },
  ],
  requirements: { ownership_bps: 10000, ownership_complete: true, needs: [] },
};
const QUOTE = {
  quote_uid: 'fq_fixture', form_key: 'zz_private',
  lines: [{ key: 'service_fee', label: 'Service fee', amount_cents: 12300, currency: 'usd', payee: 'axal', collected_by: 'axal', timing: 'at_order' }],
  totals: [{ currency: 'usd', amount_cents: 12300, complete: true }],
  charge: { currency: 'usd', amount_cents: 12300, lines: ['service_fee'] },
};

const refusal = (code, message = 'refused') => Object.assign(new Error(message), { status: 503, code });

/**
 * A mocked Worker for the case flow's injected client: one case, saved on the
 * "server". `fail` names reads that refuse (`open` once, `options`, `people`, `quote`).
 */
function caseWorker({ stage = null, answers = {}, fail = {} } = {}) {
  const c = { uid: 'fc_quillfern', stage, revision: 3 };
  let values = { ...answers };
  const calls = [];
  const view = () => ({ case: { ...c }, prefill: PREFILL, answers: { values: { ...values } } });
  const failing = { ...fail };
  const client = {
    cases: {
      create: async (subject) => { calls.push(['create', subject]); if (failing.open) { failing.open -= 1; throw refusal('formation_case_unread', 'Your formation case could not be opened.'); } return view(); },
      get: async (uid) => { calls.push(['get', uid]); return view(); },
      saveAnswers: async (uid, a, revision) => { calls.push(['saveAnswers', uid, a, revision]); values = { ...a }; c.revision += 1; return view(); },
      options: async (uid, open) => { calls.push(['options', uid, open]); if (failing.options) throw refusal('options_unavailable'); return OPTIONS; },
      choose: async (uid, body) => { calls.push(['choose', uid, body]); c.stage = 'chosen'; c.revision += 1; return { ok: true }; },
      advance: async (uid, to, body) => { calls.push([to, uid, body]); c.stage = to; c.revision += 1; return { stage: to, revision: c.revision, moved: true }; },
    },
    people: {
      get: async (uid) => { calls.push(['people', uid]); if (failing.people) throw refusal('people_unavailable'); return { ...PEOPLE, revision: c.revision }; },
      add: async () => ({}), remove: async () => ({}),
    },
    catalogue: { get: async () => CATALOGUE },
    quote: { quoteCase: async (uid) => { calls.push(['quote', uid]); if (failing.quote) throw refusal('quote_unavailable'); return QUOTE; } },
    order: async (body) => { calls.push(['order', body]); return { incorporation_id: 501, client_secret: 'pi_fixture_secret' }; },
  };
  return { client, calls, c, heal: () => { for (const k of Object.keys(failing)) failing[k] = 0; } };
}

const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const propsOf = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};

/** Mount a React tree over the minimal DOM; `fetch` answers what the case flow reads outside its client. */
async function mountTree(element, { search = '', fetch, beforeRender = () => {} } = {}) {
  const restoreDom = installDocument(search);
  globalThis.location.hostname = 'app.axal.vc';
  globalThis.location.pathname = '/incorporate';
  const realFetch = globalThis.fetch;
  const reads = readCounter();
  globalThis.fetch = reads.wrap(fetch || (async () => Response.json({ jurisdictions: [] })));
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  beforeRender();
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: [`/incorporate${search}`] }, element)); });
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(container); };
  const byId = (id) => nodes().find((n) => propsOf(n)['data-testid'] === id) || null;
  const page = {
    reads, nodes, byId,
    text: () => textOf(container),
    has: (id) => !!byId(id),
    textOf: (id) => textOf(byId(id)),
    step: () => propsOf(byId('case-flow'))['data-step'] || null,
    until: (ready, label) => waitForAct(() => reads.out === 0 && ready(), { label, describe: () => `${reads.out} reads out; ${textOf(container).slice(0, 400)}` }),
    async call(node, handler, arg) {
      assert.ok(node, `no node for ${handler}`);
      const fn = propsOf(node)[handler];
      assert.equal(typeof fn, 'function', `${handler} is not wired`);
      await act(async () => { await fn(arg); });
      await waitForAct(() => reads.out === 0);
    },
    click: (id) => page.call(page.byId(id), 'onClick', { stopPropagation() {}, preventDefault() {} }),
    clickText: (label) => page.call(nodes().find((n) => n.tagName === 'BUTTON' && textOf(n).trim() === label), 'onClick', { stopPropagation() {}, preventDefault() {} }),
    type: (id, value) => page.call(page.byId(id), 'onChange', { target: { value } }),
    radio: (name, value) => page.call(nodes().find((n) => n.tagName === 'INPUT' && propsOf(n).name === name && propsOf(n).value === value), 'onChange', { target: { value } }),
    buttons: () => nodes().filter((n) => n.tagName === 'BUTTON').map((n) => textOf(n).trim()),
    async unmount() { await act(async () => root.unmount()); globalThis.fetch = realFetch; restoreDom(); },
  };
  return page;
}

async function mountCase(worker, props = {}) {
  const page = await mountTree(h(CaseFlow, { projectId: 77, user: { id: 11 }, client: worker.client, ...props }));
  await page.until(() => page.has('case-flow') || page.has('case-open-failed'), 'the case on screen');
  return page;
}

/** Answer the five questions on step 1 as a founder would, by the controls on screen. */
async function answerFive(page) {
  await page.click('case-confirm-lives');
  await page.radio('case-runs', '11');
  await page.radio('case-funding', 'own');
  await page.radio('case-investor', 'no');
  await page.radio('case-activity', 'none');
  await page.radio('case-exists', 'nothing');
}

/**
 * Walk a fresh case through all four steps, keeping what each step drew:
 * `{ step, acting, text }`, plus the choice sheet's text.
 */
async function walkFourSteps(worker) {
  const page = await mountCase(worker);
  const seen = [];
  const keep = () => seen.push({ step: page.step(), acting: page.textOf('case-acting'), has: page.has('case-acting'), text: page.text() });
  try {
    assert.equal(page.step(), 'answer');
    keep();
    await answerFive(page);
    await page.click('case-primary');
    await page.until(() => page.has('case-option-zz_private'), 'the options');
    assert.equal(page.step(), 'options');
    keep();
    await page.click('case-choose-zz_private');
    assert.ok(page.has('case-choice'), 'the choice sheet opened');
    const sheet = page.text();
    await page.type('case-choice-reason', 'Odalys lives where it is filed');
    await page.click('case-choice-confirm');
    await page.until(() => page.has('case-people'), 'the people step');
    assert.equal(page.step(), 'people');
    keep();
    await page.type('case-company-name', 'Quillfern Labs Lda');
    await page.click('case-primary');
    await page.until(() => page.has('case-recap') && !/Reading…/.test(page.textOf('case-fees')), 'the review');
    assert.equal(page.step(), 'review');
    keep();
    return { seen, sheet };
  } finally { await page.unmount(); }
}

// ---------------------------------------------------------------- 1. who acts, on every step

test('#6708 acceptance: the acting party line is drawn on each of the four steps, naming who acts there', async () => {
  const { seen } = await walkFourSteps(caseWorker());
  assert.deepEqual(seen.map((s) => s.step), CASE_STEPS.map((s) => s.id), 'the walk reached all four steps in order');
  const expected = [
    /^You answer · Axal VC compares your answers with its playbook$/,
    /^You choose · Axal VC shows the options; nothing is ordered$/,
    /^You record the people · the partner checks identity after you pay$/,
    new RegExp(`^${PARTNER_FILES}$`),
  ];
  seen.forEach((s, i) => {
    assert.equal(s.has, true, `${CASE_STEPS[i].label}: no case-acting line`);
    assert.match(s.acting.trim(), expected[i], `${CASE_STEPS[i].label}: the acting line`);
  });
});

// ---------------------------------------------------------------- 2. the device draft while the case flow is on

/** The `/incorporate?project=` page over a fake Worker, with the launch switch `on`, counting writes to localStorage. */
async function mountLegacy(on) {
  const project = { id: 77, name: 'Quillfern Labs', my_seat: 'owner', company_id: null, formation_state: 'not_incorporated', formation_order_id: null };
  const json = (body) => Response.json(body);
  const fetch = async (url, init = {}) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api/, '').split('?')[0];
    const method = (init.method || 'GET').toUpperCase();
    if (path === '/formation/options-switch') return json({ on });
    if (path === '/account/projects') return json({ projects: [project] });
    if (path === '/account/companies') return json({ companies: [] });
    if (path === '/formation/cases' && method === 'POST') return json({ case: { uid: 'fc_quillfern', stage: null, revision: 1 }, prefill: PREFILL, answers: { values: {} } });
    if (path.startsWith('/formation/catalogue')) return json({ forms: [] });
    if (path.startsWith('/legal/jurisdictions')) return json({ jurisdictions: [{ id: 'zz_private', label: 'Quillfern private company' }] });
    return json({});
  };
  const written = [];
  const spy = () => {
    const set = globalThis.localStorage.setItem;
    globalThis.localStorage.setItem = (k, v) => { written.push(k); return set(k, v); };
  };
  const page = await mountTree(h(IncorporateFlow), { search: '?project=77', fetch, beforeRender: spy });
  return { page, written };
}

test('#6708 acceptance: while the case flow is on the legacy flow writes no incorporate:draft; off, it does', async () => {
  assert.equal(DRAFT_KEY, 'incorporate:draft');
  const on = await mountLegacy(true);
  try {
    await on.page.until(() => on.page.has('case-title'), 'the case flow');
    for (let i = 0; i < 5; i += 1) await on.page.until(() => true, 'settled');
    assert.match(on.page.textOf('case-title'), /Convert Quillfern Labs into a company/);
    assert.deepEqual(on.written.filter((k) => k === DRAFT_KEY), [], 'the case is saved on the server, never as a device draft');
    assert.equal(globalThis.localStorage.getItem(DRAFT_KEY), null);
  } finally { await on.page.unmount(); }

  const off = await mountLegacy(false);
  try {
    await off.page.until(() => off.written.includes(DRAFT_KEY), 'the legacy flow keeps its draft');
    assert.equal(off.page.has('case-flow'), false, 'off is today\'s flow');
    assert.equal(JSON.parse(globalThis.localStorage.getItem(DRAFT_KEY)).pick, 77, 'the draft holds the project picked');
  } finally { await off.page.unmount(); }
});

// ---------------------------------------------------------------- 3. failure states

/** A failure state: its own words and a Try again, never a zero, an empty list or a total. */
function assertFailureWords(page, id, words) {
  assert.ok(page.has(id), `${id} is drawn`);
  const text = page.textOf(id);
  assert.match(text, words, `${id}: its own words`);
  assert.match(text, /Try again/, `${id}: a Try again`);
  assert.doesNotMatch(text, /(^|\D)0(\D|$)|\$0|0%/, `${id}: no zero`);
  assert.doesNotMatch(page.text(), /No one is recorded|no option to compare|Total in |Charged now/, `${id}: an empty list or a figure instead of the failure`);
}

test('#6708 acceptance: a case that cannot be opened says so with Try again, and Try again opens it', async () => {
  const w = caseWorker({ fail: { open: 1 } });
  const page = await mountCase(w);
  try {
    assertFailureWords(page, 'case-open-failed', /Your formation case could not be opened/);
    assert.equal(page.has('case-flow'), false);
    await page.clickText('Try again');
    await page.until(() => page.has('case-flow'), 'the case after Try again');
    assert.equal(w.calls.filter((c) => c[0] === 'create').length, 2);
  } finally { await page.unmount(); }
});

test('#6708 acceptance: options that cannot be read say so with Try again, never as an empty comparison', async () => {
  const w = caseWorker({ answers: { questions: ANSWERED }, fail: { options: 1 } });
  const page = await mountCase(w);
  try {
    await page.until(() => page.has('case-options-unread'), 'the unread options');
    assert.equal(page.step(), 'options');
    assertFailureWords(page, 'case-options-unread', /Your options could not be read/);
    assert.equal(page.nodes().some((n) => /^case-option-/.test(propsOf(n)['data-testid'] || '')), false, 'no option card');
    assert.equal(page.has('case-options-empty'), false);
    w.heal();
    await page.clickText('Try again');
    await page.until(() => page.has('case-option-zz_private'), 'the options after Try again');
  } finally { await page.unmount(); }
});

test('#6708 acceptance: people that cannot be read say so with Try again, never as no one recorded', async () => {
  const w = caseWorker({ stage: 'details', answers: { questions: ANSWERED }, fail: { people: 1 } });
  const page = await mountCase(w);
  try {
    await page.until(() => page.has('case-people-unread'), 'the unread people');
    assert.equal(page.step(), 'people');
    assertFailureWords(page, 'case-people-unread', /The people on this case could not be read/);
    assert.equal(page.has('case-people'), false);
    assert.equal(page.has('case-ownership'), false, 'no share total');
    w.heal();
    await page.clickText('Try again');
    await page.until(() => page.has('case-person-1'), 'the people after Try again');
  } finally { await page.unmount(); }
});

test('#6708 acceptance: fee lines that cannot be read say so with Try again, and no pay action is offered', async () => {
  // Walk to the review with an orderable choice and every requirement met, so the quote is the only thing missing.
  const w = caseWorker({ fail: { quote: 1 } });
  const page = await mountCase(w);
  try {
    await answerFive(page);
    await page.click('case-primary');
    await page.until(() => page.has('case-option-zz_private'), 'the options');
    await page.click('case-choose-zz_private');
    await page.type('case-choice-reason', 'Odalys lives where it is filed');
    await page.click('case-choice-confirm');
    await page.until(() => page.has('case-people'), 'the people step');
    await page.type('case-company-name', 'Quillfern Labs Lda');
    await page.click('case-primary');
    await page.until(() => page.has('case-quote-unread'), 'the unread fee lines');
    assert.equal(page.step(), 'review');
    assertFailureWords(page, 'case-quote-unread', /The fee lines could not be read/);
    for (const id of ['case-pay', 'case-pay-bottom', 'case-pay-next', 'case-totals', 'case-charge']) assert.equal(page.has(id), false, `${id} while the quote is unread`);
    assert.equal(page.buttons().some((b) => /^Pay\b/.test(b)), false, 'no Pay button of any kind');
    assert.equal(w.calls.some((c) => ['quoted', 'order'].includes(c[0])), false, 'nothing ordered');
    w.heal();
    await page.clickText('Try again');
    await page.until(() => page.has('case-pay'), 'the pay action once the quote is read');
    assert.match(page.textOf('case-pay'), /^Pay \$123 USD$/);
  } finally { await page.unmount(); }
});

// ---------------------------------------------------------------- 4. a pre-filled residence stays editable

test('#6708 acceptance: a pre-filled residence can be changed, and the changed value is what the case saves', async () => {
  const w = caseWorker();
  const page = await mountCase(w);
  try {
    assert.match(page.text(), /Teodor Vashti:lives and works in New Zealand/);
    const change = page.nodes().filter((n) => n.tagName === 'BUTTON' && textOf(n).trim() === 'Change');
    assert.equal(change.length, 2, 'each pre-filled residence has a Change');
    await page.call(change[1], 'onClick');
    const input = page.byId('case-lives-12');
    assert.ok(input, 'Change opens an input');
    assert.notEqual(propsOf(input).readOnly, true);
    assert.notEqual(propsOf(input).disabled, true);
    await page.type('case-lives-12', 'AU');
    assert.equal(propsOf(page.byId('case-lives-12')).value, 'AU', 'the input holds what was typed');
    await page.clickText('Done');
    assert.match(page.text(), /Teodor Vashti:lives and works in Australia/);
    // Done saves the case; the founder's row carries the edit, the other founder's the pre-fill.
    const saved = w.calls.filter((c) => c[0] === 'saveAnswers');
    assert.ok(saved.length >= 1, 'Done saves the case');
    assert.deepEqual(saved.at(-1)[2].founders.map((f) => [f.user_id, f.residence_country]), [[11, 'PT'], [12, 'AU']]);
    // And the edit survives into the save that moves the case on.
    await answerFive(page);
    await page.click('case-primary');
    const last = w.calls.filter((c) => c[0] === 'saveAnswers').at(-1)[2];
    assert.deepEqual(last.founders.map((f) => [f.user_id, f.residence_country]), [[11, 'PT'], [12, 'AU']]);
    assert.deepEqual([...last.operating_countries].sort(), ['AU', 'PT']);
  } finally { await page.unmount(); }
});

// ---------------------------------------------------------------- 5. no promised duration, no tax figure

const DURATION = /\b\d+\s*(business\s+)?(days?|weeks?|hours?)\b/i;
const TAX_FIGURE = /\btax(es|ed|ation)?\b[^.]{0,60}?(\d+(\.\d+)?\s*%|[$€£¥]\s?\d|\d[\d,.]*\s?(USD|EUR|GBP))|(\d+(\.\d+)?\s*%|[$€£¥]\s?\d[\d,.]*|\d[\d,.]*\s?(USD|EUR|GBP))[^.]{0,60}?\btax(es|ed|ation)?\b/i;

test('#6708 acceptance: no step promises a duration or shows a tax figure', async () => {
  assert.match('Filed in 5 business days', DURATION, 'the duration pattern bites');
  assert.match('Corporate tax 21%', TAX_FIGURE, 'the tax pattern bites on a percent');
  assert.match('$500 tax saved', TAX_FIGURE, 'the tax pattern bites on an amount');
  const { seen, sheet } = await walkFourSteps(caseWorker());
  assert.equal(seen.length, 4);
  for (const [label, text] of [...seen.map((s) => [s.step, s.text]), ['choice sheet', sheet]]) {
    assert.ok(text.length > 200, `${label}: the step drew its text`);
    assert.doesNotMatch(text, DURATION, `${label}: a promised duration`);
    assert.doesNotMatch(text, TAX_FIGURE, `${label}: a tax figure`);
  }
  // The review shows the fee (a currency amount that is not tax), so the walk did reach real figures.
  assert.match(seen[3].text, /\$123/);
});

// ---------------------------------------------------------------- 6. Escape closes the choice sheet

test('#6708 acceptance: the choice sheet closes on Escape and only on Escape', async () => {
  const w = caseWorker({ answers: { questions: ANSWERED } });
  const page = await mountCase(w);
  try {
    await page.until(() => page.has('case-choose-zz_private'), 'the options');
    await page.click('case-choose-zz_private');
    assert.ok(page.has('case-choice'));
    await page.call(page.byId('case-choice'), 'onKeyDown', { key: 'Enter' });
    assert.ok(page.has('case-choice'), 'another key leaves it open');
    await page.call(page.byId('case-choice'), 'onKeyDown', { key: 'Escape' });
    assert.equal(page.has('case-choice'), false, 'Escape closes the sheet');
    assert.ok(page.has('case-option-zz_private'), 'back on the options');
    assert.equal(w.calls.some((c) => c[0] === 'choose'), false, 'closing records no choice');
  } finally { await page.unmount(); }
});

// ---------------------------------------------------------------- 7. a draft with skipped answers, a failed save

const checked = (page, name) => page.nodes().filter((n) => n.tagName === 'INPUT' && propsOf(n).name === name && propsOf(n).checked).map((n) => propsOf(n).value);

test('#6708 acceptance: a case saved with skipped questions reopens with those answers and the others still open', async () => {
  const w = caseWorker();
  const first = await mountCase(w);
  try {
    await first.radio('case-funding', 'own');
    await first.radio('case-investor', 'no');
    assert.equal(propsOf(first.byId('case-primary')).disabled, true, 'Show my options waits for all five answers');
    // Changing a residence saves the case as it stands, two answers given and three skipped.
    const change = first.nodes().filter((n) => n.tagName === 'BUTTON' && textOf(n).trim() === 'Change');
    await first.call(change[0], 'onClick');
    await first.type('case-lives-11', 'ES');
    await first.clickText('Done');
    assert.equal(w.calls.filter((c) => c[0] === 'saveAnswers').length, 1, 'the partial case is saved once');
    assert.equal(first.has('case-error'), false);
  } finally { await first.unmount(); }
  const again = await mountCase(w);
  try {
    assert.equal(again.step(), 'answer', 'a case with skipped questions reopens on step 1');
    assert.deepEqual(checked(again, 'case-funding'), ['own']);
    assert.deepEqual(checked(again, 'case-investor'), ['no']);
    for (const name of ['case-runs', 'case-activity', 'case-exists']) assert.deepEqual(checked(again, name), [], `${name} still unanswered`);
    assert.match(again.text(), /Odalys Brennick:lives and works in Spain/);
    assert.equal(propsOf(again.byId('case-primary')).disabled, true);
  } finally { await again.unmount(); }
});

test('#6708 acceptance: a save that fails says so, keeps every answer on screen and stays on step 1', async () => {
  const w = caseWorker();
  const real = w.client.cases.saveAnswers;
  let fail = 1;
  w.client.cases.saveAnswers = async (...a) => { if (fail) { fail -= 1; throw Object.assign(new Error('Your answers could not be saved. Try again.'), { status: 503, code: 'formation_answers_unsaved' }); } return real(...a); };
  const page = await mountCase(w);
  try {
    await answerFive(page);
    await page.click('case-primary');
    assert.equal(page.step(), 'answer', 'a failed save does not move the case on');
    assert.match(page.textOf('case-error'), /Your answers could not be saved/);
    assert.equal(w.calls.some((c) => c[0] === 'options'), false, 'no options are read for unsaved answers');
    for (const [name, value] of [['case-runs', '11'], ['case-funding', 'own'], ['case-investor', 'no'], ['case-activity', 'none'], ['case-exists', 'nothing']])
      assert.deepEqual(checked(page, name), [value], `${name} kept`);
    await page.click('case-primary');
    await page.until(() => page.has('case-option-zz_private'), 'the options after the second try');
    assert.equal(page.has('case-error'), false, 'the error clears');
  } finally { await page.unmount(); }
});

// ---------------------------------------------------------------- 8. answers that changed under a choice

test('#6708 acceptance: a choice refused because the answers changed asks to compare again and reads the options again', async () => {
  const w = caseWorker({ answers: { questions: ANSWERED } });
  w.client.cases.choose = async (uid, body) => { w.calls.push(['choose', uid, body]); throw Object.assign(new Error('changed'), { status: 409, code: 'choice_evidence_changed' }); };
  const page = await mountCase(w);
  try {
    await page.until(() => page.has('case-choose-zz_private'), 'the options');
    await page.click('case-choose-zz_private');
    await page.type('case-choice-reason', 'Odalys lives where it is filed');
    await page.click('case-choice-confirm');
    await page.until(() => page.has('case-option-zz_private'), 'the options read again');
    assert.match(page.textOf('case-error'), /Your answers changed\. Compare the options again\./);
    assert.equal(page.step(), 'options', 'still choosing');
    const order = w.calls.map((c) => c[0]);
    assert.ok(order.lastIndexOf('options') > order.indexOf('choose'), 'the options are read again after the refusal');
    assert.equal(w.calls.some((c) => c[0] === 'details'), false, 'nothing moved to details');
  } finally { await page.unmount(); }
});

// ---------------------------------------------------------------- 9. a payment that fails

test('#6708 acceptance: a payment that cannot start says so, records no order, and Pay stays to try again', async () => {
  const w = caseWorker();
  const order = w.client.order;
  let fail = 1;
  let tries = 0;
  w.client.order = async (body) => { tries += 1; if (fail) { fail -= 1; throw Object.assign(new Error('[synthetic card network failure]'), { status: 502 }); } await order(body); return { incorporation_id: 501 }; }; // no client_secret: no checkout mounts
  const page = await mountCase(w);
  try {
    await answerFive(page);
    await page.click('case-primary');
    await page.until(() => page.has('case-option-zz_private'), 'the options');
    await page.click('case-choose-zz_private');
    await page.type('case-choice-reason', 'Odalys lives where it is filed');
    await page.click('case-choice-confirm');
    await page.until(() => page.has('case-people'), 'the people step');
    await page.type('case-company-name', 'Quillfern Labs Lda');
    await page.click('case-primary');
    await page.until(() => page.has('case-pay'), 'the pay action');
    await page.click('case-pay');
    assert.equal(page.textOf('case-error'), 'The payment could not be started. Try again in a moment.');
    assert.doesNotMatch(page.text(), /synthetic card network failure/, 'the raw failure is never shown');
    assert.equal(page.step(), 'review');
    assert.ok(page.has('case-pay'), 'Pay is still offered');
    assert.ok(page.has('case-back'), 'no order is held, so Back is still there');
    await page.click('case-pay');
    assert.equal(tries, 2, 'one failed order, one recorded');
    assert.equal(page.has('case-back'), false, 'the second try records the order');
  } finally { await page.unmount(); }
});
