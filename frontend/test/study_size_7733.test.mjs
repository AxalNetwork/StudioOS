/** D7733 · mounted sizing sheet. Distinct Worker sentinels catch any client recomputation. */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import SizeAndScenarios from '../src/pages/research/study/sections/SizeAndScenarios.jsx';
import { marketSizingApi } from '../src/lib/api/marketSizing.js';
import { researchStudyRefsApi } from '../src/lib/api/researchStudyRefs.js';
import { marketEstimatesApi } from '../src/lib/api/marketEstimates.js';
import { cycleValidateApi } from '../src/lib/api/cycleValidate.js';
import { mountContracts } from './_contracts_dom.mjs';

const data = { venture: { state: 'readable', id: 9, name: 'Dental practice' }, study: { product: 'Booking' },
  segments: [{ uid: 'seg-a', name: 'Practices' }] };
const count = { uid: 'ref-count', state: 'ok', kind: 'market_observation', pinned_version: '45',
  source_label: 'Practices in France', pinned: { source_name: 'Practice census', period: '2025-Q4', value: 0, unit: 'practices' } };
const inputs = [
  { input_key: 'population', original_value: 0, source_kind: 'observation', source_title: 'Practice census', unit: 'practices',
    evidence: { period: '2025-Q4' }, used: true, used_reason: 'Same geography.' },
  { input_key: 'population', original_value: 350, unit: 'accounts', source_kind: 'market_source', source_title: 'Industry directory', reference_year: 2025, used: false },
  { input_key: 'acv', original_value: 638, unit: 'USD per year', currency: 'USD', source_kind: 'assumption', note: 'Quoted subscription.', used: true },
];
const base = { computed_tam: 98761, tam: 199999, tam_override: 199999, tam_override_reason: 'Coverage correction', sam: 712, som: 0, som_limit: 'capacity', estimates: inputs };
const version = { uid: 'version-returned-by-worker', version_number: 71, formula_version: 2, reference_year: 2025, currency: 'USD',
  scenarios: { base, low: { ...base, som: 42 }, high: { ...base, som: 323 } }, formula: ['Worker-derived formula sentence'],
  sensitivity: { available: true, ranked: [{ input_key: 'acv', effect: 92, som_at_low: 2, som_at_high: 94 }] },
  top_down: { tam: 300000, gap: 100001 }, order_flags: [{ scenario: 'low', figure: 'som', sentence: 'Low exceeds base.' }] };
const denied = () => Object.assign(new Error('Founder access required.'), { status: 403 });
const txt = node => node.childNodes?.length ? node.childNodes.map(txt).join('') : node.textContent || '';
function descendants(node) { return [node, ...(node.childNodes ?? []).flatMap(descendants)]; }

async function mount(t, options = {}) {
  const calls = { preview: [], save: [], add: [], version: [], source: [], refs: [] };
  t.mock.method(researchStudyRefsApi, 'list', async (uid, page) => {
    calls.refs.push([uid, page]); return options.refs ? options.refs(page) : { refs: [count], total: 1 };
  });
  t.mock.method(cycleValidateApi, 'marketReadiness', async id => {
    calls.source.push(id); return options.readiness ? options.readiness() : { sources: [{ id: 31, title: 'Industry directory' }] };
  });
  t.mock.method(marketEstimatesApi, 'list', async () => ({ estimates: [] })); // D10626: the same section lists the study's estimates
  t.mock.method(marketSizingApi, 'versions', async () => ({ versions: [version] }));
  t.mock.method(marketSizingApi, 'version', async (id, uid) => { calls.version.push([id, uid]); return { version }; });
  t.mock.method(marketSizingApi, 'preview', async (id, body) => {
    calls.preview.push([id, body]);
    if (options.preview) return options.preview();
    return { result: { ...base, currency: 'USD', formula_version: 2 }, scenarios: { base: { ...base, formula: ['Preview formula from Worker'] } } };
  });
  t.mock.method(marketSizingApi, 'saveVersion', async (id, body) => { calls.save.push([id, body]); return { version }; });
  t.mock.method(researchStudyRefsApi, 'add', async (uid, body) => { calls.add.push([uid, body]); return options.attach?.(); });
  const ui = await mountContracts(React.createElement(SizeAndScenarios, { data, projectUid: 'study-id', archived: false, ...options.props }));
  t.after(() => ui.unmount());
  await ui.flush();
  const card = name => {
    const field = ui.nodes().find(n => n.tagName === 'LEGEND' && txt(n) === name);
    assert.ok(field, name); return field.parentNode;
  };
  async function type(name, label, value) {
    const row = descendants(card(name)).find(n => n.tagName === 'LABEL' && txt(n).startsWith(label));
    const input = row?.childNodes.find(n => ['INPUT', 'SELECT'].includes(n.tagName));
    assert.ok(input, name + ' / ' + label);
    await act(async () => ui.props(input).onChange({ target: { value } }));
  }
  return { ui, calls, type };
}

test('person-entered scenarios preview, save, attach to the selected segment and reopen the exact Worker version', async t => {
  const { ui, calls, type } = await mount(t);
  await ui.fill('Model reference year', '2025');
  await ui.fill('Study segment', 'seg-a');
  const range = ui.nodes().find(n => ui.props(n)?.type === 'checkbox');
  await act(async () => ui.props(range).onChange({ target: { checked: true } }));
  const fields = [['Serviceable share', '30'], ['Win rate', '0'], ['Sales capacity', '8'], ['Time horizon', '24'], ['Sales cycle', '2'], ['Retention share', '89']];
  for (const [name, price] of [['Low', '500'], ['Base', '638'], ['High', '750']]) {
    await ui.click(name);
    await type('Eligible accounts', 'Source', 'observation:45');
    for (const [field, value] of [['Revenue per account', price], ...fields]) {
      await type(field, 'Source', field === 'Sales capacity' ? 'market_source:31' : 'assumption');
      await type(field, 'Value', value);
      if (field !== 'Sales capacity') await type(field, 'Assumption note', 'Quoted subscription.');
    }
  }
  await ui.click('Preview figures');
  assert.match(ui.text(), /Not saved/);
  assert.match(ui.text(), /Preview formula from Worker/);
  assert.equal(calls.save.length, 0);
  const [venture, body] = calls.preview[0];
  assert.equal(venture, 9);
  assert.deepEqual(body.assumptions, { targetYear: '2025' });
  for (const [name, price] of [['low', '500'], ['base', '638'], ['high', '750']]) {
    const { inputs } = body.scenarios[name];
    assert.deepEqual(inputs.population, { source: { kind: 'observation', observation_id: 45 }, reference_year: '2025' });
    assert.deepEqual(inputs.acv, { value: price, source: { kind: 'assumption', note: 'Quoted subscription.' }, currency: 'USD', reference_year: '2025' });
    assert.equal(inputs.winRate.value, '0');
    assert.deepEqual(inputs.capacity.source, { kind: 'market_source', market_source_id: 31 });
  }
  await ui.click('Save version and attach');
  assert.deepEqual(calls.save, [[9, body]]);
  assert.deepEqual(calls.add, [['study-id', { kind: 'sizing_version', topic: 'size', source_key: version.uid, segment_uid: 'seg-a' }]]);
  assert.match(ui.text(), /Version 71 saved and attached/);
  await ui.click('Open version 71 · 2025');
  assert.deepEqual(calls.version, [[9, version.uid]]);
  for (const expected of ['Version 71', '$98,761', '$712', '$0', '$42', '$323', 'Modelled', 'Worker-derived formula sentence',
    'Practice census · 2025-Q4', 'Used · Same geography.', 'Industry directory · 2025', 'Assumption · Quoted subscription.',
    '$199,999', 'Coverage correction', '$300,000', '$100,001', 'Low exceeds base.', 'change $92']) assert.ok(ui.text().includes(expected), expected);
  const savedInputs = ui.nodes().find(n => n.tagName === 'UL' && txt(n).includes('Industry directory'));
  assert.equal(descendants(savedInputs).filter(n => txt(n) === 'Used · Same geography.' && n.tagName === 'SPAN').length, 1);
  const figures = ui.nodes().find(n => n.tagName === 'DL');
  assert.doesNotMatch(txt(figures), /census|directory|override/i);
});

test('a missing source note or override reason prevents a save', async t => {
  const { ui, calls, type } = await mount(t);
  await ui.fill('Model reference year', '2025');
  await type('Revenue per account', 'Source', 'assumption');
  await type('Revenue per account', 'Value', '0');
  await ui.click('Save version and attach');
  assert.match(ui.text(), /needs an assumption note/);
  await type('Revenue per account', 'Assumption note', 'Free service.');
  await type('Total market override', 'Source', 'market_source:31');
  await type('Total market override', 'Value', '0');
  await ui.click('Save version and attach');
  assert.match(ui.text(), /reason for its override/);
  assert.equal(calls.save.length, 0);
});

test('an attachment retry keeps the saved UID and never makes another version', async t => {
  let fail = true;
  const { ui, calls } = await mount(t, { attach() { if (fail) throw new Error('Attachment interrupted'); } });
  await ui.fill('Model reference year', '2025');
  await ui.click('Save version and attach');
  assert.match(ui.text(), /Version 71 saved, not attached/);
  assert.doesNotMatch(ui.text(), /saved and attached/);
  fail = false;
  await ui.click('Retry attachment');
  assert.match(ui.text(), /Version 71 saved and attached/);
  assert.equal(calls.save.length, 1);
  assert.equal(calls.add.length, 2);
  assert.deepEqual(calls.add[0], calls.add[1]);
});

for (const [state, words] of [['none', 'not linked'], ['no_access', 'Refused'], ['unreadable', 'Unavailable']]) {
  test('venture ' + state + ' makes no venture reads or sizing form', async t => {
    const { ui, calls } = await mount(t, { props: { data: { venture: state === 'none' ? null : { state } }, retry() {} } });
    assert.match(ui.text(), new RegExp(words, 'i'));
    assert.equal(ui.nodes().some(n => n.tagName === 'INPUT'), false);
    assert.deepEqual([calls.source, calls.refs], [[], []]);
  });
}

test('archived projects can reopen versions without editing or attaching', async t => {
  const { ui, calls } = await mount(t, { props: { archived: true } });
  await ui.click('Open version 71 · 2025');
  assert.match(ui.text(), /Practice census · 2025-Q4/);
  assert.equal(ui.nodes().some(n => n.tagName === 'INPUT'), false);
  assert.doesNotMatch(ui.text(), /Save version and attach|Retry attachment/);
  assert.deepEqual(calls.add, []);
});

test('failed reads retry through the same helper and refusals keep their meaning', async t => {
  let fail = true;
  const { ui, calls } = await mount(t, { refs() { if (fail) throw new Error('Offline'); return { refs: [], total: 0 }; },
    preview() { throw denied(); } });
  assert.match(ui.text(), /Unavailable/i);
  assert.doesNotMatch(ui.text(), /No observation is attached/);
  fail = false;
  await ui.click('Retry');
  await ui.flush();
  assert.equal(calls.refs.length, 2);
  assert.match(ui.text(), /No observation is attached.*Evidence and findings/);
  await ui.fill('Model reference year', '2025');
  await ui.click('Preview figures');
  assert.match(ui.text(), /Refused.*Founder access required/i);
  assert.equal(calls.save.length, 0);
});

test('comparing estimates requires an explicit choice and reason; a different currency carries its own dated rate', async t => {
  const { ui, type, calls } = await mount(t);
  await ui.fill('Model reference year', '2025');
  await type('Eligible accounts', 'Source', 'observation:45');
  await ui.click('Compare another estimate');
  const rows = ui.nodes().filter(n => n.tagName === 'LEGEND' && txt(n) === 'Eligible accounts');
  async function second(label, value) {
    const row = descendants(rows[1].parentNode).find(n => n.tagName === 'LABEL' && txt(n).startsWith(label));
    const input = row.childNodes.find(n => ['INPUT', 'SELECT'].includes(n.tagName));
    await act(async () => ui.props(input).onChange({ target: { value } }));
  }
  await second('Source', 'market_source:31');
  await second('Value', '350');
  await ui.click('Preview figures');
  assert.equal(calls.preview.length, 0);
  await ui.fill('Estimate used', '0');
  await ui.click('Preview figures');
  assert.equal(calls.preview.length, 0);
  await ui.fill('Reason for this choice', 'Same geography.');
  await type('Revenue per account', 'Source', 'assumption');
  await type('Revenue per account', 'Value', '600');
  await type('Revenue per account', 'Assumption note', 'Price sheet.');
  await type('Revenue per account', 'Input currency', 'EUR');
  await type('Revenue per account', 'USD per EUR', '1.08');
  await type('Revenue per account', 'Exchange rate date', '2025-09-30');
  await type('Revenue per account', 'Exchange rate assumption note', 'Planning exchange rate.');
  await ui.click('Preview figures');
  const { inputs } = calls.preview[0][1].scenarios.base;
  assert.deepEqual(inputs.population.estimates.map(e => [e.source.kind, e.used]), [['observation', true], ['market_source', false]]);
  assert.equal(inputs.population.used_reason, 'Same geography.');
  assert.deepEqual(inputs.acv.conversion, { rate_date: '2025-09-30', rate: { value: '1.08', source: { kind: 'assumption', note: 'Planning exchange rate.' } } });
  assert.equal(inputs.acv.currency, 'EUR');
  assert.equal(inputs.acv.value, '600');
});

test('paging preserves a later attached observation and an incomplete venture-source response stays unavailable', async t => {
  const { ui, calls } = await mount(t, {
    refs({ offset }) { return offset ? { refs: [count], total: 101 } : { refs: Array.from({ length: 100 }, () => ({ kind: 'market_figure' })), total: 101 }; },
    readiness: () => ({}),
  });
  assert.deepEqual(calls.refs.map(([uid, page]) => [uid, page.offset]), [['study-id', 0], ['study-id', 100]]);
  assert.ok(ui.nodes().some(n => n.tagName === 'OPTION' && txt(n).includes('Practices in France')));
  assert.match(ui.text(), /Unavailable.*venture market sources/i);
  assert.doesNotMatch(ui.text(), /No observation is attached/);
});
