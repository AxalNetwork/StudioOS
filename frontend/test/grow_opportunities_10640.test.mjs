/** D10640 part 7 (#10640): the customer pipeline list, its totals, adding, and importing a file (COR-01, COR-09, COR-19). Synthetic customers. */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { mountContracts } from './_contracts_dom.mjs';
import GrowOpportunities from '../src/pages/founder/GrowOpportunities.jsx';
import { day, guessColumns, IMPORT_CHUNK, importRowsOf, importSentence, readFile, rowOf, runImport, totalsOf } from '../src/pages/founder/growOpportunitiesModel.js';

const money = (over) => ({ currency: 'usd', invoiced_cents: 0, paid_cents: 0, refunded_cents: 0, collected_cents: 0, late_cents: 0, on_hold_cents: 0, ...over });
const SCOPE = { state: 'none', version: null, on: null, waiting_version: null, price_cents: null, currency: null, price_reason: null };
const DELIVERY = { state: 'not_started', total: 0, sent: 0, accepted: 0, disputed: 0, on: null };
const CASH = { state: 'not_invoiced', reason: null, on: null, invoices: 0, late: 0, on_hold: 0, totals: [] };
const RENEWAL = { state: 'not_due', on: null, due_on: null, reason: null, seq: 0, recurring: null, recurring_reason: null };
const item = (uid, { scope, deliverables, collection, renewal, ...over } = {}) => ({
  uid, name: uid, stage: 'qualified', owner: { user_id: 1, name: 'Ada Founder' }, next_action: 'Call', next_action_on: '2026-12-22', next_action_reason: null, buyer_criterion: 'Cut planning time', lost_on: null, ...over,
  scope: { ...SCOPE, ...scope }, deliverables: { ...DELIVERY, ...deliverables }, collection: { ...CASH, ...collection }, renewal: { ...RENEWAL, ...renewal },
});
const signed = (cents, currency = 'usd') => ({ state: 'signed', version: 2, on: '2026-12-02', price_cents: cents, currency });
const DENIED = { collection: { state: 'denied', reason: 'Not part of what you do.', late: null, totals: null }, renewal: { state: 'denied', reason: 'Not part of what you do.' } };
const words = (cell) => [...(cell.chips || (cell.chip ? [cell.chip] : [])).map((c) => c.word), cell.text, cell.note, cell.on].filter(Boolean).join(' | ');
const tiles = (items) => Object.fromEntries(totalsOf(items).map((t) => [t.key, [t.value, t.note]]));

test('each dated state says its own word, and a date is the day that was recorded', () => {
  const cell = (over, key) => words(rowOf(item('a', over))[key]);
  for (const [over, want] of [
    [{}, 'No proposal'], [{ scope: { state: 'sent', version: 1, on: '2026-12-14' } }, 'Sent v1 | 14 Dec 2026'], [{ scope: signed(1) }, 'Signed v2 | 2 Dec 2026'],
    [{ scope: { ...signed(1), waiting_version: 3 } }, 'Signed v2 | v3 sent, not signed | 2 Dec 2026'], [{ scope: { state: 'withdrawn', version: 1, on: '2026-11-20' } }, 'Withdrawn | 20 Nov 2026'],
  ]) assert.equal(cell(over, 'scope'), want);
  for (const [deliverables, want] of [
    [{}, 'Not started'], [{ state: 'not_sent', total: 3 }, '0 of 3 sent'], [{ state: 'in_progress', total: 3, sent: 2, on: '2026-12-12' }, '2 of 3 sent | 12 Dec 2026'],
    [{ state: 'disputed', total: 3, sent: 2, disputed: 1 }, '2 of 3 sent | 1 disputed'], [{ state: 'accepted', total: 3, sent: 3, accepted: 3 }, '3 of 3 accepted'],
  ]) assert.equal(cell({ deliverables }, 'deliverables'), want);
  for (const [collection, want] of [
    [{}, 'Not invoiced'], [{ state: 'late', late: 1, totals: [money({ late_cents: 500_000, collected_cents: 200_000 })], on: '2026-12-17' }, 'Late $5,000 | $2,000 collected | 17 Dec 2026'],
    [{ state: 'late', late: 1, on_hold: 1, totals: [money({ late_cents: 100, on_hold_cents: 200 })] }, 'Late $1 | On hold $2 | Nothing collected yet'],
    [{ state: 'on_hold', on_hold: 1, totals: [money({ on_hold_cents: 150 })] }, 'On hold $1.50 | Nothing collected yet'], [{ state: 'open', totals: [money()] }, 'Invoiced, not yet due | Nothing collected yet'],
    [{ state: 'paid', totals: [money({ collected_cents: 800_000 }), money({ currency: 'eur', collected_cents: 100 })] }, 'Paid | $8,000 + €1 collected'], [DENIED.collection, 'Not shown to you | Not part of what you do.'],
  ]) assert.equal(cell({ collection }, 'collection'), want);
  for (const [renewal, want] of [
    [{}, 'Not due'], [{ state: 'not_recorded' }, 'Not recorded | No decision yet'], [{ state: 'later', due_on: '2027-01-15' }, 'Decide later | due 15 Jan 2027'], [{ state: 'due', due_on: '2026-12-01' }, 'Decision due | due 1 Dec 2026'],
    [{ state: 'renewed', due_on: '2027-12-01' }, 'Renewed | next due 1 Dec 2027'], [{ state: 'not_renewing', reason: 'Moved in-house', on: '2026-11-28' }, 'Not renewed | Moved in-house | 28 Nov 2026'], [DENIED.renewal, 'Not shown to you | Not part of what you do.'],
  ]) assert.equal(cell({ renewal }, 'renewal'), want);
  assert.equal(day('2026-12-01'), '1 Dec 2026'); assert.equal(day(null), null); assert.equal(day('soon'), null);
});

test('the next action, criterion and owner are never guessed', () => {
  const of = (over) => { const r = rowOf(item('a', over)); return [r.who, words(r.next), words(r.criterion)]; };
  assert.deepEqual(of({}), ['Qualified lead · Ada Founder', 'Call | 22 Dec 2026', 'Cut planning time']);
  assert.deepEqual(of({ stage: 'lead', owner: null, next_action: null, next_action_on: null, next_action_reason: 'Not recorded', buyer_criterion: null }), ['Lead · No owner', 'Not recorded', 'Not recorded | Not qualified until a criterion is recorded']);
  assert.deepEqual(of({ stage: 'lost', owner: { user_id: 2, name: null }, next_action: null, next_action_on: null, next_action_reason: 'No next action: lost', lost_on: '2026-11-28' }), ['Lost · Unnamed member', 'No next action: lost | 28 Nov 2026', 'Cut planning time']);
  assert.equal(of({ next_action: null, next_action_on: null, next_action_reason: 'Not part of what you do.' })[1], 'Not shown to you | Not part of what you do.');
  assert.equal(of({ stage: 'lost', buyer_criterion: null })[2], 'Not recorded', 'a lost customer is not waiting to be qualified');
  assert.equal(of({ next_action_on: null })[1], 'Call | No date recorded');
});

test('the totals keep scope apart from cash, currencies apart from each other, and hidden amounts apart from zero', () => {
  assert.deepEqual(tiles([item('a')]), { scope: ['0', '0 signed proposals · not cash'], collected: ['0', 'Recorded payments only'], late: ['0', 'No invoice is past due'], renewals: ['0', '0 past the date · 0 never recorded'] });
  const many = [
    item('Halden', { scope: signed(1_500_000), collection: { state: 'late', late: 1, totals: [money({ collected_cents: 200_000, late_cents: 500_000 })] }, renewal: { state: 'not_recorded' } }),
    item('Pell', { scope: signed(800_000), collection: { state: 'paid', totals: [money({ collected_cents: 800_000 })] }, renewal: { state: 'due' } }),
    item('Marrow', { scope: { state: 'sent', version: 1, price_cents: 999_900, currency: 'usd' } }), item('Rhin', { scope: signed(100_000, 'eur'), renewal: { state: 'renewed' } }),
  ];
  assert.deepEqual(tiles(many), { scope: ['€1,000 + $23,000', '3 signed proposals · not cash'], collected: ['$10,000', 'Recorded payments only'], late: ['$5,000', '1 invoice past due · Halden'], renewals: ['2', '1 past the date · 1 never recorded'] });
  assert.equal(tiles([item('a', { collection: { state: 'open', totals: [money(), money({ currency: 'eur', collected_cents: 100 })] } })]).collected[0], '€1', 'an untouched currency adds no $0');
  const hidden = item('Quiet', { ...DENIED, scope: { ...signed(null), currency: null, price_reason: 'Not part of what you do.' } });
  assert.deepEqual(tiles([...many, hidden]).collected, ['$10,000', 'Recorded payments only · 1 not shown to you']);
  assert.deepEqual(tiles([...many, hidden]).scope, ['€1,000 + $23,000', '4 signed proposals · not cash · 1 not shown to you']);
  for (const key of ['scope', 'collected', 'late', 'renewals']) assert.deepEqual(tiles([hidden])[key], [null, 'Not shown to you'], key);
});

test('a file’s columns are guessed once each, dates are read as written, and nothing is dropped', () => {
  assert.deepEqual(guessColumns(['Deal ID', 'Company name', 'Contact email', 'Contact', 'Next step', 'Next action date', 'Success criterion', 'Amount paid']), { external_id: 0, name: 1, contact_email: 2, contact_name: 3, next_action: 4, next_action_on: 5, buyer_criterion: 6 });
  assert.deepEqual(guessColumns(['Next action date']), { next_action_on: 0 }, 'one column feeds one field');
  assert.deepEqual(guessColumns(['Video', 'Paid']), {}, '"id" inside a word is not a source id');
  const f = readFile('Customer,Due\n"Halden, Freight",12/22/2026\n,2026-12-23\n');
  assert.deepEqual(importRowsOf(f.rows, f.columns), [{ name: 'Halden, Freight', next_action_on: '2026-12-22' }, { name: '', next_action_on: '2026-12-23' }]);
  assert.match(readFile('Customer\n').error, /no rows/);
});

test('a long file goes in order, 200 rows at a time, and a failed call says how far it got', async () => {
  const rows = Array.from({ length: IMPORT_CHUNK * 2 + 5 }, (_, i) => ({ name: `c${i}` })); const sizes = [], steps = [];
  const answer = (chunk, skip = null) => ({ read: chunk.length, created: chunk.length - 1, matched: skip ? 0 : 1, rows: chunk.map((_, i) => ({ row: i + 1, outcome: skip && i === 2 ? skip : 'created', reason: skip && i === 2 ? 'Why' : undefined })) });
  const done = await runImport(rows, async (chunk) => { sizes.push([chunk.length, chunk[0].name]); return answer(chunk, sizes.length === 2 ? 'conflict' : null); }, (n) => steps.push(n));
  assert.deepEqual(sizes, [[200, 'c0'], [200, 'c200'], [5, 'c400']]); assert.deepEqual(steps, [200, 400, 405]);
  assert.deepEqual(done.skipped, [{ line: 204, reason: 'Why' }]);
  assert.equal(importSentence(done), 'Import finished. 402 new, 2 merged into existing opportunities, 1 not imported. No messages sent.');
  let n = 0;
  const cut = await runImport(rows, async (chunk) => { n += 1; if (n === 2) throw new Error('Offline.'); return answer(chunk, 'refused'); });
  assert.equal(n, 2); assert.equal(cut.error, 'Offline.'); assert.equal(cut.skipped.length, 1);
  assert.equal(importSentence(cut), 'Import stopped after 200 of 405 rows. 199 new, 0 merged into existing opportunities, 1 not imported. No messages sent.');
});

async function mounted(respond, project = { id: 7, name: 'Kestrel' }) {
  const before = globalThis.fetch, calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const call = { url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null }; calls.push(call);
    const [body, status = 200] = await respond(call, calls.length);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  let show; const Page = () => { const [p, setP] = React.useState(project); show = setP; return React.createElement(GrowOpportunities, { project: p }); };
  const m = await mountContracts(React.createElement(Page), '/grow/customers?project_id=7', { id: 1, role: 'founder' });
  const settle = async () => { for (let i = 0; i < 4; i += 1) await m.flush(); };
  await settle();
  const press = async (label) => { await m.click(label); await settle(); };
  const act = async (fn) => { await React.act(async () => { await fn(); }); await settle(); };
  const submit = () => act(() => m.props(m.nodes().find((n) => n.tagName === 'FORM')).onSubmit({ preventDefault() {} }));
  return { ...m, calls, settle, press, act, submit, show: (p) => act(() => show(p)), done: async () => { await m.unmount(); globalThis.fetch = before; } };
}
const page = (items, over = {}) => ({ items, total: items.length, next_offset: null, can_write: true, members: [{ user_id: 4, name: 'Sam Ortega' }], ...over });

test('a failed first read is not an empty list, and a failed refresh keeps the figures with their time', async () => {
  let fail = true;
  const p = await mounted((c) => (c.method === 'POST' ? [{ uid: 'x', revision: 1 }, 201] : fail ? [{ detail: 'Opportunities could not be read. Try again.' }, 503] : [page([item('Halden')])]));
  try {
    assert.equal(p.text().split('could not be read').length - 1, 1, 'said once'); assert.doesNotMatch(p.text(), /No opportunities yet|Signed scope|Add opportunity/);
    fail = false; await p.press('Retry');
    assert.match(p.text(), /Opportunities · 1/); assert.match(p.text(), /Halden/);
    fail = true; await p.press('Add opportunity'); await p.fill('Customer', 'New'); await p.submit();
    assert.match(p.text(), /Read at \d\d:\d\d/); assert.match(p.text(), /could not be read again/); assert.match(p.text(), /Halden/);
    assert.doesNotMatch(p.text(), /This does not mean there are none/);
    fail = false; await p.press('Read again');
    assert.doesNotMatch(p.text(), /Read at|could not be read/);
  } finally { await p.done(); }
});

test('adding sends only what was filled in, with the venture, and a refusal keeps the form', async () => {
  let taken = true;
  const p = await mounted((c) => (c.method === 'GET' ? [page([])] : taken ? [{ detail: 'This customer already has an opportunity. Open it instead.', field: 'name' }, 409] : [{ uid: 'x', revision: 1 }, 201]));
  try {
    assert.match(p.text(), /No opportunities yet/);
    await p.press('Add opportunity'); await p.submit();
    assert.match(p.text(), /Name the customer\./); assert.equal(p.calls.length, 1, 'nothing was sent');
    await p.fill('Customer (required)', 'Halden'); await p.fill('Owner', '4'); await p.submit();
    assert.match(p.text(), /already has an opportunity/);
    taken = false; await p.submit();
    assert.deepEqual(p.calls.at(-2).body, { name: 'Halden', stage: 'lead', owner_user_id: 4, project: 7 });
    assert.equal(p.calls.at(-1).method, 'GET', 'the list is read again'); assert.doesNotMatch(p.text(), /Nothing is sent to the customer/);
  } finally { await p.done(); }
});

test('an import says what was new, merged and left out, then reads the list again', async () => {
  const p = await mounted((c) => (c.method === 'GET' ? [page([])] : [{ read: 3, created: 1, matched: 1, conflicts: 0, refused: 1, messages_sent: 0, rows: [{ row: 1, outcome: 'created' }, { row: 2, outcome: 'merged' }, { row: 3, outcome: 'refused', reason: 'Name the customer' }] }]));
  try {
    await p.press('Import opportunities');
    const input = p.nodes().find((n) => n.tagName === 'INPUT');
    await p.act(() => p.props(input).onChange({ target: { files: [{ name: 'crm.csv', text: async () => 'Customer,Email\nHalden,a@halden.test\nHalden,a@halden.test\n,b@x.test\n' }] } }));
    await p.press('Import 3 rows');
    assert.deepEqual(p.calls[1].body, { system: 'csv', project: 7, rows: [{ name: 'Halden', contact_email: 'a@halden.test' }, { name: 'Halden', contact_email: 'a@halden.test' }, { name: '', contact_email: 'b@x.test' }] });
    assert.match(p.text(), /crm\.csv · Import finished\. 1 new, 1 merged into existing opportunities, 1 not imported\. No messages sent\./);
    assert.match(p.text(), /Line 4: Name the customer/); assert.equal(p.calls.at(-1).method, 'GET');
  } finally { await p.done(); }
});

test('more pages join the list once, and the totals say what they cover', async () => {
  const p = await mounted((c) => (c.url.includes('offset=') ? [page([item('Halden'), item('Pell')], { total: 2 })] : [page([item('Halden')], { total: 2, next_offset: 100 })]));
  try {
    assert.match(p.text(), /cover the 1 opportunities shown, of 2/);
    await p.press('Show more');
    assert.match(p.calls.at(-1).url, /offset=100/); assert.doesNotMatch(p.text(), /These totals cover|Show more/);
    assert.equal(p.nodes().filter((n) => n.tagName === 'TBODY')[0].childNodes.length, 2);
  } finally { await p.done(); }
});

test('a reader who cannot change the venture gets no write controls, and another venture’s late answer never shows', async () => {
  let late;
  const p = await mounted((c) => (c.url.includes('project=7') ? new Promise((r) => { late = () => r([page([item('Halden')])]); }) : [page([item('Heron customer')], { can_write: false, members: null })]));
  try {
    assert.match(p.text(), /Loading opportunities/);
    await p.show({ id: 8, name: 'Heron' }); assert.match(p.text(), /Heron customer/);
    await p.act(() => late());
    assert.match(p.text(), /Heron customer/); assert.doesNotMatch(p.text(), /Halden|Add opportunity|Import opportunities/);
  } finally { await p.done(); }
});

test('changing venture clears the last one’s customers while the next is read', async () => {
  const p = await mounted((c) => (c.url.includes('project=7') ? [page([item('Halden')])] : new Promise(() => {})));
  try {
    assert.match(p.text(), /Halden/); await p.show({ id: 8, name: 'Heron' });
    assert.match(p.text(), /Loading opportunities/); assert.doesNotMatch(p.text(), /Halden|Signed scope/);
  } finally { await p.done(); }
});
