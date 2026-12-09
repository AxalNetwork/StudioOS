/**
 * D7753 part 3 (#7753) — the console settles every run: the seal's list is measured in UTF-8 bytes before any request
 * (S05's review finding 1 on #9014), and a run closed elsewhere reads Closed, not Outcome uncertain (finding 2). Every
 * record below is invented here; nothing is read from a data file.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_source_imports_settle_7753.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ImportProblem, SEAL_LIMITS, SENTENCES, announcement, buildPlan, createRun, phaseLabel, sealRequest,
} from '../src/pages/research/imports/importRun.js';

const HASH = 'a'.repeat(64);
const bytes = (v) => new TextEncoder().encode(JSON.stringify(v)).byteLength;

/** A checked package of one source with the given record ids (one fact column each). */
function pkgOf(ids) {
  return {
    sha256: 'b'.repeat(64),
    sources: [{
      source_key: 'invented_source', columns: ['field_0'], persons: 0, declared_excluded: 0,
      records: ids.map((id) => ({ provider_record_id: id, stated_row_hash: HASH, cells: [['field_0', 'v']] })),
    }],
  };
}
const CLASSES = { invented_source: { field_0: 'fact' } };
const entriesOf = (ids) => ids.map((id) => ['invented_source', id, HASH]);

/** Ids whose seal body is exactly `target` bytes: `n` ids of `unit` repeated, the last one padded with ASCII. */
function idsAt(target, { n = 4000, unit = 'x', reps = 300 } = {}) {
  const ids = Array.from({ length: n }, (_, i) => `${i}-${unit.repeat(reps)}`);
  const over = target - bytes(sealRequest(entriesOf(ids)));
  assert.ok(over >= 0, 'the base list is under the target');
  ids[n - 1] += 'y'.repeat(over);
  assert.equal(bytes(sealRequest(entriesOf(ids))), target);
  return ids;
}

test('a seal body of exactly the bound plans; one byte more is refused before anything is built or sent', async () => {
  assert.equal(SEAL_LIMITS.bytes, 1_900_000, 'under the Worker\'s 2,000,000-byte seal body');
  const at = idsAt(SEAL_LIMITS.bytes);
  const plan = await buildPlan(pkgOf(at), CLASSES);
  assert.equal(bytes(sealRequest(plan.entries)), SEAL_LIMITS.bytes);
  at[at.length - 1] += 'z';
  await assert.rejects(() => buildPlan(pkgOf(at), CLASSES), (e) => e instanceof ImportProblem && e.code === 'seal_too_large' && e.sentence === SENTENCES.seal_too_large());
  assert.match(SENTENCES.seal_too_large(), /\(1,900,000 bytes\)\. Nothing was sent\.$/);
});

for (const [name, unit] of [['é (2 bytes)', 'é'], ['中 (3 bytes)', '中'], ['an emoji (4 bytes)', '😀']]) {
  test(`ids of ${name} are measured in bytes, not characters`, async () => {
    const ids = Array.from({ length: 4000 }, (_, i) => `${i}-${unit.repeat(200)}`);
    const body = JSON.stringify(sealRequest(entriesOf(ids)));
    assert.ok([...body].length <= SEAL_LIMITS.bytes, 'under the bound in characters (code points)');
    assert.ok(bytes(sealRequest(entriesOf(ids))) > SEAL_LIMITS.bytes, 'over it in bytes');
    await assert.rejects(() => buildPlan(pkgOf(ids), CLASSES), (e) => e?.code === 'seal_too_large');
  });
}

/* ------------------------------------------------------------------ a run settled elsewhere */

const refusal = (status, code, names = {}) => Object.assign(new Error(`refused ${code}`), { status, code, data: { names } });
const lost = () => new Error('Failed to fetch');
const UID = '00000000-0000-4000-8000-000000000001';
const clock = { now: () => 0, sleep: async () => {} };

/** A Worker stub that records every call; `seal` and `run` are given per test. */
function worker({ seal, run }) {
  const calls = [];
  const t = {
    calls,
    async runs() { calls.push('runs'); return { runs: [] }; },
    async openRun() { calls.push('open'); return { run: { uid: UID, status: 'running' }, replayed: false, chunk_bound: { records: 50, bytes: 600_000 } }; },
    async sendChunk(_uid, body) { calls.push(`chunk:${body.chunk_index}`); return { status: 'written' }; },
    async seal(_uid, body) { calls.push('seal'); assert.deepEqual(Object.keys(body), ['expected']); return seal(); },
    async run(_uid, offset = 0) { calls.push(`run:${offset}`); return run(); },
    async reconcile() { calls.push('reconcile'); return {}; },
    async preview() { calls.push('preview'); return { sources: [] }; },
  };
  return t;
}

async function started(t) {
  const plan = await buildPlan(pkgOf(['r1', 'r2', 'r3']), CLASSES);
  const r = createRun({ plan, transport: t, clock, newKey: () => 'k' });
  await r.apply();
  return r;
}

test('a seal refused run_not_open for a run closed elsewhere reads Closed, with no read-back and nothing more sent', async () => {
  const t = worker({ seal: () => { throw refusal(409, 'run_not_open', { status: 'failed' }); }, run: () => assert.fail('no read-back') });
  const r = await started(t);
  assert.equal(r.state.phase, 'closed');
  assert.equal(r.state.sentence, null);
  assert.deepEqual(t.calls, ['runs', 'open', 'chunk:0', 'seal']);
  assert.deepEqual(phaseLabel(r.state), { tone: 'neutral', text: 'Closed · its stored records stay' });
  assert.deepEqual(announcement(r.state), { role: 'status', text: 'This run was closed elsewhere. Its stored records stay.' });
});

test('a seal refused run_not_open naming status complete is read back, never called Closed', async () => {
  const t = worker({
    seal: () => { throw refusal(409, 'run_not_open', { status: 'complete' }); },
    run: () => ({ run: { uid: UID, status: 'complete' }, members: [], members_total: 0, next_offset: null, list_digests: {} }),
  });
  const r = await started(t);
  assert.notEqual(r.state.phase, 'closed');
  assert.deepEqual(t.calls.slice(-2), ['seal', 'run:0'], 'the run is read back after the refusal');
});

test('Reconcile of a run closed elsewhere reads it once, writes nothing and reads Closed', async () => {
  let closed = false;
  const t = worker({
    seal: () => { throw lost(); },
    run: () => ({ run: { uid: UID, status: closed ? 'failed' : 'uncertain', uncertain_chunks: [] }, held_chunks: [0] }),
  });
  const r = await started(t);
  assert.equal(r.state.phase, 'uncertain', 'a seal with no answer leaves the run uncertain');
  closed = true;
  const before = t.calls.length;
  await r.reconcile();
  assert.deepEqual(t.calls.slice(before), ['run:0'], 'one read and no write');
  assert.equal(r.state.phase, 'closed');
});

test('Reconcile of a run still uncertain carries on as before: it seals again', async () => {
  const t = worker({
    seal: () => { throw lost(); },
    run: () => ({ run: { uid: UID, status: 'uncertain', uncertain_chunks: [] }, held_chunks: [0] }),
  });
  const r = await started(t);
  const before = t.calls.length;
  await r.reconcile();
  assert.deepEqual(t.calls.slice(before), ['run:0', 'seal']);
  assert.equal(r.state.phase, 'uncertain');
});
