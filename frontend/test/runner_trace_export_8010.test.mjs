/** D8010: the synthetic trace-export fixture set agrees with the exporter's reader, and the offer prototype refuses every wrong binding, path, size and inventory without upgrading a result. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ARCHIVE_VECTORS, OFFER_VECTORS, OUTCOME_VECTORS, SYNTHETIC } from '../../scripts/ci/runners/trace-export-8010/fixtures.mjs';
import { readArchive, runOffer, runOutcome, writeArchives } from '../../scripts/ci/runners/trace-export-8010/consume-fixtures.mjs';
import { TRACE, acceptanceInput } from '../../scripts/ci/runners/trace-export-8010/offer-validator.mjs';

const DIR = 'scripts/ci/runners/trace-export-8010';

test('D8010 the fixture set is synthetic and complete: 17 archive, 34 offer and 11 outcome vectors with unique names', () => {
  assert.equal(SYNTHETIC, true);
  assert.deepEqual([ARCHIVE_VECTORS.length, OFFER_VECTORS.length, OUTCOME_VECTORS.length], [17, 34, 11]);
  const names = [...ARCHIVE_VECTORS.map(v => v[0]), ...OFFER_VECTORS.map(v => v.name), ...OUTCOME_VECTORS.map(v => v.name)];
  assert.equal(new Set(names).size, names.length);
});

test('D8010 every archive vector gets the expected answer from the exporter\'s own ustarReader', () => {
  for (const [name, build, expected] of ARCHIVE_VECTORS) assert.equal(readArchive(build()), expected, name);
  assert.equal(ARCHIVE_VECTORS.filter(v => v[2] === 'accept').length, 3, 'three valid archives, fourteen refusals');
});

test('D8010 every offer vector: the prototype admits only the exporter\'s exact, correctly bound offer', async t => {
  for (const vector of OFFER_VECTORS) await t.test(vector.name, async () => assert.equal(await runOffer(vector), vector.expect));
});

test('D8010 every outcome vector: the real test result, exit and cleanup pass through, evidence can only take acceptance away', () => {
  for (const vector of OUTCOME_VECTORS) {
    const { answer, differs } = runOutcome(vector);
    assert.deepEqual(differs, [], vector.name);
    assert.equal(answer.qualified, false, `${vector.name}: no offer is qualification`);
    if (answer.acceptable) assert.ok(answer.testResult === 'success' && answer.evidence === 'available' && answer.cleanupComplete, vector.name);
  }
  // Missing evidence never turns a failure into a pass, nor a pass into anything but not-acceptable.
  const failed = { result: 'test_failure', category: 'test_failure', code: 4, cleanupComplete: true };
  assert.deepEqual(acceptanceInput({ outcome: failed, observedTest: null, evidence: null }),
    { testResult: 'test_failure', category: 'test_failure', exitCode: 4, cleanupComplete: true, evidence: 'unavailable', evidenceReason: 'evidence_unavailable', acceptable: false, qualified: false });
});

test('D8010 acceptance needs every leg on its own: a success outcome without verified cleanup, or with a different sealed observation, is not acceptable', () => {
  const pass = { result: 'success', category: 'success', code: 0, cleanupComplete: true };
  const sealed = { state: 'admitted', observedTest: { phase: 'test', status: 'success', exitCode: 0 } };
  assert.equal(acceptanceInput({ outcome: pass, observedTest: { status: 'success', exitCode: 0 }, evidence: sealed }).acceptable, true);
  assert.equal(acceptanceInput({ outcome: { ...pass, cleanupComplete: false }, observedTest: { status: 'success', exitCode: 0 }, evidence: sealed }).acceptable, false, 'unverified cleanup');
  for (const observedTest of [{ status: 'unknown', exitCode: 0 }, { status: 'success', exitCode: 1 }, null]) {
    const answer = acceptanceInput({ outcome: pass, observedTest, evidence: sealed });
    assert.deepEqual([answer.evidence, answer.evidenceReason, answer.acceptable], ['unavailable', 'evidence_outcome_conflict', false], JSON.stringify(observedTest));
  }
});

test('D8010 the prototype admits the same trace names as the exporter: one pattern in both sources', () => {
  const exporter = readFileSync('scripts/ci/runners/trace-exporter.mjs', 'utf8');
  assert.ok(exporter.includes(`const TRACE = ${TRACE.toString()};`), 'offer-validator TRACE must equal trace-exporter TRACE');
});

test('D8010 the consumer CLI reports synthetic counts, claims nothing live and exits 0', () => {
  const run = spawnSync(process.execPath, [`${DIR}/consume-fixtures.mjs`], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^SYNTHETIC trace-export fixtures \(D8010\): 17 archive, 34 offer, 11 outcome vectors; 62 matched, 0 mismatched\.$/m);
  assert.match(run.stdout, /No live trace export, host-loss cleanup or pilot acceptance is claimed/);
});

test('D8010 --write produces byte-identical vectors and manifest on every run and never overwrites a directory', t => {
  const root = mkdtempSync(join(tmpdir(), 'fixtures-8010-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const a = writeArchives(join(root, 'a')), b = writeArchives(join(root, 'b'));
  assert.deepEqual(a, b);
  assert.equal(readFileSync(join(root, 'a', 'manifest.json'), 'utf8'), readFileSync(join(root, 'b', 'manifest.json'), 'utf8'));
  assert.equal(a.synthetic, true);
  assert.equal(a.vectors.length, 17);
  assert.ok(a.vectors.every(v => /^[a-f0-9]{64}$/.test(v.sha256)));
  assert.throws(() => writeArchives(join(root, 'a')), e => e.code === 'EEXIST');
});

test('D8010 the prototype stays a prototype: no engine call, network or shared runner file is touched from its folder', () => {
  for (const name of ['offer-validator.mjs', 'consume-fixtures.mjs', 'fixtures.mjs']) {
    const src = readFileSync(`${DIR}/${name}`, 'utf8');
    assert.doesNotMatch(src, /docker|fetch\(|https?:\/\/|process\.env/, name);
  }
});
