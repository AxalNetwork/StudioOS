/** D7734 · RST-23/24 mounted: alternatives by kind, prices only on the Worker's lines, a hint only as a proposal,
 * Would pay in its own block, withheld rows as a count. Every value below is synthetic. */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import CompetitionAndPricing, { priceMissing, reasonWords, statedAmount, termsWords } from '../src/pages/research/study/sections/CompetitionAndPricing.jsx';
import { researchStudyAlternativesApi } from '../src/lib/api/researchStudyAlternatives.js';
import { researchStudyRefsApi } from '../src/lib/api/researchStudyRefs.js';
import { competitorPricesApi } from '../src/lib/api/competitorPrices.js';
import { mountContracts } from './_contracts_dom.mjs';

const txt = (node) => node.childNodes?.length ? node.childNodes.map(txt).join('') : node.textContent || '';
const terms = (over) => ({ charge_type: 'subscription', pricing_unit: 'per_seat', unit_quantity: null, unit_label: null,
  billing_period: 'monthly', contract_term: 'no_commitment', currency: 'EUR', ...over });
const price = (ref, over) => ({ alternative_uid: 'alt-a', alternative_uids: ['alt-a'], ref_uid: ref, competitor_name: 'Rival Scheduling',
  product: 'Booking', plan: 'Starter', amount: '49', region: 'europe', captured_on: '2026-11-03', source_kind: 'official_page',
  source_url: 'https://rival.example/pricing', ...over });
const field = (value, support = 'unsupported', evidence = []) => ({ value, support, evidence });
const comparison = () => ({
  alternatives: [
    { uid: 'alt-a', kind: 'direct_competitor', name: 'Rival Scheduling', segment_uid: null, revision: 1,
      fields: { target_customer: field('Solo practices', 'supported', [{ link_uid: 'l1', ref_uid: 'r9', kind: 'market_observation', state: 'ok', label: 'Practice census' }]),
        distribution: field('Online sign-up') },
      prices: [
        { link_uid: 'lp1', ref_uid: 'p1', state: 'ok', pinned: { withdrawn: false } },
        { link_uid: 'lp3', ref_uid: 'p3', state: 'withheld' },
        { link_uid: 'lp4', ref_uid: 'p4', state: 'ok', pinned: { product: 'Booking', plan: 'Group', withdrawn: true, withdrawn_reason: 'Dealer list was for another region.', amount: null } },
      ],
      revenue: [], market_share: [], willingness_to_pay: { state: 'no_references', listed: [] } },
    { uid: 'alt-b', kind: 'status_quo', name: 'Paper diary', segment_uid: null, revision: 1, fields: {}, prices: [],
      revenue: [], market_share: [], willingness_to_pay: { state: 'no_references', listed: [] } },
  ],
  price_comparison: { lines: [], not_comparable: [
    { ...price('p1'), terms: terms(), reason: 'terms_differ', differs_on: ['pricing_unit'], nearest_ref_uid: 'p2' },
    { ...price('p2', { plan: 'Practice', amount: '89' }), terms: terms({ pricing_unit: 'per_account' }), reason: 'terms_differ', differs_on: ['pricing_unit'], nearest_ref_uid: 'p1' },
  ] },
  withheld: { prices: 1, willingness_to_pay: 0 },
  willingness_to_pay: { state: 'read', listed: [{ ref_uid: 'w1', ref_kind: 'validate_demand_signal', kind: 'would_pay', status: 'to_confirm',
    amount_cents: 4900, currency: 'EUR', period: 'month', date: '2026-10-21', is_current: true }],
  omitted: { no_amount: 0, no_period: 0 }, withheld: { count: 0, refs: [] }, not_read: { count: 0, refs: [] } },
});
const refs = [
  { uid: 'ref-an', kind: 'competitor_analysis', state: 'ok', source_label: 'Dental scheduling competitors', pinned: { analysis_id: 'an1', saved_at: '2026-10-28T09:00:00Z' } },
  { uid: 'ref-other', kind: 'competitor_analysis', state: 'refused' },
  { uid: 'ref-obs', kind: 'market_observation', state: 'ok', source_label: 'Practice census' },
];
const proposals = { analysis_id: 'an1', project_id: 7, saved: false, proposals: [{ candidate_id: 'c1', competitor_name: 'Rival Scheduling', competitor_domain: 'rival.example',
  hints: [{ hint_text: 'Starter from €49/mo per practice' }], pages: [{ url: 'https://rival.example/pricing', kind: 'pricing', title: 'pricing page', fetched_at: '2026-11-03T10:00:00Z' }] }] };

async function mount(t, options = {}) {
  const calls = { save: [], add: [], link: [], comparison: 0, alt: [] };
  t.mock.method(researchStudyAlternativesApi, 'comparison', async () => { calls.comparison += 1; return options.comparison ? options.comparison(calls.comparison) : comparison(); });
  t.mock.method(researchStudyAlternativesApi, 'link', async (...a) => { calls.link.push(a); return {}; });
  t.mock.method(researchStudyAlternativesApi, 'add', async (...a) => { calls.alt.push(a); return {}; });
  t.mock.method(researchStudyRefsApi, 'list', async () => ({ refs: options.refs ?? refs, total: (options.refs ?? refs).length }));
  t.mock.method(researchStudyRefsApi, 'add', async (...a) => { calls.add.push(a); return { ref: { uid: 'ref-new-price' } }; });
  t.mock.method(competitorPricesApi, 'proposals', async () => proposals);
  t.mock.method(competitorPricesApi, 'save', async (body) => { calls.save.push(body); return { price: { uid: 'f'.repeat(32) } }; });
  const ui = await mountContracts(React.createElement(CompetitionAndPricing, { projectUid: 'study-id', archived: false,
    data: { segments: [], venture: { state: 'readable', id: 7, name: 'Venture' } }, ...options.props }));
  t.after(() => ui.unmount());
  await ui.flush(); await ui.flush();
  const block = (id) => ui.nodes().find((n) => ui.props(n)?.['data-testid'] === id);
  const all = (id) => ui.nodes().filter((n) => ui.props(n)?.['data-testid'] === id);
  const button = (label) => ui.nodes().find((n) => n.tagName === 'BUTTON' && txt(n).trim() === label);
  return { ui, calls, block, all, button };
}

test('a competitor and a status-quo alternative appear under their kinds; a field with no evidence reads Unsupported', async (t) => {
  const { block } = await mount(t);
  const alts = txt(block('alternatives'));
  assert.ok(alts.indexOf('Direct competitor · 1') < alts.indexOf('Status quo · 1'));
  const rival = txt(block('alternative-alt-a'));
  assert.match(rival, /Solo practices.*Practice census/s, 'a supported field shows its evidence');
  assert.match(rival, /Online sign-up.*Unsupported.*no linked evidence/s, 'a value with no link is Unsupported, never left as if supported');
  // A field with no value and no evidence reads Unsupported, with nothing recorded, never blank.
  const diary = txt(block('alternative-alt-b'));
  assert.equal((diary.match(/Unsupported/g) ?? []).length, 7);
  assert.equal((diary.match(/nothing recorded and no linked evidence/g) ?? []).length, 7);
});

test('two prices with different units stand apart with region, capture date, source and the Worker’s reason; nothing is totalled', async (t) => {
  const { block, all } = await mount(t);
  const prices = txt(block('prices'));
  assert.equal(all('price-line').length, 0, 'no line: the units differ');
  const alone = block('price-not-comparable');
  assert.equal(all('price-row').length, 2);
  for (const expected of ['EUR 49', 'EUR 89', 'Europe · captured 2026-11-03 · Official page', 'per seat', 'per account',
    'It differs from the nearest other price on unit.']) assert.ok(txt(alone).includes(expected), expected);
  assert.doesNotMatch(prices, /EUR 138|EUR 40|total|average|difference|sum/i, 'no figure combines the two prices');
  // A withdrawn price says so and shows no amount.
  const withdrawn = txt(block('price-withdrawn'));
  assert.match(withdrawn, /Withdrawn: “Dealer list was for another region\.”/);
  assert.doesNotMatch(withdrawn, /EUR|USD|\d+\.\d|\b49\b/);
});

test('a withheld price is a count and nothing else; a Would pay record with no link is not placed beside a price', async (t) => {
  const { block } = await mount(t);
  const withheld = txt(block('withheld'));
  assert.match(withheld, /1 price withheld/);
  assert.doesNotMatch(withheld, /EUR|Rival|Starter|Booking/);
  const wtp = txt(block('would-pay'));
  assert.match(wtp, /Would pay.*EUR 49 · month.*to confirm · 2026-10-21.*Not linked to an alternative/s);
  assert.doesNotMatch(wtp, /Beside/);
  assert.doesNotMatch(txt(block('prices')), /Would pay|to confirm/);
});

test('a hint is a proposal: Save stays off until every term and the source confirmation are given; nothing is prefilled', async (t) => {
  const { ui, calls, block, all, button } = await mount(t);
  const proposalsText = txt(block('proposals'));
  assert.match(proposalsText, /Pricing hint · raw text · a proposal, not a price.*Starter from €49\/mo per practice/s);
  assert.match(proposalsText, /This analysis is not on your list\./, 'another member’s analysis names nothing');
  assert.equal(all('price-row').length, 2, 'the hint adds no price row');
  await ui.click('Add a price from this hint…');
  assert.equal(ui.props(button('Save price')).disabled, true);
  for (const label of ['Product', 'Plan', 'Amount', 'Currency', 'Capture date', 'Source link']) {
    const input = ui.nodes().find((n) => n.tagName === 'LABEL' && txt(n).trim().startsWith(label))?.childNodes.find((n) => ['INPUT', 'SELECT'].includes(n.tagName));
    assert.equal(ui.props(input).value, '', `${label} is not prefilled from the hint`);
  }
  for (const [label, value] of [['Product', 'Booking'], ['Plan', 'Starter'], ['Charge type', 'subscription'], ['Amount', '49'], ['Currency', 'eur'],
    ['Pricing unit', 'per_seat'], ['Billing period', 'monthly'], ['Region', 'europe'], ['Capture date', '2026-11-03'],
    ['Source kind', 'official_page'], ['Source link', 'https://rival.example/pricing']]) await ui.fill(label, value);
  const tick = ui.nodes().find((n) => n.tagName === 'INPUT' && ui.props(n)?.type === 'checkbox');
  await act(async () => ui.props(tick).onChange({ target: { checked: true } }));
  assert.equal(ui.props(button('Save price')).disabled, true, 'the source confirmed, one term (the contract term) still missing');
  assert.match(txt(block('price-missing')), /Save is off until you give: contract term\./);
  await ui.fill('Contract term', 'not_stated');
  await act(async () => ui.props(tick).onChange({ target: { checked: false } }));
  assert.equal(ui.props(button('Save price')).disabled, true, 'every term given, the source confirmation missing');
  assert.match(txt(block('price-missing')), /source use confirmed/);
  await act(async () => ui.props(tick).onChange({ target: { checked: true } }));
  assert.equal(ui.props(button('Save price')).disabled, false);
  await ui.click('Save price');
  assert.deepEqual(calls.save, [{ analysis_id: 'an1', candidate_id: 'c1', hint_text: 'Starter from €49/mo per practice', product: 'Booking', plan: 'Starter',
    charge_type: 'subscription', amount: '49', currency: 'EUR', pricing_unit: 'per_seat', billing_period: 'monthly', contract_term: 'not_stated',
    region: 'europe', captured_on: '2026-11-03', source_kind: 'official_page', source_url: 'https://rival.example/pricing', source_use_confirmed: true }]);
  // Saved is not compared: it reaches the comparison only as a study reference linked to an alternative.
  await ui.fill('Link it to', 'alt-a');
  await ui.click('Add to the study and link');
  assert.deepEqual(calls.add, [['study-id', { kind: 'price_observation', topic: 'pricing', source_key: 'f'.repeat(32) }]]);
  assert.deepEqual(calls.link, [['study-id', 'alt-a', { field: 'price', ref_uid: 'ref-new-price' }]]);
});

test('a failed read is Unavailable with Retry, never an empty list', async (t) => {
  const failing = await mount(t, { comparison: (n) => { if (n === 1) throw Object.assign(new Error('Worker down'), { status: 503 }); return comparison(); } });
  assert.match(failing.ui.text(), /Unavailable/);
  assert.equal(failing.block('alternatives'), undefined);
  assert.doesNotMatch(failing.ui.text(), /No alternative is recorded/);
  await failing.ui.click('Retry');
  await failing.ui.flush();
  assert.match(txt(failing.block('alternatives')), /Rival Scheduling/);
});

test('an archived study offers no write', async (t) => {
  const archived = await mount(t, { props: { archived: true } });
  for (const label of ['Add an alternative', 'Add a price from this hint…', 'Link']) assert.equal(archived.button(label), undefined, label);
  assert.match(archived.ui.text(), /read-only/);
});

test('words: stated amounts are never rounded; reasons name the terms; a usage price needs its unit', () => {
  assert.equal(statedAmount('49', 'EUR'), 'EUR 49');
  assert.equal(statedAmount('0', 'EUR'), 'EUR 0', '0 is a stated free price');
  assert.equal(statedAmount('0.0004', 'USD'), 'USD 0.0004');
  assert.equal(statedAmount(null, 'USD'), null);
  assert.equal(termsWords(terms({ contract_term: 'not_stated' })), 'Subscription · per seat · monthly · contract term not stated · EUR');
  assert.equal(termsWords(terms({ charge_type: 'usage', unit_quantity: '1000', unit_label: 'calls' })), 'Usage · per 1000 calls · monthly · no commitment · EUR');
  assert.equal(reasonWords({ reason: 'term_not_stated', differs_on: ['billing_period', 'contract_term'] }),
    'The source did not state its billing period and contract term, so it matches no other price.');
  assert.equal(reasonWords({ reason: 'no_other_price', differs_on: [] }), 'No other price is on the same terms.');
  const full = { product: 'P', plan: 'S', charge_type: 'usage', amount: '1', currency: 'USD', pricing_unit: 'per_use', unit_quantity: '', unit_label: '',
    billing_period: 'per_use', contract_term: 'not_stated', region: 'global', captured_on: '2026-11-01', source_kind: 'filing', source_url: 'https://x.example',
    source_use_confirmed: true, source_share_confirmed: false };
  assert.deepEqual(priceMissing(full), ['unit_quantity', 'unit_label']);
  assert.deepEqual(priceMissing({ ...full, charge_type: 'quote', amount: '' }), [], 'a quote may state no amount');
  assert.deepEqual(priceMissing({ ...full, charge_type: 'subscription', source_kind: 'permitted_quotation', source_url: '' }), ['source_share_confirmed']);
});
