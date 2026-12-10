/**
 * D5457 part 3 (#5457): the preparation queue shows each row's release checks from one request for the page, in the
 * editor's own words (four dimensions, no colour-only state). Loading, a failed read with Try again, a row that could
 * not be read, a draft never saved and a row not available here each read differently, and nothing reads as passed
 * that was not read.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/deal_queue_readiness_5457_p3.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement as h } from 'react';
import { Route, Routes } from 'react-router-dom';
import DealPreparationsPage from '../src/pages/admin/deals/DealPreparationsPage.jsx';
import { queueReadinessView } from '../src/pages/admin/deals/preparationModel.js';
import { mountContracts } from './_contracts_dom.mjs';

const actor = { role: 'admin', name: 'Synthetic reviewer', id: 7 };
const row = (uid, project) => ({ uid, company_id: 41, project_id: project, preparation_state: 'draft', publication_state: 'unreleased' });
const ROWS = [row('prep-aaaa-0001', 17), row('prep-bbbb-0002', 18), row('prep-cccc-0003', 19), row('prep-dddd-0004', 20)];
const dims = (release, blocking = 0) => ({
  content_completeness: { state: 'ready', blocking: 0 }, release_eligibility: { state: release, blocking },
  investor_access: { state: 'ready', blocking: 0 }, closing_readiness: { state: 'blocked', blocking: 1 },
});
const ANSWER = { items: [
  { uid: 'prep-aaaa-0001', state: 'checked', revision_id: 3, dimensions: dims('ready') },
  { uid: 'prep-bbbb-0002', state: 'checked', revision_id: 5, dimensions: dims('blocked', 2) },
  { uid: 'prep-cccc-0003', state: 'unreadable' },
  { uid: 'prep-dddd-0004', state: 'no_revision' },
] };
const byTid = (page, id) => page.nodes().find((n) => page.props(n)?.['data-testid'] === id) || null;
const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');

function mount(t, readiness) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (raw) => {
    const url = new URL(raw, 'https://example.test');
    if (url.pathname === '/api/admin/deals') return Response.json({ items: ROWS, total: 4, next_cursor: null });
    assert.equal(url.pathname, '/api/admin/deals/queue/readiness');
    calls.push(url.searchParams.get('uids'));
    return readiness(calls.length);
  });
  const C = () => h(Routes, null, h(Route, { path: '/admin/deals', element: h(DealPreparationsPage, { actor, screen: 'queue' }) }));
  return { calls, page: mountContracts(h(C), '/admin/deals') };
}

test('one request for the page; each row in the editor\'s words, and each non-answer says why', async (t) => {
  const { calls, page: p } = mount(t, () => Response.json(ANSWER));
  const page = await p;
  try {
    for (let i = 0; i < 5; i += 1) await page.flush();
    assert.deepEqual(calls, [ROWS.map((r) => r.uid).join(',')], 'the page\'s ids, once');
    assert.equal(textOf(byTid(page, 'queue-checks-prep-aaaa-0001')), 'Content Ready · Release Ready · Investor access Ready · Closing Blocked (1)');
    assert.match(textOf(byTid(page, 'queue-checks-prep-bbbb-0002')), /Release Blocked \(2\)/);
    assert.equal(textOf(byTid(page, 'queue-checks-prep-cccc-0003')), 'Could not be read');
    assert.match(textOf(byTid(page, 'queue-checks-prep-dddd-0004')), /^Not recorded/);
    assert.equal(byTid(page, 'queue-checks-failed'), null);
  } finally { await page.unmount(); }
});

test('a failed read says so with Try again, never a passed row, and Try again reads again', async (t) => {
  const { calls, page: p } = mount(t, (n) => (n === 1 ? Response.json({ error: 'readiness_unavailable' }, { status: 503 }) : Response.json(ANSWER)));
  const page = await p;
  try {
    for (let i = 0; i < 5; i += 1) await page.flush();
    assert.ok(byTid(page, 'queue-checks-failed'));
    for (const r of ROWS) assert.equal(textOf(byTid(page, `queue-checks-${r.uid}`)), 'Could not be read');
    assert.doesNotMatch(page.text(), /Ready/);
    const retry = page.nodes().find((n) => n.tagName === 'BUTTON' && textOf(n) === 'Try again');
    await act(async () => page.props(retry).onClick());
    for (let i = 0; i < 5; i += 1) await page.flush();
    assert.equal(calls.length, 2);
    assert.match(textOf(byTid(page, 'queue-checks-prep-aaaa-0001')), /Release Ready/);
  } finally { await page.unmount(); }
});

test('queueReadinessView never reads a missing or malformed answer as passed', () => {
  assert.equal(queueReadinessView(undefined).text, 'Could not be read');
  assert.equal(queueReadinessView({ uid: 'x', state: 'checked' }).text, 'Could not be read');
  assert.equal(queueReadinessView({ uid: 'x', state: 'not_found' }).text, 'Not available here');
  const odd = queueReadinessView({ uid: 'x', state: 'checked', dimensions: { release_eligibility: { state: 'green', blocking: 'x' } } });
  assert.deepEqual(odd.dimensions.map((d) => d.text), ['Could not be read', 'Could not be read', 'Could not be read', 'Could not be read']);
});
