/**
 * D9070 (#9070) — Admin › Network sources, the shared source import review console (canvas D7679) on the #7674
 * routes. The owner's constraints are what these tests hold: no person record, contact column or personal profile
 * link is uploaded or shown, the people apply is never called, a partial apply names its counts, and a failed read
 * is Unavailable, never an empty list.
 *
 * Every fixture is invented.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/network_sources_d9070.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { ORGANISATION_CONTRACT, applyOutcome, applyRefusal, preflightUpload, reviewTouchesPerson, runView } from '../src/pages/admin/networkSourcesModel.js';
import NetworkSourcesPage, { tabOf } from '../src/pages/admin/NetworkSourcesPage.jsx';

const h = React.createElement;
const read = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');
const SHA = 'a'.repeat(64);

const upload = (over = {}) => ({
  contract: ORGANISATION_CONTRACT,
  target_environment: 'staging',
  schema: '202611191414_7672_network_directory',
  planner_version: 'v-test',
  snapshot: { records_sha256: SHA, record_count: 1 },
  plan: { run_uid: 'run_test_1', review_manifest_hash: 'b'.repeat(64) },
  records: [{ source: 'airtable_angels', source_record_id: 'rec_test_1', observed_at: '2026-11-19T10:00:00Z', raw_fields: { Name: 'Example Capital', Type: 'VC' } }],
  manifest: { version: 1, rows: [{ source: 'airtable_angels', source_record_id: 'rec_test_1', entity_kind: 'organization', disposition: 'accept', reasons: [] }] },
  ...over,
});
const text = (o) => JSON.stringify(o);

// ─────────────────────────────────────────────── the upload's in-browser check

test('preflight: a reviewed organisation upload passes, and its facts carry counts and ids, never a cell value', () => {
  const out = preflightUpload(text(upload()));
  assert.equal(out.ok, true);
  assert.equal(out.facts.record_count, 1);
  assert.equal(out.facts.run_uid, 'run_test_1');
  assert.deepEqual(out.facts.sources, ['airtable_angels']);
  assert.ok(!JSON.stringify(out.facts).includes('Example Capital'), 'no raw cell value is in the facts');
});

test('preflight: a person row, a person-only key, a contact column, an email, a personal profile link or derived organisations are not sent', () => {
  const base = upload();
  const cases = [
    ['people_records_refused', { manifest: { ...base.manifest, rows: [{ ...base.manifest.rows[0], entity_kind: 'person' }] } }],
    ['people_records_refused', { manifest: { ...base.manifest, rows: [{ ...base.manifest.rows[0], title: 'Partner' }] } }],
    ['contact_field_refused', { records: [{ ...base.records[0], raw_fields: { Name: 'Example Capital', 'Phone number': '' } }] }],
    ['contact_field_refused', { records: [{ ...base.records[0], raw_fields: { Name: 'reach desk@example.test' } }] }],
    ['personal_profile_refused', { records: [{ ...base.records[0], raw_fields: { Name: 'x', LinkedIn: 'https://www.linkedin.com/in/someone-example' } }] }],
    // In any case and inside other text: the link is refused wherever it appears.
    ['personal_profile_refused', { records: [{ ...base.records[0], raw_fields: { Name: 'x', Note: 'see HTTPS://LinkedIn.com/IN/someone-example' } }] }],
    ['derived_organizations_refused', { manifest: { ...base.manifest, organizations: [{ name: 'x' }] } }],
    ['contract_unknown', { contract: 'network-directory-people-apply-v1' }],
    ['submitted_sql_refused', { batches: [] }],
  ];
  for (const [code, over] of cases) {
    const out = preflightUpload(text({ ...base, ...over }));
    assert.equal(out.ok, false, `${code} should refuse`);
    assert.equal(out.code, code);
    assert.match(out.sentence, /nothing was sent/i);
  }
  assert.equal(preflightUpload('not json').code, 'invalid_json');
  assert.equal(preflightUpload(text(base), 4 * 1024 * 1024 + 1).code, 'body_too_large');
});

// ─────────────────────────────────────────────── the apply's answer

test('a partial result names its counts; complete and replay are told apart', () => {
  const partial = applyOutcome({ status: 'in_progress', applied_batches: 3, pending_batches: 4, total_batches: 9, protected_entries: 0 });
  assert.equal(partial.kind, 'partial');
  assert.match(partial.headline, /3 of 9 batches are applied and 4 are pending/);
  assert.deepEqual(partial.counts.slice(0, 3).map((c) => c[1]), [3, 4, 9]);
  assert.equal(applyOutcome({ status: 'complete', replayed: false }).kind, 'complete');
  assert.equal(applyOutcome({ status: 'complete', replayed: true }).kind, 'noop');
  assert.equal(applyOutcome(null).kind, 'unknown');
});

test('a refusal: the production hold is held, a failed batch is resumable with the batches it kept', () => {
  const held = applyRefusal({ code: 'production_apply_held', message: 'held', data: {} });
  assert.equal(held.held, true);
  assert.equal(held.resumable, false);
  const failed = applyRefusal({ code: 'apply_batch_failed', message: 'A batch failed', data: { applied_batches: 2, pending_batches: 5, wrote: true } });
  assert.equal(failed.resumable, true);
  assert.equal(failed.wrote, true);
  assert.deepEqual(failed.counts, [['Batches applied before it stopped', 2], ['Batches pending', 5]]);
});

test('a review with a person on either side is held, not decided', () => {
  assert.equal(reviewTouchesPerson({ record: { entry_kind: 'organization' }, candidate: { entry_kind: 'person' } }), true);
  assert.equal(reviewTouchesPerson({ record: { entry_kind: 'organization' }, candidate: null }), false);
});

test('tabs are their own addresses', () => {
  assert.equal(tabOf('/admin/network-sources'), 'entries');
  assert.equal(tabOf('/admin/network-sources/review'), 'review');
  assert.equal(tabOf('/admin/network-sources/apply'), 'apply');
  assert.equal(tabOf('/admin/network-sources/coverage'), 'coverage');
});

test('the client module calls only mounted operator routes, and never the people apply', () => {
  const src = read('frontend/src/lib/api/networkDirectoryAdmin.js');
  assert.doesNotMatch(src, /people-apply/);
  assert.match(src, /'\/network\/directory\/admin\/organisation-apply'/);
  const page = read('frontend/src/pages/admin/NetworkSourcesPage.jsx');
  assert.doesNotMatch(page, /profile_url|peopleApply|people-apply/);
});

// ─────────────────────────────────────────────── mounted

const ORG = { uid: 'org_test_1', kind: 'organization', name: 'Example Capital', source: { name: 'Example list', observed_at: '2026-11-19T10:00:00Z' }, publication_status: 'staged', readiness: { ready: false, blockers: ['open_review'], checked_source_record_uid: null } };
const PERSON = { uid: 'per_test_1', kind: 'person', name: 'Pat Example', profile_url: 'https://www.linkedin.com/in/pat-example', source: { name: 'Example list', observed_at: '2026-11-19T10:00:00Z' }, publication_status: 'staged', readiness: { ready: true, blockers: [] } };
const REVIEWS = {
  reviews: [
    { uid: 'rev_org', reason: 'shared_website', status: 'pending', created_at: '2026-11-19T10:00:00Z', record: { source_record_uid: 'sr1', source: 'airtable_angels', disposition: 'review', entry_kind: 'organization', observed_at: '2026-11-19T10:00:00Z' }, candidate: { source_record_uid: 'sr2', source: 'airtable_angels', disposition: 'accept', entry_kind: 'organization', observed_at: '2026-11-19T10:00:00Z' } },
    { uid: 'rev_per', reason: 'shared_linkedin', status: 'pending', created_at: '2026-11-19T10:00:00Z', record: { source_record_uid: 'sr3', source: 'folk_vc', disposition: 'review', entry_kind: 'person', observed_at: '2026-11-19T10:00:00Z' }, candidate: null },
  ],
  total: 2, next_after: null,
};

function worker({ fail = [], apply, runs } = {}) {
  let runReads = 0;
  const seen = [];
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url), 'http://x');
    const method = init.method || 'GET';
    seen.push(`${method} ${u.pathname}${u.search}`);
    const p = u.pathname;
    if (method === 'POST' && p === '/api/network/directory/admin/organisation-apply') return apply ? apply(JSON.parse(init.body || '{}')) : json({ error: 'unexpected' }, 500);
    if (p === '/api/network/directory/admin/entries') {
      if (fail.includes('entries')) return json({ error: 'down', message: 'down' }, 503);
      if (fail.includes('entries403')) return json({ error: 'forbidden', message: 'Super Admin only.' }, 403);
      return json({ entries: [ORG, PERSON], total: 1, next_cursor: null });
    }
    if (p === '/api/network/directory/admin/reviews') return json(REVIEWS);
    if (p === '/api/network/directory/admin/import-runs') {
      if (fail.includes('runs')) return json({ error: 'import_runs_unavailable', message: 'Import runs cannot be read right now.' }, 503);
      if (fail.includes('runs403')) return json({ error: 'forbidden', message: 'Super Admin only.' }, 403);
      runReads += 1;
      const answer = Array.isArray(runs) ? runs[Math.min(runReads, runs.length) - 1] : null;
      if (answer?.status) return json({ error: 'synthetic', message: 'Synthetic refusal.' }, answer.status);
      // A list of answers is read in turn: the second read sees what another tab applied meanwhile.
      return json((Array.isArray(runs) ? runs[Math.min(runReads, runs.length) - 1] : runs) || { runs: [], total: 0, next_after: null });
    }
    return json({});
  };
  return seen;
}

async function mount(url, opts = {}) {
  const restore = installDocument();
  const original = globalThis.fetch;
  const media = globalThis.matchMedia;
  globalThis.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
  const seen = worker(opts);
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async (n = 10) => { for (let i = 0; i < n; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: [url] }, h(NetworkSourcesPage))); });
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const textOf = (n) => (n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1];
  const byTestId = (id) => walk(document.body).find((n) => props(n)?.['data-testid'] === id);
  const all = () => textOf(document.body);
  const fire = async (id, name, arg) => { const n = byTestId(id); assert.ok(n, `no ${id}`); await act(async () => { await props(n)[name](arg); }); await settle(); };
  return {
    seen, all, has: (id) => Boolean(byTestId(id)), of: (id) => textOf(byTestId(id)),
    click: (id) => fire(id, 'onClick'),
    choose: (id, file) => fire(id, 'onChange', { target: { files: [file] } }),
    async unmount() { await act(async () => root.unmount()); globalThis.fetch = original; globalThis.matchMedia = media; restore(); },
  };
}

const fileOf = (o) => { const s = typeof o === 'string' ? o : text(o); return { name: 'reviewed.json', size: s.length, text: async () => s }; };

test('mounted entries: organisations only are asked for and shown; a person row never renders, nor its profile link', async () => {
  const m = await mount('/admin/network-sources');
  try {
    assert.ok(m.seen.some((s) => s.startsWith('GET /api/network/directory/admin/entries?') && s.includes('kind=organization')));
    const t = m.all();
    assert.match(t, /Example Capital/);
    assert.match(t, /Open identity review/);
    assert.doesNotMatch(t, /Pat Example|linkedin\.com\/in/);
  } finally { await m.unmount(); }
});

test('mounted entries: a failed read is Unavailable, a refused read is Refused, and neither is an empty list', async () => {
  const down = await mount('/admin/network-sources', { fail: ['entries'] });
  try {
    assert.match(down.all(), /Unavailable/);
    assert.ok(!down.has('nsrc-entries-none'));
  } finally { await down.unmount(); }
  const refused = await mount('/admin/network-sources', { fail: ['entries403'] });
  try {
    assert.ok(refused.has('nsrc-refused'));
    assert.ok(!refused.has('nsrc-entries-none'));
  } finally { await refused.unmount(); }
});

test('mounted review: an organisation review can be decided; one with a person on a side is held', async () => {
  const m = await mount('/admin/network-sources/review');
  try {
    assert.ok(m.has('nsrc-review-person'));
    assert.match(m.of('nsrc-review'), /Person \(not shown\)/);
    assert.match(m.of('nsrc-review'), /Decide/);
  } finally { await m.unmount(); }
});

test('mounted apply: a person upload is refused in the browser and never sent', async () => {
  const m = await mount('/admin/network-sources/apply');
  try {
    const base = upload();
    await m.choose('nsrc-apply-file', fileOf({ ...base, manifest: { ...base.manifest, rows: [{ ...base.manifest.rows[0], entity_kind: 'person' }] } }));
    assert.ok(m.has('nsrc-preflight-refused'));
    assert.ok(!m.has('nsrc-apply-send'));
    assert.ok(!m.seen.some((s) => s.startsWith('POST')));
  } finally { await m.unmount(); }
});

test('mounted apply: a partial apply names its counts and offers the resume; the production hold is shown as held', async () => {
  const json = (body, status) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const sent = [];
  const m = await mount('/admin/network-sources/apply', { apply: (b) => { sent.push(b); return json({ status: 'in_progress', replayed: false, wrote: true, run_uid: 'run_test_1', applied_batches: 2, pending_batches: 3, total_batches: 5, protected_entries: 0, read_back: null }, 202); } });
  try {
    await m.choose('nsrc-apply-file', fileOf(upload()));
    assert.ok(m.has('nsrc-preflight-facts'));
    await m.click('nsrc-apply-send');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].contract, ORGANISATION_CONTRACT);
    assert.match(m.of('nsrc-apply-partial'), /2 of 5 batches are applied and 3 are pending/);
    assert.match(m.of('nsrc-apply-send'), /Resume with the same upload/);
  } finally { await m.unmount(); }
  const held = await mount('/admin/network-sources/apply', { apply: () => json({ error: 'production_apply_held', message: 'A production apply is held while the queue alert is open.' }, 409) });
  try {
    await held.choose('nsrc-apply-file', fileOf(upload()));
    await held.click('nsrc-apply-send');
    assert.match(held.of('nsrc-apply-refused'), /Held/);
    assert.match(held.of('nsrc-apply-refused'), /production apply is held/);
  } finally { await held.unmount(); }
});

test('mounted coverage: boards with no read say Not recorded with their reason, never a figure; only the runs are read', async () => {
  const m = await mount('/admin/network-sources/coverage');
  try {
    const t = m.of('nsrc-coverage');
    assert.match(t, /Not recorded/);
    assert.match(t, /#7681/);
    assert.deepEqual(m.seen, ['GET /api/network/directory/admin/import-runs?limit=25'], 'the coverage tab reads the import runs and nothing else');
  } finally { await m.unmount(); }
});

// ─────────────────────────────────────────────── D10090: the runs board on the import-run read

const RUN_DONE = {
  uid: 'run_test_done', status: 'complete', mapping_version: 'v-test-3', input_hash: 'sha256:x', started_at: '2026-12-01 10:00:00', completed_at: '2026-12-01 10:05:00',
  planned: { input: 4, accepted: 2, review: 1, skipped: 1 }, applied: { rows: 4, accepted: 2, review: 1, skipped: 1 },
  sources: [{ uid: 'src_a', name: 'Example list A', rows: 2 }, { uid: 'src_b', name: 'Example list B', rows: 2 }], snapshot_version: null, not_recorded: ['snapshot_version'],
};
const RUN_PARTIAL = {
  uid: 'run_test_partial', status: 'planned', mapping_version: 'v-test-3', input_hash: 'sha256:y', started_at: '2026-12-02 09:00:00', completed_at: null,
  planned: { input: 5, accepted: 3, review: 0, skipped: 2 }, applied: { rows: 2, accepted: 2, review: 0, skipped: 0 },
  sources: [{ uid: 'src_a', name: 'Example list A', rows: 2 }], snapshot_version: null, not_recorded: ['snapshot_version', 'completed_at'],
};
const RUN_FRESH = {
  uid: 'run_test_fresh', status: 'planned', mapping_version: 'v-test-3', input_hash: 'sha256:z', started_at: '2026-12-03 09:00:00', completed_at: null,
  planned: { input: 3, accepted: 3, review: 0, skipped: 0 }, applied: { rows: 0, accepted: 0, review: 0, skipped: 0 },
  sources: null, snapshot_version: null, not_recorded: ['snapshot_version', 'completed_at', 'sources'],
};

test('runView: unstored fields are null, so a board says Not recorded, and a part-written run is partial', () => {
  const fresh = runView(RUN_FRESH);
  assert.equal(fresh.sources, null);
  assert.equal(fresh.completed, null);
  assert.equal(fresh.snapshot, null);
  assert.equal(fresh.actor, null);
  assert.equal(fresh.partial, false, 'nothing written yet is not partial');
  assert.equal(runView(RUN_PARTIAL).partial, true);
  assert.equal(runView(RUN_DONE).partial, false);
  assert.deepEqual(runView(RUN_DONE).sources, ['Example list A', 'Example list B']);
  assert.equal(runView(RUN_DONE).completed, '2026-12-01 10:05:00');
  // A completed_at the Worker names as unrecorded is never shown, whatever the payload holds.
  assert.equal(runView({ ...RUN_DONE, not_recorded: ['completed_at'] }).completed, null);
  assert.equal(runView({}).statusWord, 'Not recorded');
});

test('mounted runs: each run shows its sources, plan and checkpoint counts; a partial run names both counts; unstored fields say Not recorded', async () => {
  const m = await mount('/admin/network-sources/coverage', { runs: { runs: [RUN_FRESH, RUN_PARTIAL, RUN_DONE], total: 3, next_after: null } });
  try {
    const t = m.of('nsrc-runs');
    assert.match(t, /3 of 3 · newest first/);
    assert.match(t, /Example list A · Example list B/);
    assert.match(t, /4 planned: 2 accepted, 1 for review, 1 skipped/);
    assert.match(t, /2 of 5 rows checkpointed so far/);
    assert.match(t, /Complete and read back/);
    assert.match(t, /Sources not recorded/);
    assert.match(t, /snapshot not recorded · actor not recorded/);
    assert.ok(!m.has('nsrc-runs-none'));
  } finally { await m.unmount(); }
});

test('mounted runs: no run is an empty state; a failed read is Unavailable and a refused read is Refused, never an empty list', async () => {
  const none = await mount('/admin/network-sources/coverage');
  try { assert.ok(none.has('nsrc-runs-none')); } finally { await none.unmount(); }
  const down = await mount('/admin/network-sources/coverage', { fail: ['runs'] });
  try {
    assert.match(down.of('nsrc-runs'), /Unavailable/);
    assert.ok(!down.has('nsrc-runs-none'));
    assert.ok(down.has('nsrc-coverage'), 'the named gaps still render');
  } finally { await down.unmount(); }
  const refused = await mount('/admin/network-sources/coverage', { fail: ['runs403'] });
  try {
    assert.ok(refused.has('nsrc-refused'));
    assert.ok(!refused.has('nsrc-runs-none'));
  } finally { await refused.unmount(); }
});

test('mounted runs: Refresh reads the runs again, so a run applied from another tab appears without leaving the page', async () => {
  const m = await mount('/admin/network-sources/coverage', { runs: [{ runs: [RUN_DONE], total: 1, next_after: null }, { runs: [RUN_FRESH, RUN_DONE], total: 2, next_after: null }] });
  try {
    assert.match(m.of('nsrc-runs-count'), /1 of 1/);
    assert.doesNotMatch(m.of('nsrc-runs'), /run_test_fresh/);
    await m.click('nsrc-runs-refresh');
    assert.equal(m.seen.filter((s) => s.startsWith('GET /api/network/directory/admin/import-runs')).length, 2, 'one more read, on request');
    assert.match(m.of('nsrc-runs-count'), /2 of 2/);
    assert.match(m.of('nsrc-runs'), /run_test_fresh/);
  } finally { await m.unmount(); }
});

test('mounted runs: a failed Refresh keeps the runs already read, says so, and can be pressed again', async () => {
  const one = { runs: [RUN_DONE], total: 1, next_after: null };
  const m = await mount('/admin/network-sources/coverage', { runs: [one, { status: 503 }, { runs: [RUN_FRESH, RUN_DONE], total: 2, next_after: null }] });
  try {
    assert.ok(!m.has('nsrc-runs-stale'));
    await m.click('nsrc-runs-refresh');
    assert.match(m.of('nsrc-runs-count'), /1 of 1/, 'the last good list stays');
    assert.match(m.of('nsrc-runs-stale'), /The refresh failed\. These are the runs read before it; a newer run may be missing\./);
    await m.click('nsrc-runs-refresh');
    assert.match(m.of('nsrc-runs-count'), /2 of 2/);
    assert.ok(!m.has('nsrc-runs-stale'), 'a good read clears the notice');
  } finally { await m.unmount(); }
});

test('mounted runs: a Refresh that is refused clears the runs: the reader may no longer see them', async () => {
  const m = await mount('/admin/network-sources/coverage', { runs: [{ runs: [RUN_DONE], total: 1, next_after: null }, { status: 403 }] });
  try {
    await m.click('nsrc-runs-refresh');
    assert.ok(m.has('nsrc-refused'));
    assert.ok(!m.has('nsrc-run-row') && !m.has('nsrc-runs-stale'));
  } finally { await m.unmount(); }
});

test('mounted apply: the page claims a production hold only while the Worker holds one', async () => {
  const held = /HELD_APPLY_ENVIRONMENTS[^=]*= Object\.freeze\(\[([^\]]*)\]\)/.exec(read('cloudflare-worker/src/services/networkDirectoryApply.ts'));
  assert.ok(held, 'the hold is still that constant');
  assert.equal(held[1].trim(), '', 'an environment is held again: say so in nsrc-apply-rule');
  const m = await mount('/admin/network-sources/apply');
  try {
    assert.doesNotMatch(m.all(), /Held in production|queue alert/);
    assert.match(m.of('nsrc-apply-rule'), /Applies only an upload reviewed for this environment, against its schema and mapping version\./);
  } finally { await m.unmount(); }
});

test('the client module reads import runs from the mounted Worker route', () => {
  assert.match(read('frontend/src/lib/api/networkDirectoryAdmin.js'), /`\/network\/directory\/admin\/import-runs\$\{adminQuery\(params\)\}`/);
  assert.match(read('cloudflare-worker/src/routes/network_directory.ts'), /directory\.get\('\/admin\/import-runs'/);
});
