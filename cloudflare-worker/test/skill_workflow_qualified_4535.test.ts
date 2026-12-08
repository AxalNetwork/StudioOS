/**
 * #4535 part 5: `qualificationOf`, the rule that says whether a skill version was released on qualified evidence,
 * read from its own `agent_skill_versions.evidence_json` (D4533's manifest 1). It fails closed: every gap below must
 * read unqualified, and only a manifest for this exact version, approved by a second admin, with the bar met over the
 * results it lists, reads qualified. Every hash, id and model name is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/skill_workflow_qualified_4535.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { qualificationOf, NOT_CHECKED } from '../src/services/agents/skillWorkflowContext.ts';

const results = (pass: number, total: number) => Array.from({ length: total }, (_, i) => ({ case_uid: 'c'.repeat(32), model: 'm', result: i < pass ? 'pass' : 'fail', result_id: i + 1 }));
const manifest = (over: Record<string, unknown> = {}) => ({
  manifest: 1, version: 3, definition_hash: 'd'.repeat(64), evidence_hash: 'e'.repeat(64),
  suite: { revision: 'f'.repeat(64), cases: [] }, evaluator_version: 1, models: { required: ['m'], source: 'declared' },
  results: results(10, 10), bar: { pass: 10, total: 10, pass_bar: { pass: 9, of: 10 } },
  review: { review_id: 7, requested_by: 1, reviewer_id: 2, decided_at: '2026-11-30 10:00:00' },
  ...over,
});
const q = (m: unknown, version = 3) => qualificationOf(m === null ? null : typeof m === 'string' ? m : JSON.stringify(m), version);

test('a manifest for this version, approved by a second admin, with the bar met, is qualified', () => {
  assert.deepEqual(q(manifest()), { qualified: true, gap: null });
  // 9 of 10 is the bar itself.
  assert.deepEqual(q(manifest({ results: results(9, 10), bar: { pass: 9, total: 10 } })), { qualified: true, gap: null });
});

test('no manifest: NULL (a company version, or one released before D4533), unparsable JSON, or no evidence hash', () => {
  for (const m of [null, '', '{not json', '[]', JSON.stringify({ manifest: 1, version: 3 })]) assert.deepEqual(q(m), { qualified: false, gap: 'no_manifest' }, String(m));
});

test('a manifest that is not manifest 1, names another version, or carries a malformed evidence hash is a mismatch', () => {
  assert.equal(q(manifest({ manifest: 2 })).gap, 'manifest_mismatch');
  // Mutation checked: drop the version comparison → qualified.
  assert.equal(q(manifest(), 4).gap, 'manifest_mismatch');
  assert.equal(q(manifest({ version: '3' })).gap, 'manifest_mismatch');
  assert.equal(q(manifest({ evidence_hash: 'E'.repeat(64) })).gap, 'manifest_mismatch');
  assert.equal(q(manifest({ evidence_hash: 'e'.repeat(63) })).gap, 'manifest_mismatch');
});

test('no approval: no review, a review without its ids, or one approved by the person who asked', () => {
  assert.equal(q(manifest({ review: null })).gap, 'no_approval');
  assert.equal(q(manifest({ review: { requested_by: 1, reviewer_id: 2 } })).gap, 'no_approval');
  assert.equal(q(manifest({ review: { review_id: 7, requested_by: 1 } })).gap, 'no_approval');
  // Mutation checked: drop the second-person check → qualified.
  assert.equal(q(manifest({ review: { review_id: 7, requested_by: 2, reviewer_id: 2 } })).gap, 'no_approval');
});

test('below the bar, or a bar the listed results do not support', () => {
  assert.equal(q(manifest({ results: results(8, 10), bar: { pass: 8, total: 10 } })).gap, 'below_bar');
  // An empty suite is below the bar, never a pass.
  assert.equal(q(manifest({ results: [], bar: { pass: 0, total: 0 } })).gap, 'below_bar');
  // A pass count the results do not show. Mutation checked: drop the recount → qualified.
  assert.equal(q(manifest({ results: results(5, 10), bar: { pass: 10, total: 10 } })).gap, 'below_bar');
  // A total that disagrees with the listed results. Mutation checked: drop the length check → qualified.
  assert.equal(q(manifest({ results: results(9, 9), bar: { pass: 9, total: 10 } })).gap, 'below_bar');
  // A result that names no eval result row. Mutation checked: drop the result_id check → qualified.
  const r = results(10, 10); (r[3] as any).result_id = null;
  assert.equal(q(manifest({ results: r })).gap, 'below_bar');
  assert.equal(q(manifest({ bar: null })).gap, 'below_bar');
  assert.equal(q(manifest({ bar: { pass: -1, total: 10 } })).gap, 'below_bar');
  assert.equal(q(manifest({ results: 'all passed' })).gap, 'below_bar');
});

test('the reply no longer lists the qualified version as unchecked', () => {
  assert.deepEqual([...NOT_CHECKED], ['skill_input_contract']);
});
