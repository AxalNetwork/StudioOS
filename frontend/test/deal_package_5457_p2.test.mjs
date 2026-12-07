/**
 * D5457 part 2 (#5457, ADP-03) — the package sources and readiness checks in the preparation editor's Evidence &
 * documents section.
 *
 *   G1 `readinessView` names each of the four dimensions in words; a dimension the answer lacks reads "Could not be
 *      read", never "Ready"; only checks still open are listed.
 *   G2 A picked source joins the manifest once, in the server's `{kind, ref, version, purpose}` shape; removing every
 *      source saves null ("not recorded").
 *   G3 The readiness panel shows a failed read as unavailable with Retry and a refused one as refused, never a pass;
 *      Retry reads again and shows the answer.
 *   G4 The source picker pages the issuer project's records; a kind the server cannot read is unavailable, not
 *      empty; picking one records it with a purpose.
 *
 * Mutation checks run by hand, each fails this file: a missing dimension read as `ready` (G1); the duplicate guard
 * in `withSource` removed (G2); the panel's failed branch drawn as "All checks passed" (G3); `sourcePage` turning an
 * unavailable page into an empty one (G4).
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/deal_package_5457_p2.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement as h } from 'react';
import { changesFrom, readinessView, withSource } from '../src/pages/admin/deals/preparationModel.js';
import { PackageSection, ReadinessPanel } from '../src/pages/admin/deals/PackageReadiness.jsx';
import { mountContracts } from './_contracts_dom.mjs';

const UID = 'draft-test-a';
const urlOf = (raw) => new URL(raw, 'https://example.test');
const radios = (page, name) => page.nodes().filter((node) => node.tagName === 'INPUT' && page.props(node)?.name === name);

async function mounted(element, fn) {
  const page = await mountContracts(element, '/admin/deals/' + UID + '?section=evidence');
  try { await page.flush(); await fn(page); } finally { await page.unmount(); }
}

const result = {
  dimensions: {
    content_completeness: { state: 'blocked', blocking: 1, advisory: 0 },
    release_eligibility: { state: 'blocked', blocking: 2, advisory: 0 },
    investor_access: { state: 'ready', blocking: 0, advisory: 0 },
  },
  checks: [
    { id: 'manifest_valid', dimension: 'content_completeness', level: 'blocking', state: 'pass', explanation: 'Recorded and current.' },
    { id: 'brief_sections', dimension: 'content_completeness', level: 'blocking', state: 'fail', explanation: 'Write the missing brief sections.' },
    { id: 'candidate_review', dimension: 'release_eligibility', level: 'blocking', state: 'unavailable', explanation: 'Review is not built yet.' },
    { id: 'recipient_access', dimension: 'investor_access', level: 'blocking', state: 'not_applicable', explanation: 'Not required for this audience.' },
  ],
};

test('G1 readiness reads as words per dimension, a missing one is unreadable, and only open checks are listed', () => {
  const view = readinessView(result);
  assert.deepEqual(view.dimensions.map((d) => [d.label, d.text]), [
    ['Content', 'Blocked'], ['Release', 'Blocked'], ['Investor access', 'Ready'], ['Closing', 'Could not be read'],
  ]);
  assert.deepEqual(view.open.map((c) => [c.id, c.text]), [['brief_sections', 'Blocked'], ['candidate_review', 'Not available yet']]);
  assert.equal(view.passed, 1);
  assert.deepEqual(readinessView(null).dimensions.map((d) => d.text), Array(4).fill('Could not be read'));
});

test('G2 a picked source joins the manifest once, and removing every source saves "not recorded"', () => {
  const row = { ref: 'f-open', version: 2, label: 'Harbor overview.pdf' };
  const one = withSource([], 'data_room_file', row);
  assert.deepEqual(one, [{ kind: 'data_room_file', ref: 'f-open', version: 2, purpose: 'claim_support' }]);
  assert.deepEqual(withSource(one, 'data_room_file', row), one, 'the same source is not added twice');
  assert.equal(withSource(one, 'pitch_deck', { ref: 'f-open', version: 1 }).length, 2, 'another kind with the same ref is another source');
  assert.deepEqual(changesFrom({ package_items: one }, {}), { package_items: one });
  assert.deepEqual(changesFrom({ package_items: [] }, { package_items: one }), { package_items: null });
  assert.deepEqual(changesFrom({ package_items: one }, { package_items: one }), {});
});

test('G3 the readiness panel shows a failed read as unavailable with Retry, a refusal as refused, never a pass', async (t) => {
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async (raw) => {
    assert.equal(urlOf(raw).pathname, `/api/admin/deals/${UID}/readiness`);
    reads += 1;
    return reads === 1 ? Response.json({ error: 'readiness_unavailable' }, { status: 503 }) : Response.json({ pointer: 'working', result, sources: [] });
  });
  await mounted(h(ReadinessPanel, { uid: UID, revision: 1 }), async (page) => {
    assert.match(page.text(), /Unavailable|could not/i);
    assert.doesNotMatch(page.text(), /Ready|Passed|checks? passed/);
    await page.click('Retry');
    await page.flush();
    assert.equal(reads, 2);
    assert.match(page.text(), /Content.*Blocked/);
    assert.match(page.text(), /Write the missing brief sections/);
    assert.match(page.text(), /1 check passed/);
  });
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'not_permitted' }, { status: 403 }));
  await mounted(h(ReadinessPanel, { uid: UID, revision: 1 }), async (page) => {
    assert.match(page.text(), /cannot read this preparation’s readiness/);
    assert.doesNotMatch(page.text(), /checks? passed/);
  });
});

test('G4 the source picker pages the project\'s records, shows an unreadable kind as unavailable, and records a pick', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (raw) => {
    const url = urlOf(raw);
    calls.push(url.pathname + url.search);
    if (url.pathname.endsWith('/sources/data_room_file')) {
      return Response.json({ state: 'recorded', kind: 'data_room_file', rows: [{ ref: 'f-open', version: 2, label: 'Harbor overview.pdf', as_of: '2026-10-01' }], next_cursor: null, read_at: 'now' });
    }
    return Response.json({ state: 'unavailable', kind: 'pitch_deck', rows: null, next_cursor: null, read_at: 'now' });
  });
  const values = [];
  await mounted(h(PackageSection, { uid: UID, items: [], setValue: (k, v) => values.push([k, v]) }), async (page) => {
    assert.equal(calls[0], `/api/admin/deals/${UID}/sources/data_room_file`);
    assert.match(page.text(), /No sources recorded in this draft/);
    assert.match(page.text(), /Harbor overview\.pdf · version 2 · 2026-10-01/);
    await act(async () => page.props(radios(page, 'picker-sources')[0]).onChange());
    assert.deepEqual(values, [['package_items', [{ kind: 'data_room_file', ref: 'f-open', version: 2, purpose: 'claim_support' }]]]);
    await page.fill('Kind of source', 'pitch_deck');
    await page.flush();
    assert.equal(calls.at(-1), `/api/admin/deals/${UID}/sources/pitch_deck`);
    assert.match(page.text(), /Unavailable|could not/i);
    assert.doesNotMatch(page.text(), /No sources are available/);
  });
  await mounted(h(PackageSection, { uid: UID, items: [{ kind: 'data_room_file', ref: 'f-open', version: 2, purpose: 'claim_support' }], setValue: (k, v) => values.push([k, v]) }), async (page) => {
    await page.fill('Purpose', 'valuation');
    assert.deepEqual(values.at(-1), ['package_items', [{ kind: 'data_room_file', ref: 'f-open', version: 2, purpose: 'valuation' }]]);
    await page.click('Remove source');
    assert.deepEqual(values.at(-1), ['package_items', []]);
  });
});
