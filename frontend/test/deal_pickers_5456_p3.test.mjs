/**
 * D5456 part 3 (#5456, ADP-02) — the project and lead pickers, and the Draft Deal dialog's two lists, on screen.
 *
 *   F1 `pickerView` keeps loading, refused, unavailable, no matches and ready apart.
 *   F2 `PagedPicker` reaches the second page by cursor, searches on the server, and shows a failed read as
 *      unavailable with Retry (never "No … are available"); Retry reads again.
 *   F3 Parties & authority names the proposed lead, flags one who can no longer lead, and saves or clears the id.
 *   F4 The Draft Deal dialog shows a failed project or lead list as "could not be loaded" with Try again, which
 *      replaces `StudioParts.jsx`'s old `.catch(() => {})` that left an empty select.
 *
 * Mutation checks run by hand, each fails this file: `pickerView` testing `error` after `items.length` for the
 * empty case (F1, F2); "Show more" dropping its cursor (F2); `onSelect` not passing the person's id (F3); ListState
 * returning null for 'failed' (F4).
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/deal_pickers_5456_p3.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement as h } from 'react';
import PagedPicker, { pickerView } from '../src/pages/admin/deals/PagedPicker.jsx';
import { PartiesSection } from '../src/pages/admin/deals/PreparationSections.jsx';
import { DraftDealModal } from '../src/pages/investor/dealflow/StudioParts.jsx';
import { mountContracts } from './_contracts_dom.mjs';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failure = (status) => Object.assign(new Error('RAW'), { status });
const byTestId = (page, id) => page.nodes().find((node) => page.props(node)?.['data-testid'] === id);
const radios = (page, name) => page.nodes().filter((node) => node.tagName === 'INPUT' && page.props(node)?.name === name);

async function mounted(element, fn) {
  const page = await mountContracts(element, '/admin/deals/new');
  try { await page.flush(); await fn(page); } finally { await page.unmount(); }
}

test('F1 a picker keeps loading, refused, unavailable, no matches and ready apart', () => {
  const view = (o) => pickerView({ status: 'ready', items: [], error: null, query: '', noun: 'projects', ...o }).kind;
  assert.equal(view({ status: 'loading' }), 'loading');
  assert.equal(view({ error: failure(403) }), 'refused');
  assert.equal(view({ error: failure(401) }), 'refused');
  assert.equal(view({ error: failure(503) }), 'unavailable', 'a failed read is not an empty list');
  assert.equal(view({ error: new Error('offline') }), 'unavailable');
  assert.equal(view({}), 'empty');
  assert.match(pickerView({ status: 'ready', items: [], error: null, query: ' acme ', noun: 'projects' }).text, /No projects match “acme”/);
  assert.equal(view({ items: [{ id: 1 }] }), 'ready');
});

test('F2 the picker pages by cursor, searches on the server, and shows a failed read as unavailable with Retry', async () => {
  const calls = [];
  let failNext = true;
  const load = async (options) => {
    calls.push(options);
    if (failNext) { failNext = false; throw failure(503); }
    if (options.cursor === '2') return { items: [{ id: 3, name: 'Third' }], next_cursor: null };
    return { items: [{ id: 1, name: 'First' }, { id: 2, name: 'Second' }], next_cursor: '2' };
  };
  const chosen = [];
  await mounted(h(PagedPicker, { label: 'Choose a project', noun: 'projects', name: 'projects', load, describe: (p) => p.name, onSelect: (p) => chosen.push(p.id) }), async (page) => {
    assert.match(page.text(), /Unavailable|could not/i);
    assert.doesNotMatch(page.text(), /No projects are available/);
    assert.equal(byTestId(page, 'picker-projects-empty'), undefined);
    await page.click('Retry');
    await page.flush();
    assert.match(page.text(), /First.*Second/);
    await page.click('Show more projects');
    await page.flush();
    assert.deepEqual(calls.at(-1), { q: undefined, cursor: '2' });
    assert.match(page.text(), /First.*Second.*Third/);
    assert.equal(byTestId(page, 'picker-projects-more'), undefined, 'no third page');
    await act(async () => page.props(radios(page, 'picker-projects')[2]).onChange());
    assert.deepEqual(chosen, [3]);
    await page.fill('Search projects', '100%');
    await act(async () => { await wait(300); });
    await page.flush();
    assert.deepEqual(calls.at(-1), { q: '100%' });
  });
});

test('F3 Parties names the lead, flags one who can no longer lead, and saves or clears the lead id', async (t) => {
  t.mock.method(globalThis, 'fetch', async (raw) => {
    assert.equal(new URL(raw, 'https://example.test').pathname, '/api/admin/deals/pickers/leads');
    return Response.json({ items: [{ id: 7, name: 'Synthetic partner' }, { id: 9, name: 'Synthetic admin' }], next_cursor: null });
  });
  const values = [];
  const issuer = { company_id: 41, company_name: 'Synthetic issuer' };
  await mounted(h(PartiesSection, { issuer, lead: { id: 5, name: 'Former partner', eligible: false }, leadId: 5, setValue: (k, v) => values.push([k, v]) }), async (page) => {
    assert.match(page.text(), /Synthetic issuer/);
    assert.match(page.text(), /Former partner · can no longer lead/);
    await act(async () => page.props(radios(page, 'picker-leads')[1]).onChange());
    await page.click('Clear the lead');
    assert.deepEqual(values, [['lead_partner_id', 9], ['lead_partner_id', null]]);
  });
  await mounted(h(PartiesSection, { issuer, lead: null, leadId: null, setValue() {} }), async (page) => {
    assert.match(page.text(), /No lead recorded/);
    assert.doesNotMatch(page.text(), /Clear the lead/);
  });
});

test('F4 the Draft Deal dialog shows a failed project or lead list as unavailable with Try again', async (t) => {
  let projectReads = 0;
  t.mock.method(globalThis, 'fetch', async (raw) => {
    const path = new URL(raw, 'https://example.test').pathname;
    if (path === '/api/projects') {
      projectReads += 1;
      return projectReads === 1 ? Response.json({ detail: 'down' }, { status: 503 }) : Response.json([{ id: 17, name: 'Synthetic project', company_id: 41 }]);
    }
    if (path === '/api/deals/lead-partners') return Response.json({ detail: 'down' }, { status: 503 });
    return Response.json({});
  });
  t.mock.method(console, 'error', () => {});
  await mounted(h(DraftDealModal, { onClose() {}, onCreated() {}, onSavedPrivately() {} }), async (page) => {
    await page.flush();
    const state = byTestId(page, 'draft-projects-state');
    assert.ok(state, 'the project list says it failed');
    assert.match(page.text(), /Projects could not be loaded, so this list is incomplete/);
    const retry = state.childNodes.find((node) => node.tagName === 'BUTTON');
    await act(async () => page.props(retry).onClick());
    await page.flush();
    assert.equal(byTestId(page, 'draft-projects-state'), undefined, 'a loaded list shows no state line');
    assert.match(page.text(), /Synthetic project/);
    assert.equal(projectReads, 2);
  });
});
