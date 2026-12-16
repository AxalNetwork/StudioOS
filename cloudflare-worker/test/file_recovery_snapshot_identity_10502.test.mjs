/** #10502: run the synthetic-only snapshot identity regression in the standard Worker test runner, as D6428 does. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
test('file recovery: a manifest for another snapshot is refused before any object is read (#10502)', () => {
  const r = spawnSync('python3', ['scripts/file_recovery_snapshot_identity_10502_test.py'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
