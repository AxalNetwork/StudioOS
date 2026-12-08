// D5075 part 3 (#5075) — the last five Raise tables on a phone, as cards in the pattern of #8370 and #8865
// (owner, 2026-12-04): Use of funds' Milestones, Hires and recorded round sizes; the Cap table's By class,
// option-pool grants, and a scenario's Before and after and exit waterfall. On a phone each row is a card,
// its first column the title and every other column a dt/dd pair in the table's order, so a screen reader
// hears each label before its value; the table stays behind View table. Off a phone the table is drawn
// alone, unchanged. Every name and figure here is invented.
//
// Run with:
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/raise_phone_cards_5075.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { mountContracts } from './_contracts_dom.mjs';
import { PhoneCardList, PhoneTableSwitch } from '../src/ui/phone/PhoneCardList.jsx';
import { HireCards, MilestoneCards } from '../src/pages/raise/useoffunds/UseOfFundsTool.jsx';
import { WhereUsedDialog } from '../src/pages/raise/useoffunds/UseOfFundsParts.jsx';
import { CompareCards } from '../src/pages/raise/useoffunds/ScenariosForecast.jsx';
import { ClassCards } from '../src/pages/raise/captable/CapTableOverview.jsx';
import { GrantCards } from '../src/pages/raise/captable/OptionPoolTab.jsx';
import { ScenarioResultCards, WaterfallCards } from '../src/pages/raise/captable/ScenariosPages.jsx';

const h = React.createElement;
const LONG = 'Example Very Long Investor Name Holdings International Opportunities Fund IV LP';
const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const byTest = (m, id) => m.nodes().filter((x) => m.props(x)?.['data-testid'] === id);

/** Every dt and dd under a card, in document order, as [tag, text]. */
function readingOrder(card) {
  const out = [];
  const walk = (n) => { if (n.tagName === 'DT' || n.tagName === 'DD') out.push([n.tagName, textOf(n).trim()]); (n.childNodes || []).forEach(walk); };
  walk(card);
  return out;
}

/** A label is always followed by its own value: DT, DD, DT, DD … with the terms in the given order. */
function assertPairs(card, terms) {
  const seq = readingOrder(card);
  assert.deepEqual(seq.map(([t]) => t), terms.flatMap(() => ['DT', 'DD']), 'each label is read just before its value');
  assert.deepEqual(seq.filter(([t]) => t === 'DT').map(([, x]) => x), terms, 'the labels in the table\'s column order');
  return Object.fromEntries(terms.map((t, i) => [t, seq[i * 2 + 1][1]]));
}

/**
 * The 390px check a fake DOM can make: nothing drawn on a phone sets a minimum width wider than the
 * 358px a 390 screen leaves inside its 16px gutters, nothing scrolls sideways outside an opened table,
 * and every card title and value may break anywhere rather than widen the page.
 */
function assertFits390(m) {
  for (const n of m.nodes()) {
    const cls = String(m.props(n)?.className || '');
    for (const [, px] of cls.matchAll(/min-w-\[(\d+)px\]/g)) assert.ok(Number(px) <= 358, `min-w-[${px}px] is wider than a 390 screen: ${cls}`);
    assert.ok(!/\boverflow-x-auto\b/.test(cls), `a sideways scroller is drawn on the phone: ${cls}`);
  }
  for (const n of m.nodes()) {
    const id = String(m.props(n)?.['data-testid'] || '');
    if (id.endsWith('-card-title') || n.tagName === 'DD') assert.match(String(m.props(n).className), /\[overflow-wrap:anywhere\]/, `${id || 'a value'} may wrap`);
  }
}

async function withPhone(phone, fn) {
  const previous = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: phone, addEventListener() {}, removeEventListener() {} });
  try { return await fn(); } finally { globalThis.matchMedia = previous; }
}

test('the card list: the first column is the title, the rest dt/dd pairs in order; a missing column is left out', async () => {
  // Mutations checked: dd before dt → the pair order fails; null kept as a line → the term list fails.
  const m = await mountContracts(h(PhoneCardList, { label: 'Rows', testId: 'x', cards: [
    { key: 1, title: LONG, lines: [['A', '1'], ['B', null], ['C', '3', { mono: true }]] },
  ] }), '/x');
  try {
    const list = byTest(m, 'x')[0];
    assert.equal(list.tagName, 'UL');
    assert.equal(m.props(list)['aria-label'], 'Rows');
    const card = byTest(m, 'x-card')[0];
    assert.equal(card.tagName, 'LI');
    assert.equal(textOf(byTest(m, 'x-card-title')[0]), LONG);
    assert.deepEqual(assertPairs(card, ['A', 'C']), { A: '1', C: '3' });
    assertFits390(m);
  } finally { await m.unmount(); }
});

test('the switch: on a phone the cards, then View table (aria-expanded, aria-controls) opening the table; elsewhere the table alone', async () => {
  // Mutations checked: aria-expanded left false → the open assert fails; the table drawn closed → it is found first;
  // the phone flag ignored → the desktop render has a View table.
  const table = h('table', { 'data-testid': 't' });
  const cards = h('ul', { 'data-testid': 'c' });
  let m = await mountContracts(h(PhoneTableSwitch, { phone: true, testId: 's', cards }, table), '/x');
  try {
    assert.equal(byTest(m, 'c').length, 1);
    assert.equal(byTest(m, 't').length, 0, 'no table first on a phone');
    const btn = byTest(m, 's-view-table')[0];
    assert.equal(btn.tagName, 'BUTTON');
    assert.equal(m.props(btn)['aria-expanded'], false);
    assert.equal(m.props(btn)['aria-controls'], 's-table-box');
    assert.match(String(m.props(btn).className), /min-h-\[44px\]/);
    await m.click('View table');
    assert.equal(m.props(byTest(m, 's-view-table')[0])['aria-expanded'], true);
    const box = m.nodes().find((n) => m.props(n)?.id === 's-table-box');
    assert.ok(box && byTest(m, 't').length === 1, 'the table opens in the box View table controls');
    await m.click('Hide table');
    assert.equal(byTest(m, 't').length, 0);
  } finally { await m.unmount(); }
  m = await mountContracts(h(PhoneTableSwitch, { phone: false, testId: 's', cards }, table), '/x');
  try {
    assert.equal(byTest(m, 't').length, 1);
    assert.equal(byTest(m, 'c').length + byTest(m, 's-view-table').length, 0, 'desktop is the table, unchanged');
  } finally { await m.unmount(); }
});

test('Use of funds: Milestones and Hires as cards, in the tables\' order, Not recorded as a word, Edit 44px', async () => {
  // Mutations checked: Cost read before By → the term order fails; a missing date drawn as "" → Not recorded is not read;
  // the A month column dropped → the hire term list fails; Edit drawn for a reader who cannot write → the count fails.
  const base = { currency: 'usd' };
  const ms = [
    { id: 1, label: LONG, category_key: 'product', due_on: '2027-04', cost_cents: 98765432109876, source: 'Typed' },
    { id: 2, label: 'EU entity', category_key: 'operations', due_on: null, cost_cents: null, source: 'Typed' },
  ];
  const states = new Map([['1', 'Funded']]);
  let m = await mountContracts(h(MilestoneCards, { ms, states, base, canWrite: true, onEdit() {} }), '/x');
  try {
    const cards = byTest(m, 'uof-ms-cards-card');
    assert.equal(cards.length, 2);
    assert.equal(m.props(byTest(m, 'uof-ms-cards')[0])['aria-label'], 'Milestones');
    const first = assertPairs(cards[0], ['Section', 'By', 'Cost', 'State', 'Source']);
    assert.equal(first.Section, 'Product');
    assert.equal(first.By, '2027-04');
    assert.equal(first.Cost, '$987,654,321,098.76');
    assert.equal(first.State, '✓ Funded');
    const second = assertPairs(cards[1], ['Section', 'By', 'Cost', 'State', 'Source']);
    assert.match(second.By, /Not recorded/);
    assert.equal(second.Cost, '○ Not costed');
    assert.equal(byTest(m, 'uof-ms-card-edit').length, 2);
    assertFits390(m);
  } finally { await m.unmount(); }
  m = await mountContracts(h(MilestoneCards, { ms, states, base, canWrite: false, onEdit() {} }), '/x');
  try { assert.equal(byTest(m, 'uof-ms-card-edit').length, 0, 'no Edit for a reader who cannot write'); } finally { await m.unmount(); }
  const hires = [
    { id: 7, role: 'Founding engineer', category_key: 'product', start_month: '2027-01', annual_cents: 18000000, currency: 'usd' },
    { id: 8, role: null, category_key: 'nowhere', start_month: null, annual_cents: null, currency: 'usd' },
  ];
  m = await mountContracts(h(HireCards, { hires, sheetTo: (k) => `/raise/use-of-funds/s/${k}`, canWrite: true, onEdit() {} }), '/x');
  try {
    const cards = byTest(m, 'uof-hire-cards-card');
    const a = assertPairs(cards[0], ['Section', 'From', 'Cost a year', 'A month']);
    assert.deepEqual(a, { Section: 'Product', From: '2027-01', 'Cost a year': '$180,000', 'A month': '$15,000' });
    const b = assertPairs(cards[1], ['Section', 'From', 'Cost a year', 'A month']);
    for (const k of ['Section', 'From', 'Cost a year', 'A month']) assert.match(b[k], /Not recorded/, `${k} reads Not recorded, never 0`);
    assert.equal(textOf(byTest(m, 'uof-hire-cards-card-title')[1]), 'Not recorded');
    assert.equal(byTest(m, 'uof-hire-card-edit').length, 2);
    assertFits390(m);
  } finally { await m.unmount(); }
});

test('Use of funds: the recorded round sizes in Where this plan is used are cards on a phone, the table behind View table', async () => {
  // Mutations checked: the sheet ignoring the phone → uof-round-table is drawn first; the chosen mark dropped → its words are missing.
  const plan = { viewer: { kind: 'founder', can_write: false }, capabilities: {}, round: {
    chosen: { ref: 'round_calls:3' }, disagreements: [],
    candidates: [
      { ref: 'round_calls:3', kind: 'round_call', name: 'Seed', value: 150000000, currency: 'usd', source: 'Document' },
      { ref: 'plan:9', kind: 'plan', value: null, reason: 'No raise is set on this plan.', source: 'Typed' },
    ] } };
  await withPhone(true, async () => {
    const m = await mountContracts(h(WhereUsedDialog, { plan, rows: [], onClose() {}, onRound() {} }), '/x');
    try {
      assert.equal(byTest(m, 'uof-round-table').length, 0, 'no table first on a phone');
      const cards = byTest(m, 'uof-round-cards-card');
      assert.equal(cards.length, 2);
      assert.match(textOf(byTest(m, 'uof-round-cards-card-title')[0]), /^Round call Seed· used by this plan$/);
      const a = assertPairs(cards[0], ['Raise', 'Kind']);
      assert.equal(a.Raise, '$1,500,000');
      assert.match(assertPairs(cards[1], ['Raise', 'Kind']).Raise, /Not recorded/);
      await m.click('View table');
      assert.equal(byTest(m, 'uof-round-table').length, 1);
    } finally { await m.unmount(); }
  });
  await withPhone(false, async () => {
    const m = await mountContracts(h(WhereUsedDialog, { plan, rows: [], onClose() {}, onRound() {} }), '/x');
    try {
      assert.equal(byTest(m, 'uof-round-table').length, 1);
      assert.equal(byTest(m, 'uof-round-cards').length, 0);
    } finally { await m.unmount(); }
  });
});

test('Use of funds: Scenarios compared is one card a column on a phone, Today (the record) first, every row a labelled line', async () => {
  // Mutations checked: Today dropped → the card count fails; a scenario reading Today's cell → its value fails;
  // the ◇ tag or a missing cell's reason dropped → its words are missing.
  const t = {
    cols: [{ id: 4, name: 'Seed · base' }, { id: 5, name: LONG }],
    rows: [
      { key: 'runway', label: 'Runway', today: { text: '11 months' }, cells: [{ text: '28 months' }, { text: 'Not recorded', missing: true, reason: 'The split does not total 100%.' }] },
      { key: 'raise', label: 'Raise', today: { text: '—' }, cells: [{ text: '$1,500,000', tag: '#6085 cap table not linked' }, { text: '$98,765,432,109' }] },
    ],
  };
  const m = await mountContracts(h(CompareCards, { t }), '/x');
  try {
    const cards = byTest(m, 'uof-compare-cards-card');
    assert.equal(cards.length, 3);
    assert.deepEqual(byTest(m, 'uof-compare-cards-card-title').map(textOf), ['Today · no raise', 'Seed · base', LONG]);
    assert.match(textOf(cards[0]), /Record/);
    assert.deepEqual(assertPairs(cards[0], ['Runway', 'Raise']), { Runway: '11 months', Raise: '—' });
    assert.deepEqual(assertPairs(cards[1], ['Runway', 'Raise']), { Runway: '28 months', Raise: '$1,500,000◇ #6085 cap table not linked' });
    assert.equal(assertPairs(cards[2], ['Runway', 'Raise']).Runway, 'Not recordedThe split does not total 100%.');
    assertFits390(m);
  } finally { await m.unmount(); }
});

test('Cap table: By class and the option-pool grants as cards in the tables\' order, with their footnotes', async () => {
  // Mutations checked: Holders dropped → the class term list fails; the foot left out → its test id is missing;
  // "! No document" drawn as an empty value → the Document assert fails; 83(b) drawn when the grant has none → the list fails.
  const classes = [
    { uid: 'c1', name: 'Series Seed Preferred', kind: 'preferred', authorized: '2,000,000', issued: '1,500,000', outstanding: '1,500,000', price: '$1.0000', preference: '1× non-participating', ratio: '1:1', holders: '3' },
    { uid: 'c2', name: 'Option pool', kind: 'option_pool', authorized: '1,000,000', issued: '—', outstanding: 'Not outstanding', price: '—', preference: '—', ratio: '—', holders: '0' },
  ];
  let m = await mountContracts(h(ClassCards, { rows: classes, foot: 'Classes come from the record.' }), '/x');
  try {
    const cards = byTest(m, 'captable-class-cards-card');
    assert.equal(cards.length, 2);
    const a = assertPairs(cards[0], ['Authorized', 'Issued', 'Outstanding', 'Price per share', 'Liquidation preference', 'Conversion ratio', 'Holders']);
    assert.equal(a['Liquidation preference'], '1× non-participating');
    assert.equal(textOf(byTest(m, 'captable-class-cards-foot')[0]), 'Classes come from the record.');
    assertFits390(m);
  } finally { await m.unmount(); }
  const grants = [
    { key: 'g1', holder: LONG, role: 'Employee', shares: '40,000', strike: '$0.1200', grantDate: '2026-03-01', vesting: '4 years, 1-year cliff', onGrant: true, vested: '10,000', vestedBasis: 'From the schedule', unvested: '30,000', election: '83(b) filed', exercise: null, document: 'Grant agreement' },
    { key: 'g2', holder: 'Advisor Two', role: 'Advisor', shares: '5,000', strike: '$0.1200', grantDate: '2026-05-01', vesting: '2 years monthly', onGrant: false, vested: '0', vestedBasis: null, unvested: '5,000', election: null, exercise: null, document: null },
  ];
  m = await mountContracts(h(GrantCards, { rows: grants, foot: 'Vested is counted to today.' }), '/x');
  try {
    const cards = byTest(m, 'captable-grant-cards-card');
    const a = assertPairs(cards[0], ['Role', 'Shares', 'Strike', 'Grant date', 'Vesting', 'Vested', 'Unvested', '83(b) or exercise', 'Document']);
    assert.equal(a.Vesting, '4 years, 1-year cliffOn the grant');
    assert.equal(a.Vested, '10,000From the schedule');
    assert.equal(textOf(byTest(m, 'captable-grant-cards-card-title')[0]), LONG);
    const b = assertPairs(cards[1], ['Role', 'Shares', 'Strike', 'Grant date', 'Vesting', 'Vested', 'Unvested', 'Document']);
    assert.equal(b.Document, '! No document');
    assert.ok(byTest(m, 'captable-grant-cards-foot').length === 1);
    assertFits390(m);
  } finally { await m.unmount(); }
});

test('Cap table scenarios: Before and after and the exit waterfall as cards, the start and after named as the table names them', async () => {
  // Mutations checked: the after column read as the change → the values fail; Payout dropped → the waterfall list fails.
  const rows = [
    { key: 'founders', group: true, label: 'Founders', before: '80.00%', note: null, after: '64.00%', change: '−16.00 pts' },
    { key: 'h-1', group: false, label: LONG, before: '0.00%', note: 'Not on record today', after: '12.50%', change: '+12.50 pts' },
  ];
  let m = await mountContracts(h(ScenarioResultCards, { rows, beforeWord: 'Today', afterWord: 'After Seed' }), '/x');
  try {
    const cards = byTest(m, 'captable-scenario-result-cards-card');
    assert.deepEqual(assertPairs(cards[0], ['Today', 'After Seed', 'Change']), { Today: '80.00%', 'After Seed': '64.00%', Change: '−16.00 pts' });
    assert.equal(assertPairs(cards[1], ['Today', 'After Seed', 'Change']).Today, '0.00%Not on record today');
    assertFits390(m);
  } finally { await m.unmount(); }
  m = await mountContracts(h(WaterfallCards, { rows: [{ holder: LONG, group: 'Investors', preference: '$1,500,000', takes: 'Converts to common', payout: '$9,876,543' }] }), '/x');
  try {
    const card = byTest(m, 'captable-waterfall-cards-card')[0];
    assert.deepEqual(assertPairs(card, ['Group', 'Preference', 'Takes the preference or converts', 'Payout']),
      { Group: 'Investors', Preference: '$1,500,000', 'Takes the preference or converts': 'Converts to common', Payout: '$9,876,543' });
    assertFits390(m);
  } finally { await m.unmount(); }
});

test('each of the eight tables is wrapped in the switch with the phone flag, so desktop keeps its table', () => {
  // Mutation checked: one table left bare → its pattern is missing.
  const src = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const uof = src('../src/pages/raise/useoffunds/UseOfFundsTool.jsx');
  assert.match(uof, /<PhoneTableSwitch phone=\{phone\} testId="uof-ms" cards=\{<MilestoneCards /);
  assert.match(uof, /<PhoneTableSwitch phone=\{phone\} testId="uof-hires" cards=\{<HireCards /);
  assert.match(src('../src/pages/raise/useoffunds/ScenariosForecast.jsx'), /<PhoneTableSwitch phone=\{phone\} testId="uof-compare" cards=\{<CompareCards /);
  assert.match(src('../src/pages/raise/useoffunds/UseOfFundsParts.jsx'), /<PhoneTableSwitch phone=\{phone\} testId="uof-round" cards=\{cards\}>/);
  assert.match(src('../src/pages/raise/captable/CapTableOverview.jsx'), /<PhoneTableSwitch phone=\{phone\} testId="captable-class" cards=\{<ClassCards /);
  assert.match(src('../src/pages/raise/captable/OptionPoolTab.jsx'), /<PhoneTableSwitch phone=\{phone\} testId="captable-grants" cards=\{<GrantCards /);
  const sc = src('../src/pages/raise/captable/ScenariosPages.jsx');
  assert.match(sc, /<PhoneTableSwitch phone=\{phone\} testId="captable-scenario-results" cards=\{resultCards\}>/);
  assert.match(sc, /<PhoneTableSwitch phone=\{phone\} testId="captable-waterfall" cards=\{<WaterfallCards /);
});
