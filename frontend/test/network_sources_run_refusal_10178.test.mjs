/**
 * D10178 (#10178, owner's answer 1A): the runs board shows a refused run as "Refused: <reason>", apart from a run
 * still planned, and never shows a refusal on a completed run. Every fixture is invented.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/network_sources_run_refusal_10178.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RUN_REFUSAL_WORDS, RUN_STATUS_WORDS, runView } from '../src/pages/admin/networkSourcesModel.js';

const PLANNED = {
  uid: 'run_test_planned', status: 'planned', mapping_version: 'v-test', input_hash: 'sha256:x', started_at: '2026-12-02 09:00:00', completed_at: null,
  refusal: null, planned: { input: 3, accepted: 3, review: 0, skipped: 0 }, applied: { rows: 1, accepted: 1, review: 0, skipped: 0 },
  sources: [{ uid: 'src_a', name: 'Example list A', rows: 1 }], snapshot_version: null, not_recorded: ['snapshot_version', 'completed_at'],
};

test('a refused planned run reads Refused with its reason, never the planned wording', () => {
  const v = runView({ ...PLANNED, refusal: { code: 'apply_batch_failed', at: '2026-12-15 10:00:00' } });
  assert.equal(v.statusWord, 'Refused: a batch failed and was rolled back; earlier batches are kept');
  assert.deepEqual(v.refusal, { code: 'apply_batch_failed', at: '2026-12-15 10:00:00', reason: RUN_REFUSAL_WORDS.apply_batch_failed });
  assert.notEqual(v.statusWord, RUN_STATUS_WORDS.planned);
  assert.equal(v.partial, true, 'the checkpointed counts still show beside the refusal');
});

test('a planned run with no refusal keeps the planned wording; an unknown code still reads Refused, as itself', () => {
  assert.equal(runView(PLANNED).statusWord, 'Planned, not complete');
  assert.equal(runView(PLANNED).refusal, null);
  assert.equal(runView({ ...PLANNED, refusal: { code: 'synthetic_new_code', at: null } }).statusWord, 'Refused: synthetic_new_code');
  for (const bad of [{}, { code: '' }, { code: 7 }, 'apply_batch_failed', []]) {
    assert.equal(runView({ ...PLANNED, refusal: bad }).statusWord, 'Planned, not complete', JSON.stringify(bad));
  }
});

test('a completed run never shows a refusal, whatever the payload holds', () => {
  const v = runView({ ...PLANNED, status: 'complete', completed_at: '2026-12-02 10:00:00', not_recorded: ['snapshot_version'],
    refusal: { code: 'apply_step_failed', at: '2026-12-15 10:00:00' } });
  assert.equal(v.statusWord, 'Complete and read back');
  assert.equal(v.refusal, null);
});

test('every refusal code the Worker can record on a run has a reason on the board', () => {
  const apply = readFileSync(resolve(process.cwd(), 'cloudflare-worker/src/services/networkDirectoryApply.ts'), 'utf8');
  const steps = apply.slice(apply.indexOf('async function applySteps'));
  const codes = new Set([...steps.matchAll(/refuse\(\d+, '([a-z_]+)'/g)].map(m => m[1]));
  if (steps.includes('throw mismatch(')) codes.add('read_back_mismatch');
  assert.ok(codes.size >= 5, 'found the codes: ' + [...codes].join(', '));
  for (const code of codes) assert.ok(Object.hasOwn(RUN_REFUSAL_WORDS, code), code + ' has a reason');
});
