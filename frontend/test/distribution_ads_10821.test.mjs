// D10821 (#10821): DS5's Ads tab. One plan table and one save, one spend table, proposals under their placement, and edits that survive.
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { mountContracts } from './_contracts_dom.mjs';
import AdsTab, { AdsContent, SpendTable } from '../src/pages/cycles/distribution/AdsTab.jsx';
import { monthLabel, placementProposals, spendCell, spendMonths } from '../src/pages/cycles/distribution/adsModel.js';

const h = React.createElement;
const flat = (el) => renderToStaticMarkup(el).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const campaign = { uid: 'c1', name: 'Launch push', status: 'active', budget_cents: 100000, starts_on: '2026-10-01', ends_on: '2027-01-31' };
const channel = (uid, name, over = {}) => ({ uid, name, planned_budget_cents: 4000, budget_type: 'lifetime', starts_on: null, ends_on: null, months: [], spend_reason: null, leads: 0, leads_reason: null, budget_reached: false, ...over });
const google = channel('g', 'Google Search', { months: [{ month: '2026-10', spend_cents: 31000, source: 'mercury' }], budget_reached: true });
const meta = channel('m', 'Meta');
const DATA = { campaign, targeting: null, can_write: true, mercury_visible: true, period: { until: '2026-12-10T00:00:00Z' }, channels: [google, meta] };
const proposal = (over = {}, status = 'proposed') => ({ uid: 'p1', status, rail_option: 'draft:distribution', payload: { version: 1, project: 7, campaign_uid: 'c1', target: 'campaign', kind: 'ad_creative', placement: 'meta_feed_4_5', creative_field: 'body', text: 'A day a week back.', sources: [], ...over } });

test('months stop at the current one, a later recorded month is kept, and the year shows when it changes', () => {
  assert.deepEqual(spendMonths([google], campaign, '2026-12-10T00:00:00Z'), ['2026-10', '2026-11', '2026-12']);
  assert.deepEqual(spendMonths([{ months: [{ month: '2027-01' }] }], campaign, '2026-12-10T00:00:00Z').at(-1), '2027-01');
  assert.deepEqual(spendMonths([], campaign, '2026-09-10T00:00:00Z'), []);
  assert.equal(monthLabel('2026-10', ['2026-10', '2026-11']), 'Oct');
  assert.equal(monthLabel('2027-01', ['2026-12', '2027-01']), 'Jan 2027');
});

test('an unreadable channel says so in every month; Mercury hidden from a viewer is said', () => {
  assert.deepEqual(spendCell({ ...google, spend_reason: 'Unreadable: monthly spend could not be read' }, '2026-10'), { state: 'unreadable' });
  const out = flat(h(SpendTable, { channels: [google], campaign, until: DATA.period.until, mercuryVisible: false }));
  assert.match(out, /Mercury amounts are shown to the venture’s team only/);
  assert.doesNotMatch(flat(h(SpendTable, { channels: [google], campaign, until: DATA.period.until, mercuryVisible: true })), /team only/);
});

test('a proposal shows only under its own placement and campaign, while it is open', () => {
  const rows = [proposal(), proposal({ campaign_uid: 'c2' }), proposal({ target: 'form' }), proposal({}, 'accepted'), proposal({ kind: 'post' })];
  assert.equal(placementProposals(rows, 'c1', 'meta_feed_4_5').length, 1);
  assert.equal(placementProposals(rows, 'c1', 'x_promoted_post').length, 0);
});

test('nothing says Axal VC pauses or runs an ad, and the X count says when a post is too long', () => {
  const x = (text) => flat(h(AdsContent, { data: DATA, creatives: [{ placement: 'x_promoted_post', field: 'body', text }] }));
  const out = x('Hello');
  assert.match(out, /Launch push reached its Google Search budget\. Check it on Google Search: nothing is paused from here\./);
  assert.doesNotMatch(out.replace('nothing is paused from here', ''), /pause|\brule/i);
  assert.match(out, /5 \/ 280 characters/); assert.doesNotMatch(out, /too long/);
  assert.match(x('a'.repeat(281)), /281 \/ 280 characters: too long for X/);
});

async function mounted(run, { data = DATA, proposals = [], fail = {} } = {}) {
  const before = globalThis.fetch, dispatch = globalThis.dispatchEvent, calls = []; let open = proposals;
  globalThis.dispatchEvent = () => true;
  globalThis.fetch = async (url, o = {}) => {
    const path = String(url), method = o.method || 'GET', body = o.body ? JSON.parse(o.body) : null; calls.push({ path, method, body });
    if (Object.entries(fail).some(([k, on]) => on && path.includes(k))) return new Response(JSON.stringify({ detail: 'down' }), { status: 503 });
    const r = path.includes('/ask/proposals') ? { proposals: open } : path.endsWith('/ask/quote') ? { estimate: { hold_microusd: 5000, model: 'fixture' }, sources: [] }
      : path.endsWith('/ask/run') ? { proposals: [proposal({ placement: 'x_promoted_post' })], receipt: { held_microusd: 5000, charged_microusd: 1000 } }
      : path.endsWith('/decide') ? (open = [], { proposal: proposal({}, 'accepted') })
      : path.includes('/creatives') && method === 'GET' ? { creatives: [] } : path.includes('/grow/ads?') ? data
      : path.includes('/cycles/grow/campaigns?') ? { campaigns: [{ uid: 'c1', name: 'Launch push' }] } : {};
    return new Response(JSON.stringify(r), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const m = await mountContracts(h(AdsTab, { projectId: 7 }), '/grow/distribution/ads?project_id=7');
  const flush = async () => { for (let i = 0; i < 4; i++) await m.flush(); };
  const field = (label) => m.nodes().find((n) => m.props(n)?.['aria-label'] === label);
  const type = (label, value) => act(async () => { m.props(field(label)).onChange({ target: { value } }); });
  const button = (label) => m.nodes().find((n) => n.tagName === 'BUTTON' && (n.childNodes.map((x) => x.textContent).join('') || n.textContent) === label);
  try { await flush(); await run({ m, calls, flush, field, type, button, fail }); } finally { await m.unmount(); globalThis.fetch = before; globalThis.dispatchEvent = dispatch; }
}
const writes = (calls) => calls.filter((c) => c.method === 'PUT' || c.method === 'PATCH');

test('one save sends every changed channel and only those, with the whole plan of each', () => mounted(async ({ m, calls, flush, type, button }) => {
  assert.equal(m.props(button('Save the plan')).disabled, true, 'nothing changed yet');
  await type('Meta amount in dollars', '12.34'); await type('Meta start date', '2026-10-05');
  await m.click('Save the plan'); await flush();
  assert.equal(writes(calls).length, 1); assert.match(writes(calls)[0].path, /channels\/m/);
  assert.deepEqual([writes(calls)[0].body.planned_budget_cents, writes(calls)[0].body.budget_type, writes(calls)[0].body.starts_on, writes(calls)[0].body.ends_on], [1234, 'lifetime', '2026-10-05', null]);
}));

test('saving a creative keeps an unsaved plan edit, and a failed save keeps the edit too', () => mounted(async ({ m, flush, field, type, fail, calls }) => {
  await type('Meta amount in dollars', '99');
  const area = m.nodes().find((n) => n.tagName === 'TEXTAREA'); await act(async () => { m.props(area).onChange({ target: { value: 'Dispatch in an hour' } }); });
  await m.click('Save draft'); await flush();
  assert.equal(writes(calls).length, 1);
  assert.equal(m.props(field('Meta amount in dollars')).value, 99);
  fail['/channels/'] = true; await m.click('Save the plan'); await flush();
  assert.match(m.text(), /Your changes are still here/); assert.equal(m.props(field('Meta amount in dollars')).value, 99);
  await act(async () => { m.props(area).onChange({ target: { value: 'Another line' } }); });
  await m.click('Save draft'); await flush();
  assert.equal(m.props(field('Meta amount in dollars')).value, 99, 'a later read must not drop the edit the failed save left');
}));

test('a waiting draft sits under its placement; Accept decides that draft and it goes', () => mounted(async ({ m, calls, flush }) => {
  assert.match(m.text(), /A day a week back\./);
  await m.click('Accept'); await flush();
  const sent = calls.find((c) => c.path.endsWith('/decide')); assert.match(sent.path, /\/p1\/decide$/); assert.equal(sent.body.decision, 'accept');
  assert.doesNotMatch(m.text(), /A day a week back\./);
  assert.ok(calls.filter((c) => c.path.includes('/creatives')).length > 1, 'the saved creatives are read again');
}, { proposals: [proposal()] }));

test('Eadwyn’s new drafts land under the placement, the Ask closes and the charge is said', () => mounted(async ({ m, flush }) => {
  const asks = m.nodes().filter((n) => n.tagName === 'BUTTON' && m.props(n)?.['data-testid'] === 'ask-eadwyn');
  await act(async () => { m.props(asks.at(-1)).onClick({ stopPropagation() {} }); }); await flush();
  assert.match(m.text(), /SOURCES AND PREVIEW/);
  await m.click('Ask Eadwyn to draft for each channel'); await flush();
  assert.doesNotMatch(m.text(), /SOURCES AND PREVIEW/); assert.match(m.text(), /A day a week back\./); assert.match(m.text(), /Charged \$/);
}));

test('unreadable drafts are said, and a reader is never asked for them', async () => {
  await mounted(async ({ m }) => { assert.match(m.text(), /Unreadable: waiting drafts could not be read/); }, { fail: { '/ask/proposals': true } });
  await mounted(async ({ m, calls, button }) => { assert.equal(calls.some((c) => c.path.includes('/ask/proposals')), false); assert.equal(m.props(button('Change the budget')).disabled, true); }, { data: { ...DATA, can_write: false } });
});

test('a failed read says Unreadable and Try again reads it again', () => mounted(async ({ m, flush, fail }) => {
  assert.match(m.text(), /Unreadable: ads could not be read/);
  fail['/grow/ads?'] = false; await m.click('Try again'); await flush();
  assert.match(m.text(), /Budget planner · Launch push/);
}, { fail: { '/grow/ads?': true } }));
