// D9279 (#9279) — the guard that keeps a recorded conversation out of Customer research
// (`scripts/check-interview-kind.mjs`): every Worker read of discovery_interviews says which kind it means.
import test from 'node:test';
import assert from 'node:assert/strict';
import { unqualifiedReads } from '../../scripts/check-interview-kind.mjs';

test('every read of discovery_interviews filters its kind, names its rows by id, or says why every kind is meant', () => {
  assert.deepEqual(unqualifiedReads().map((r) => `${r.rel}:${r.line}`), []);
});
