/** #10825 (D10825): Results to DS9 and MK9. The period, untagged campaigns with their fix, and no invented spend source. */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { mountContracts } from './_contracts_dom.mjs';
import ResultsTab, { ResultsView } from '../src/pages/cycles/distribution/ResultsTab.jsx';
import { funnelRows, isUntagged } from '../src/pages/cycles/distribution/resultsModel.js';

const h = React.createElement;
const NO_TAG = 'Not recorded: no UTM tag';
const counted = (uid, leads) => ({ uid, name: uid, utm_campaign: uid, leads, demos: 0, customers: 0, spend_cents: null, spend_reason: 'Not recorded: no spend entered', cost_per_lead_cents: null, cost_per_lead_reason: 'Not recorded: no spend entered' });
const untagged = (uid) => ({ ...counted(uid, null), utm_campaign: null, leads_reason: NO_TAG, demos: null, demos_reason: NO_TAG, customers: null, customers_reason: NO_TAG });
const unreadable = (uid) => ({ ...counted(uid, null), leads_reason: 'Unreadable: contacts could not be read' });
const channel = (uid, spend_cents, spend_sources, spend_reason = null) => ({ uid, name: uid, spend_cents, spend_reason, spend_sources });
const data = (over = {}) => ({ campaigns: [], sources: [], channels: [], ...over });
const html = (over, props = {}) => renderToStaticMarkup(h(MemoryRouter, null, h(ResultsView, { state: { status: 'ready', data: data(over) }, projectId: 7, ...props })));
const text = (s) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const spendTable = (s) => s.slice(s.indexOf('Spend per channel'));

test('a channel with no recorded or readable spend names no source', () => {
  const s = spendTable(html({ channels: [channel('a', null, [], 'Not recorded: no spend entered'), channel('b', null, [], 'Unreadable: channel spend could not be read')] }));
  assert.match(text(s), /Not recorded: no spend entered/);
  assert.match(text(s), /Unreadable: channel spend could not be read/);
  assert.doesNotMatch(s, /ds-source/);
  const both = spendTable(html({ channels: [channel('c', 62000, ['mercury', 'manual'])] }));
  assert.match(both, /is-mercury/); assert.match(both, /is-manual/);
});

test('every untagged campaign has a funnel card with its reason and the link to the step that fixes it', () => {
  const s = html({ campaigns: [untagged('wait'), untagged('w/2'), counted('spring', 18)] });
  assert.equal(s.split('data-testid="results-funnel"').length - 1, 3);
  assert.equal(s.split('>Add a UTM tag<').length - 1, 2);
  assert.match(s, /href="\/grow\/distribution\/campaigns\/new\?project_id=7&amp;edit=wait&amp;step=channels"/);
  assert.match(s, /edit=w%2F2&amp;step=channels/);
  assert.match(s, /colSpan="3"/i);
});

test('an unreadable count is not called untagged, and gets no fix link', () => {
  assert.equal(isUntagged(unreadable('x')), false);
  const s = html({ campaigns: [unreadable('x')] });
  assert.doesNotMatch(s, /Add a UTM tag|results-funnel/);
  assert.match(text(s), /Unreadable: contacts could not be read/);
});

test('the funnel row leads with the most leads and never drops an untagged campaign', () => {
  const rows = [counted('a', 1), counted('b', 9), counted('c', 5), counted('d', 7)];
  assert.deepEqual(funnelRows(rows).map((r) => r.uid), ['b', 'd', 'c']);
  assert.deepEqual(funnelRows([...rows, untagged('e'), untagged('f')]).map((r) => r.uid), ['b', 'd', 'e', 'f']);
  assert.deepEqual(funnelRows([counted('z', 0)]).map((r) => r.uid), ['z'], 'a measured zero is still counted');
});

test('the spend column names the months it covers', () => {
  const channels = [channel('a', 100, ['manual'])];
  assert.match(html({ channels }, { period: { from: '2026-12-01', to: '2026-12-13' } }), />Dec 2026<\/th>/);
  assert.match(html({ channels }), />Lifetime<\/th>/);
});

test('Results shows no revenue figure, only where revenue lives', () => {
  const s = html({ campaigns: [counted('spring', 18)], mrr_cents: 990000, revenue_cents: 880000 });
  assert.doesNotMatch(s, /9,900|8,800/);
  assert.match(text(s), /Revenue stays on Revenue and traction\. Nothing here changes MRR\./);
});

async function mounted(respond) {
  const before = globalThis.fetch; const calls = [];
  globalThis.fetch = async (url) => {
    const search = String(url).includes('/search-console/');
    if (!search) calls.push(String(url));
    const [body, status] = search ? [{ error: 'search_console_unavailable' }, 503] : respond(calls.length);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  const m = await mountContracts(h(ResultsTab, { projectId: 7, today: '2026-12-13' }), '/grow/distribution/results?project_id=7', { id: 1, role: 'founder' });
  const settle = async () => { await m.flush(); await m.flush(); };
  await settle();
  return { m, calls, settle, restore: () => { globalThis.fetch = before; } };
}

test('it opens on this month; Lifetime and This month are one press each, and the name follows', async () => {
  const { m, calls, settle, restore } = await mounted(() => [data(), 200]);
  try {
    assert.match(calls[0], /project=7&from=2026-12-01&to=2026-12-13$/);
    assert.match(m.text(), /1 Dec to 13 Dec 2026: contacts created in these days; spend in these months\./);
    await m.click('Lifetime'); await settle();
    assert.match(calls.at(-1), /\/grow\/results\?project=7$/);
    assert.match(m.text(), /Lifetime: every tagged contact counts/);
    await m.click('This month'); await settle();
    assert.match(calls.at(-1), /from=2026-12-01&to=2026-12-13$/);
  } finally { await m.unmount(); restore(); }
});

test('a failed read still names its period and keeps Lifetime in reach', async () => {
  const { m, settle, restore } = await mounted((n) => (n === 1 ? [{ detail: 'x' }, 503] : [data(), 200]));
  try {
    assert.match(m.text(), /1 Dec to 13 Dec 2026/); assert.match(m.text(), /Couldn’t be read/);
    await m.click('Lifetime'); await settle();
    assert.doesNotMatch(m.text(), /Results Couldn’t be read/);
  } finally { await m.unmount(); restore(); }
});
