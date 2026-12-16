/**
 * D6865 part 4 (#6865) — the remaining Grow › Feedback v2 canvas gaps, the page half:
 *   - GR-23: Who asked as a table (a card per person below 768px): name or No name recorded, company or No
 *     company, the record as "Audience · Status" or Not linked, the item count, and recurring revenue per
 *     currency or Not recorded (never 0); revenue per company; each roadmap item's column, item count and
 *     Open in Roadmap; the open items no roadmap item carries.
 *   - GR-26: each person's email or No email recorded; Write email ↗ on Due rows with an email (44px on a
 *     phone); "N of M told"; Choose all, over Due rows only.
 *   - GR-22: `?theme=` (the record view's Open theme) selects that theme on the Feedback tab.
 *   - Mark told's result names a nameless person "No name recorded"; the Inbox's Open item is 44px on a phone.
 * Every name, company, email and amount here is invented; emails use `.invalid`.
 *
 * Run with:  node --import ./frontend/test/_deck-loader.mjs --test frontend/test/feedback_gaps_6865_p4.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import { CloseTheLoop, WeightCard } from '../src/pages/cycles/FeedbackLoop.jsx';
import { askerRows, companyRevenue, loopRow, roadmapRows, toldCount, toldResult } from '../src/pages/cycles/feedbackLoopModel.js';
import FeedbackTab from '../src/pages/cycles/FeedbackTab.jsx';
import { MessageBubble } from '../src/pages/cycles/distribution/InboxTab.jsx';
import { adaptRecords } from '../src/pages/cycles/adapters/index.js';
import { mountContracts } from './_contracts_dom.mjs';

const markup = (el, url = '/grow/product-improvement?project_id=7') => renderToStaticMarkup(h(MemoryRouter, { initialEntries: [url] }, el));
const text = (el, url) => markup(el, url).replace(/<[^>]+>/g, ' ')
  .replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

const WEIGHT = {
  theme: '[Sample theme]', items: 6, by_status: { open: 2, planned: 1, shipped: 3 }, distinct_people: 3, not_named: 1,
  people: [
    { name: 'Avery Quill', email: 'avery@quill.invalid', company: 'Quill Yard', record: { uid: 'c1', audience: 'customer', status: 'active' }, items: 2,
      revenue: [{ currency: 'EUR', cents: 20000 }, { currency: 'USD', cents: 50000 }] },
    { name: null, email: null, company: 'Rook Co', record: null, items: 1, revenue: null },
    { name: 'Cy Tern', email: 'cy@tern.invalid', company: null, record: null, items: 1, revenue: null },
  ],
  revenue: { window_days: 60, since: '2026-10-10', by_currency: [{ currency: 'EUR', cents: 20000 }, { currency: 'USD', cents: 50000 }],
    companies_with_revenue: 1, companies_named: 2,
    by_company: [{ company: 'Quill Yard', amounts: [{ currency: 'EUR', cents: 20000 }, { currency: 'USD', cents: 50000 }] }],
    not_recorded: [{ name: 'Cy Tern', reason: 'No company named on their feedback' }] },
  roadmap_items: [
    { id: 1, label: 'Sample export v2', state: 'Next', items: 1, href: '/build/product-roadmap/1?project=7' },
    { id: 2, label: 'Sample export v1', state: 'Done', items: 2, href: '/build/product-roadmap/2?project=7' },
  ],
  open_not_on_roadmap: 2,
  loop: [
    { uid: 'g1', name: 'Avery Quill', email: 'avery@quill.invalid', company: 'Quill Yard', has_email: true, asked: true, status: 'shipped', state: 'due', reason: null,
      mailto: 'mailto:avery%40quill.invalid?subject=It%20shipped&body=Hi' },
    { uid: 'g2', name: 'Bo Lark', email: null, company: 'Lark Mill', has_email: false, asked: true, status: 'shipped', state: 'due', reason: null, mailto: null },
    { uid: 'g3', name: 'Cy Tern', email: 'cy@tern.invalid', company: null, has_email: true, asked: true, status: 'shipped', state: 'told', told_at: '2026-12-01T10:00:00Z', told_via: 'call', reason: null, mailto: null },
    { uid: 'g4', name: 'Di Rook', email: 'di@rook.invalid', company: 'Rook Co', has_email: true, asked: true, status: 'planned', state: 'cannot', reason: 'Not shipped yet', mailto: null },
    { uid: 'g7', name: 'Fi Moss', email: 'fi@moss.invalid', company: null, has_email: true, asked: false, status: 'shipped', state: 'cannot', reason: 'Did not ask to be told', mailto: null },
  ],
};

test('GR-23 Who asked: a row per person with record, items and revenue per currency, or the honest words; never 0', () => {
  assert.deepEqual(askerRows(WEIGHT).map((a) => [a.name, a.company, a.record, a.items, a.revenue]), [
    ['Avery Quill', 'Quill Yard', 'Customer · Active', 2, '€200 + $500'],
    ['No name recorded', 'Rook Co', 'Not linked', 1, 'Not recorded'],
    ['Cy Tern', 'No company', 'Not linked', 1, 'Not recorded'],
  ]);
  const html = markup(h(WeightCard, { w: WEIGHT }));
  const table = html.match(/<table[^>]*data-testid="feedback-who-asked"[\s\S]*?<\/table>/)?.[0] ?? '';
  assert.ok(table, 'the table is drawn');
  assert.match(table, /^<table class="hidden[^"]*md:table/, 'the table shows from 768px up only');
  const rows = [...table.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
  assert.deepEqual(rows, [
    'Person Customer record Items Recurring · last 60 days',
    'Avery Quill Quill Yard Customer · Active 2 €200 + $500',
    'No name recorded Rook Co Not linked 1 Not recorded',
    'Cy Tern No company Not linked 1 Not recorded',
  ]);
  assert.match(html, /<ul class="[^"]*md:hidden"[^>]*data-testid="feedback-who-asked-cards"/, 'below 768px each person is a card');
  const cards = (html.match(/data-testid="feedback-who-asked-cards"[\s\S]*?<\/ul>/)?.[0] ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(cards, /No name recorded Rook Co Customer record Not linked Items 1 Recurring · 60 days Not recorded/);
  assert.doesNotMatch(html.replace(/<[^>]+>/g, ' '), /\$0|€0|\b0\.00\b/, 'nothing is drawn as zero money');
});

test('GR-23: revenue per company, and each roadmap item with its column, count and Open in Roadmap', () => {
  assert.deepEqual(companyRevenue(WEIGHT.revenue), [{ company: 'Quill Yard', amount: '€200 + $500' }]);
  assert.deepEqual(companyRevenue({}), []);
  assert.deepEqual(roadmapRows(WEIGHT).map((r) => [r.label, r.state, r.items, r.href]), [
    ['Sample export v2', 'Next', 1, '/build/product-roadmap/1?project=7'], ['Sample export v1', 'Done', 2, '/build/product-roadmap/2?project=7'],
  ]);
  assert.equal(roadmapRows({ roadmap_items: [{ id: 3, label: 'X', href: 'https://elsewhere.invalid/' }] })[0].href, null, 'only a Build roadmap address is linked');
  assert.equal(roadmapRows({ roadmap_items: [{ id: 3, label: 'X' }] })[0].state, 'No column recorded');
  const html = markup(h(WeightCard, { w: WEIGHT }));
  const t = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(t, /Quill Yard €200 \+ \$500/);
  assert.match(t, /Sample export v2 Next 1 item Open in Roadmap ↗ Sample export v1 Done 2 items Open in Roadmap ↗/);
  assert.deepEqual([...html.matchAll(/href="(\/build\/product-roadmap\/[^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&')),
    ['/build/product-roadmap/1?project=7', '/build/product-roadmap/2?project=7']);
  assert.match(t, /2 open items · Not linked to a roadmap item/);
  const none = text(h(WeightCard, { w: { ...WEIGHT, roadmap_items: [], open_not_on_roadmap: 0 } }));
  assert.match(none, /Roadmap items it led to Not linked to a roadmap item/);
  assert.doesNotMatch(none, /0 open items/);
});

test('GR-26: each row shows the email or No email recorded; Write email ↗ only on a Due row with one, 44px on a phone; N of M told', () => {
  assert.equal(loopRow(WEIGHT.loop[0]).contact, 'avery@quill.invalid');
  assert.equal(loopRow(WEIGHT.loop[1]).contact, 'No email recorded');
  assert.equal(loopRow(WEIGHT.loop[0]).mailto, WEIGHT.loop[0].mailto);
  assert.equal(loopRow({ ...WEIGHT.loop[2], mailto: 'mailto:x@y.invalid' }).mailto, null, 'a told row has no draft');
  assert.equal(loopRow({ ...WEIGHT.loop[0], mailto: 'javascript:alert(1)' }).mailto, null, 'only a mailto: draft is drawn');
  assert.equal(toldCount(WEIGHT.loop), '1 of 4 told', 'M counts those who asked to be told; Fi Moss did not');
  const html = markup(h(CloseTheLoop, { rows: WEIGHT.loop, onMark: async () => ({}) }));
  const t = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(t, /Tell the people who asked · 1 of 4 told/);
  assert.match(t, /Avery Quill · Quill Yard avery@quill\.invalid Due Write email ↗/);
  assert.match(t, /Bo Lark · Lark Mill No email recorded Due/);
  const links = [...html.matchAll(/<a class="([^"]*)" href="([^"]*)" data-testid="feedback-loop-write-email">Write email ↗<\/a>/g)];
  assert.deepEqual(links.map((m) => m[2].replace(/&amp;/g, '&')), [WEIGHT.loop[0].mailto], 'one Write email, on the one Due row with an email');
  assert.match(links[0][1], /min-h-\[44px\][^"]*sm:min-h-0/);
});

test('GR-26: Choose all picks the Due rows only, and clears them again', async () => {
  const marked = [];
  const m = await mountContracts(h(CloseTheLoop, { rows: WEIGHT.loop, onMark: async (uids, via) => { marked.push([uids, via]); return { told: [], refused: [] }; } }), '/grow');
  try {
    const all = () => m.nodes().find((n) => n.tagName === 'INPUT' && m.props(n)?.['data-testid'] === 'feedback-choose-all');
    assert.ok(all(), 'Choose all is drawn when two or more rows are Due');
    assert.match(m.text(), /Choose all 2 due/);
    await act(async () => { m.props(all()).onChange(); });
    assert.equal(m.props(all()).checked, true);
    await m.click('Mark 2 told');
    await m.flush();
    assert.deepEqual(marked, [[['g1', 'g2'], 'email']], 'only the Due rows were chosen');
    await act(async () => { m.props(all()).onChange(); });
    await act(async () => { m.props(all()).onChange(); });
    assert.equal(m.props(all()).checked, false, 'a second press clears them');
  } finally { await m.unmount(); }
  const one = markup(h(CloseTheLoop, { rows: [WEIGHT.loop[0], WEIGHT.loop[2]], onMark: async () => ({}) }));
  assert.doesNotMatch(one, /feedback-choose-all/, 'one Due row needs no Choose all');
  assert.doesNotMatch(markup(h(CloseTheLoop, { rows: WEIGHT.loop })), /feedback-choose-all/, 'nothing to choose without Mark told');
});

test('Mark told names a nameless person "No name recorded", never "Someone"', () => {
  const lines = toldResult({ told: [{ uid: 'g9', name: null, no_email: true }], refused: [] });
  assert.equal(lines[1], 'No email recorded for No name recorded: tell them another way.');
  assert.doesNotMatch(lines.join(' '), /Someone/);
});

test("GR-22: the record view's Open theme (?theme=) selects that theme on the Feedback tab", () => {
  const rows = [
    { uid: 'f1', body: 'A sample export', source: 'customer', theme: 'Theme A', status: 'open', from_name: 'Avery Quill', contact: null, origin: 'typed', created_at: '2026-11-04 10:00:00' },
    { uid: 'f2', body: 'Another sample export', source: 'customer', theme: 'Theme A', status: 'open', from_name: 'Bo Lark', contact: null, origin: 'typed', created_at: '2026-11-05 10:00:00' },
    { uid: 'f3', body: 'Sign in with a key', source: 'customer', theme: 'Theme B', status: 'open', from_name: 'Cy Tern', contact: null, origin: 'typed', created_at: '2026-11-06 10:00:00' },
  ];
  const records = adaptRecords('grow', 'product-improvement', { cols: ['Feedback', 'Source', 'Theme', 'Roadmap item', 'Status'], rows });
  const data = { parts: { counts: { items: 3, open_items: 3, themes: 2, shipped_not_told: 0, period: 'all feedback' }, themes: [{ theme: 'Theme A', feedback: 2 }, { theme: 'Theme B', feedback: 1 }] } };
  const tab = h(FeedbackTab, { data, records, recordsStatus: 'ready', rowHref: (r) => `/grow/product-improvement/${r.recordId}?project_id=7`, projectId: 7, search: '?project_id=7', api: null });
  const current = (url) => (markup(tab, url).match(/aria-current="true"[^>]*>\s*<span[^>]*>([^<]+)</)?.[1] ?? '').trim();
  assert.equal(current('/grow/product-improvement?project_id=7'), 'Theme A', 'the top theme by default');
  assert.equal(current('/grow/product-improvement?project_id=7&theme=Theme%20B'), 'Theme B');
  assert.equal(current('/grow/product-improvement?project_id=7&theme=Gone'), 'Theme A', 'a theme that is not here is ignored');
});

test("the Inbox's Open item is a 44px target on a phone", () => {
  const html = markup(h(MessageBubble, { name: 'Avery Quill', message: { id: 'm1', direction: 'inbound', body: 'Sample words', feedback: { uid: 'f1', status: 'open' } },
    itemHref: (s) => `/grow/product-improvement/${s.uid}?project_id=7` }));
  const link = html.match(/<a [^>]*>Open item<\/a>/)?.[0] ?? '';
  assert.ok(link, 'Open item is drawn');
  assert.match(link, /min-h-\[44px\][^"]*sm:min-h-0/);
});

// 11 Dec follow-up (#10153 tasks 15, 16, 17, 25, 26). Invented data only.
test('GR-23: a recorded zero is drawn as zero; no record is Not recorded; currencies are never converted or added', () => {
  const w = { ...WEIGHT, people: [
    { name: 'Zed Null', company: 'Zero Co', record: null, items: 1, revenue: [{ currency: 'USD', cents: 0 }] },
    { name: 'Una Kept', company: 'Kept Co', record: null, items: 1, revenue: null },
    { name: 'Tri Cur', company: 'Tri Co', record: null, items: 1, revenue: [{ currency: 'GBP', cents: 1000 }, { currency: 'EUR', cents: 2000 }, { currency: 'USD', cents: 3000 }] },
  ] };
  const rows = askerRows(w);
  assert.deepEqual(rows.map((r) => [r.revenue, r.recorded]), [['$0', true], ['Not recorded', false], ['£10 + €20 + $30', true]]);
  assert.doesNotMatch(rows[2].revenue, /≈|total|=/i, 'three currencies stay apart, with no converted total');
  assert.deepEqual(companyRevenue({ by_company: [{ company: 'Zero Co', amounts: [{ currency: 'USD', cents: 0 }] }, { company: 'None Co', amounts: [] }] }),
    [{ company: 'Zero Co', amount: '$0' }, { company: 'None Co', amount: 'Not recorded' }]);
});

test('GR-23: the card (below 768px) and the table row (768px and up) carry the same fields for each person', () => {
  const html = markup(h(WeightCard, { w: WEIGHT }));
  const table = html.match(/data-testid="feedback-who-asked"[\s\S]*?<\/table>/)?.[0] ?? '';
  const cards = html.match(/data-testid="feedback-who-asked-cards"[\s\S]*?<\/ul>/)?.[0] ?? '';
  assert.match(html, /<table class="hidden[^"]*\bmd:table\b/, 'the table starts at md, 768px');
  assert.match(html, /<ul class="[^"]*\bmd:hidden\b[^"]*"[^>]*data-testid="feedback-who-asked-cards"/, 'the cards stop at md, 767px and below');
  const flat = (s) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  for (const a of askerRows(WEIGHT)) {
    for (const v of [a.name, a.company, a.record, String(a.items), a.revenue]) {
      assert.ok(flat(table).includes(v), `table has ${v}`);
      assert.ok(flat(cards).includes(v), `card has ${v}`);
    }
  }
  assert.equal([...cards.matchAll(/<li/g)].length, WEIGHT.people.length, 'one card per person');
});

test('GR-26: after one told and one refused, the result names both, and the count moves by one', async () => {
  const out = { told: [{ uid: 'g1', name: 'Avery Quill' }], refused: [{ uid: 'g2', name: 'Bo Lark', reason: 'It is not due any more' }], told_via: 'email' };
  let calls = 0;
  const m = await mountContracts(h(CloseTheLoop, { rows: WEIGHT.loop, onMark: async () => { calls += 1; return out; } }), '/grow');
  try {
    await act(async () => { m.props(m.nodes().find((n) => m.props(n)?.['data-testid'] === 'feedback-choose-all')).onChange(); });
    await m.click('Mark 2 told');
    await m.flush();
    assert.equal(calls, 1);
    const t = m.text();
    assert.match(t, /Marked 1 person told \(email\)\./);
    assert.match(t, /Bo Lark: It is not due any more\./);
  } finally { await m.unmount(); }
  const after = WEIGHT.loop.map((r) => (r.uid === 'g1' ? { ...r, state: 'told', told_at: '2026-12-11T09:00:00Z', told_via: 'email', mailto: null } : r));
  assert.equal(toldCount(WEIGHT.loop), '1 of 4 told');
  assert.equal(toldCount(after), '2 of 4 told', 'the refused row stays Due');
  assert.match(text(h(CloseTheLoop, { rows: after, onMark: async () => ({}) })), /Tell the people who asked · 2 of 4 told/);
});

test('Mark told: a nameless refused row reads No name recorded; only an item that was not found reads An item', () => {
  const lines = toldResult({ told: [], refused: [{ uid: 'g9', name: null, reason: 'It is not due any more' }, { uid: 'zz', name: null, reason: 'Not found' }] });
  assert.deepEqual(lines.slice(1), ['No name recorded: It is not due any more.', 'An item: Not found.']);
  assert.doesNotMatch(lines.join(' '), /Someone/);
});
