/**
 * D10635 part 2 (#10635): a hypothesis cannot be rewritten after its result without the record saying so.
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/hypothesis_versions_10635.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { createHypothesis, updateHypothesis, setHypothesisPlan, addExperiment, setExperimentStatus } from '../src/services/validateWriters.ts';
import { hypothesisVersions } from '../src/services/hypothesisVersions.ts';
import { insertHypothesis, insertHypothesisWithLinks } from '../src/routes/_founder_validate_writes.ts';
import { ensureFillProvenanceSchema } from '../src/services/fills/provenance.ts';
import { undoFill, UNDO_WRITES } from '../src/services/fills/keep.ts';

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS); loadSchema(db);
  db.exec(`INSERT INTO users (id, role, name, email, is_active) VALUES (2, 'founder', 'Ada', 'a@example.invalid', 1), (3, 'founder', 'Bo', 'b@example.invalid', 1);
    INSERT INTO projects (id, name, founder_id) VALUES (1, 'V', 2), (9, 'Other', 3);
    UPDATE users SET founder_id = 2 WHERE id = 2;
    INSERT INTO customer_segments (id, project_id, name, name_norm) VALUES (5, 1, 'Dispatch leads', 'dispatch leads'), (6, 9, 'Foreign', 'foreign');
    INSERT INTO customer_segments (id, project_id, name, name_norm, archived_at) VALUES (7, 1, 'Old', 'old', '2026-01-01')`);
  const env: any = { DB: d1Over(db), ENVIRONMENT: 'test' };
  const at = { projectId: 1, userId: 2 };
  const read = async (id: number) => hypothesisVersions(env, { projectId: 1, hypothesisId: id });
  const marks = async (id: number) => (await read(id)).versions.map((v) => [v.version, v.claim, v.after_results]).reverse();
  return { db, env, at, read, marks };
}
/** A new hypothesis with one experiment, and `set` to change that experiment. */
async function withExperiment(f: ReturnType<typeof fixture>, fields: object = {}) {
  const h = await createHypothesis(f.env, { ...f.at, claim: 'A', ...fields });
  const x = await addExperiment(f.env, { ...f.at, hypothesisId: h.id, title: 'Trial' });
  return { h, set: (status: string, result: string | null) => setExperimentStatus(f.env, { ...f.at, hypothesisId: h.id, experiment_id: x.id, status, result }) };
}

test('the first save is version 1, with every field, who saved it, and before results', async () => {
  const f = fixture();
  const h = await createHypothesis(f.env, { ...f.at, claim: 'A', success_bar: '5 of 12', disproof: 'under 5', deadline: '2026-12-16', window_start: '2026-12-02', target_segment_id: 5 });
  const { versions: [v, ...rest], before_results } = await f.read(h.id);
  assert.equal(rest.length, 0); assert.equal(before_results, 1); assert.match(String(v.saved_at), /^\d{4}-\d\d-\d\d /);
  assert.deepEqual({ ...v, saved_at: null }, { version: 1, claim: 'A', target_segment: { id: 5, name: 'Dispatch leads' }, success_bar: '5 of 12', disproof: 'under 5',
    owner: null, window_start: '2026-12-02', deadline: '2026-12-16', saved_at: null, saved_by: { id: 2, name: 'Ada' }, after_results: false });
});

test('a change after a result is saved, as a new version that says so; version 1 is still the one from before', async () => {
  const f = fixture(); const { h, set } = await withExperiment(f, { success_bar: '5 of 12' });
  await updateHypothesis(f.env, { ...f.at, hypothesisId: h.id, claim: 'B' });
  await set('done', '3 of 12');
  await updateHypothesis(f.env, { ...f.at, hypothesisId: h.id, success_bar: '3 of 12' });
  assert.deepEqual(await f.marks(h.id), [[1, 'A', false], [2, 'B', false], [3, 'B', true]]);
  const out = await f.read(h.id); assert.equal(out.before_results, 2); assert.equal(out.versions[1].success_bar, '5 of 12');
});

test('clearing the result first does not hide the change', async () => {
  const f = fixture(); const { h, set } = await withExperiment(f);
  await set('done', '3 of 12'); await set('planned', null);
  await updateHypothesis(f.env, { ...f.at, hypothesisId: h.id, claim: 'B' });
  assert.deepEqual(await f.marks(h.id), [[1, 'A', false], [2, 'B', true]]);
});

test('a result from before this change counts, and still counts once cleared', async () => {
  for (const clear of [false, true]) {
    const f = fixture(); const { h, set } = await withExperiment(f);
    f.db.exec("UPDATE hypothesis_experiments SET status = 'done', result = 'old result'");
    if (clear) await set('planned', null);
    await updateHypothesis(f.env, { ...f.at, hypothesisId: h.id, claim: 'B' });
    assert.equal((await f.marks(h.id))[1][2], true, `cleared: ${clear}`);
  }
});

test('running, or done with nothing observed, is not a result; nor is another hypothesis\'s', async () => {
  const f = fixture(); const { h, set } = await withExperiment(f); const other = await withExperiment(f);
  await other.set('done', 'won'); await set('running', null); await set('done', '  ');
  f.db.prepare("UPDATE hypothesis_experiments SET status = 'done', result = '  ' WHERE hypothesis_id = ?").run(h.id);
  await updateHypothesis(f.env, { ...f.at, hypothesisId: h.id, claim: 'B' });
  assert.deepEqual(await f.marks(h.id), [[1, 'A', false], [2, 'B', false]]);
});

test('a result recorded while the experiment runs, is stopped or is planned counts too', async () => {
  for (const status of ['running', 'stopped', 'planned']) {
    const f = fixture(); const { h, set } = await withExperiment(f, { success_bar: '5 of 12' });
    await set(status, '3 of 12');
    await updateHypothesis(f.env, { ...f.at, hypothesisId: h.id, success_bar: '3 of 12' });
    assert.deepEqual(await f.marks(h.id), [[1, 'A', false], [2, 'A', true]], status); assert.equal((await f.read(h.id)).before_results, 1);
  }
});

test('a result still counts for its hypothesis once a retried proposal moves the experiment to another', async () => {
  const f = fixture(); const a = await createHypothesis(f.env, { ...f.at, claim: 'A' }); const b = await createHypothesis(f.env, { ...f.at, claim: 'B' });
  const x = await addExperiment(f.env, { ...f.at, hypothesisId: a.id, title: 'Trial', sourceProposalId: 7 });
  await setExperimentStatus(f.env, { ...f.at, hypothesisId: a.id, experiment_id: x.id, status: 'done', result: '3 of 12' });
  await addExperiment(f.env, { ...f.at, hypothesisId: b.id, title: 'Trial', sourceProposalId: 7 });
  await updateHypothesis(f.env, { ...f.at, hypothesisId: a.id, claim: 'A2' });
  assert.deepEqual(await f.marks(a.id), [[1, 'A', false], [2, 'A2', true]]);
});

test('text saved without a version keeps its words, with when, who and order Not recorded', async () => {
  const f = fixture();
  f.db.exec("INSERT INTO hypotheses (id, project_id, code, claim, created_by) VALUES (40, 1, 'H40', 'Old words', 2)");
  assert.deepEqual(await f.read(40), { versions: [], before_results: null });
  await updateHypothesis(f.env, { ...f.at, hypothesisId: 40, claim: 'New words' });
  const { versions: [now, was], before_results } = await f.read(40);
  assert.deepEqual([was.claim, was.saved_at, was.saved_by, was.after_results], ['Old words', null, null, null]);
  assert.deepEqual([now.claim, now.after_results, before_results], ['New words', false, 2]);
  const g = fixture(); // nothing is known to be from before the result
  g.db.exec("INSERT INTO hypotheses (id, project_id, code, claim, has_had_result) VALUES (41, 1, 'H41', 'Old', 1)");
  await updateHypothesis(g.env, { ...g.at, hypothesisId: 41, claim: 'New' });
  assert.deepEqual(await g.marks(41), [[1, 'Old', null], [2, 'New', true]]); assert.equal((await g.read(41)).before_results, null);
});

test('each saved field adds a version; a repeat, the sprint, retiring and Inconclusive do not', async () => {
  const f = fixture(); const h = await createHypothesis(f.env, { ...f.at, claim: 'A' }); let n = 1;
  const count = async () => (await f.read(h.id)).versions.length;
  for (const change of [{ claim: 'B' }, { success_bar: 's' }, { disproof: 'd' }, { deadline: '2026-12-16' }, { window_start: '2026-12-02' }, { target_segment_id: 5 }, { owner_user_id: 2 }]) {
    for (let twice = 0; twice < 2; twice += 1) await updateHypothesis(f.env, { ...f.at, hypothesisId: h.id, ...change });
    n += 1; assert.equal(await count(), n, JSON.stringify(change));
  }
  await setHypothesisPlan(f.env, { ...f.at, hypothesisId: h.id, sprint: 'S1', inconclusive: true });
  await updateHypothesis(f.env, { ...f.at, hypothesisId: h.id, retired: true }); assert.equal(await count(), n);
  await setHypothesisPlan(f.env, { ...f.at, hypothesisId: h.id, owner_user_id: null }); assert.equal(await count(), n + 1);
});

test('a renamed segment does not change what an earlier version says', async () => {
  const f = fixture(); const h = await createHypothesis(f.env, { ...f.at, claim: 'A', target_segment_id: 5 });
  f.db.exec("UPDATE customer_segments SET name = 'Everyone' WHERE id = 5");
  assert.deepEqual((await f.read(h.id)).versions[0].target_segment, { id: 5, name: 'Dispatch leads' });
  f.db.exec("UPDATE customer_segments SET archived_at = '2026-12-01' WHERE id = 5");
  await updateHypothesis(f.env, { ...f.at, hypothesisId: h.id, target_segment_id: 5, claim: 'B' });
  assert.equal((await f.read(h.id)).versions[0].target_segment?.id, 5, 'its own archived segment can be sent back');
});

test('refused: another venture\'s segment, an archived one, a bad date, a window that ends before it starts', async () => {
  const f = fixture(); const h = await createHypothesis(f.env, { ...f.at, claim: 'A', deadline: '2026-12-16' });
  for (const [bad, status] of [[{ target_segment_id: 6 }, 404], [{ target_segment_id: 7 }, 404], [{ target_segment_id: 'x' }, 404], [{ window_start: 'soon' }, 400], [{ window_start: '2026-12-17' }, 400]] as const) {
    await assert.rejects(updateHypothesis(f.env, { ...f.at, hypothesisId: h.id, ...bad }), { status }, JSON.stringify(bad));
    await assert.rejects(createHypothesis(f.env, { ...f.at, claim: 'Z', deadline: '2026-12-16', ...bad }), { status });
  }
  await updateHypothesis(f.env, { ...f.at, hypothesisId: h.id, window_start: '2026-12-16' });
  await assert.rejects(updateHypothesis(f.env, { ...f.at, hypothesisId: h.id, deadline: '2026-12-15' }), { status: 400 });
  assert.equal((await f.read(h.id)).versions.length, 2); assert.equal(f.db.prepare('SELECT COUNT(*) n FROM hypotheses').get()!.n, 1);
});

test('the other ways in: a proposal, its retry, a Pivot, and an undone fill', async () => {
  const f = fixture(); await ensureFillProvenanceSchema(f.env);
  const p = await insertHypothesis(f.env, 1, 'Proposed', 2, 77); await insertHypothesis(f.env, 1, 'Proposed again', 2, 77);
  assert.deepEqual(await f.marks(p.id), [[1, 'Proposed', false], [2, 'Proposed again', false]]);
  const v = await insertHypothesisWithLinks(f.env, { projectId: 1, claim: 'Pivot', userId: 2 }, { painGroupIds: [], direction: 'supports' });
  assert.deepEqual(await f.marks(v.id), [[1, 'Pivot', false]]);
  f.db.exec(`INSERT INTO fill_provenance (id, target_table, target_row_id, target_column, fill_class, written_value, prior_value) VALUES (1, 'hypotheses', ${v.id}, 'claim', 'text', 'Pivot', 'Before')`);
  const fill: any = f.db.prepare('SELECT * FROM fill_provenance WHERE id = 1').get(); const found: any = { fill, write: UNDO_WRITES['hypotheses.claim'], projectId: 1, current: 'Pivot' };
  assert.equal((await undoFill(f.env, 2, found)).ok, true); assert.equal((await undoFill(f.env, 2, found)).ok, false);
  assert.deepEqual(await f.marks(v.id), [[1, 'Pivot', false], [2, 'Before', false]]);
});

test('a saved version cannot be changed, and another venture cannot read it', async () => {
  const f = fixture(); const h = await createHypothesis(f.env, { ...f.at, claim: 'A' });
  for (const set of ["claim = 'Z'", 'after_results = 1', "saved_at = '2020-01-01'"]) assert.throws(() => f.db.exec(`UPDATE hypothesis_versions SET ${set}`), /cannot be changed/);
  assert.deepEqual((await hypothesisVersions(f.env, { projectId: 9, hypothesisId: h.id })).versions, []);
});

test('every statement in the Worker that writes a versioned field goes through the version statements', () => {
  const root = new URL('../src/', import.meta.url);
  const sites: string[] = [];
  for (const file of readdirSync(root, { recursive: true }) as string[]) {
    if (!file.endsWith('.ts')) continue;
    const src = readFileSync(new URL(file, root), 'utf8');
    for (const m of src.matchAll(/UPDATE hypotheses\s+SET ([^`"']*)/g)) {
      if (!/\b(claim|success_bar|disproof|owner_user_id|deadline|window_start|target_segment_id) = /.test(m[1].split('WHERE')[0])) continue;
      if (file.endsWith('fills/keep.ts')) continue; // UNDO_WRITES: run by undoFill, tested above
      sites.push(file); assert.match(src.slice(Math.max(0, m.index - 260), m.index), /versionedHypothesisWrite\(/, file);
    }
    if (/INSERT INTO hypotheses\b/.test(src)) assert.match(file, /_founder_validate_writes\.ts$/);
  }
  assert.equal(sites.length, 4, sites.join(', '));
});
