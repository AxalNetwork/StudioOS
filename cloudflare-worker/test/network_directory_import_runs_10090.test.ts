/** D10090 (#10090): the Super Admin read of the directory's import runs, over the migrated schema. Synthetic runs and sources only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import directory from '../src/routes/network_directory.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

test.after(removeMigratedDatabases);
const SECRET = 'synthetic-10090-import-runs-secret-'.repeat(3);
const MARKER = 'PLANTED-10090-PRIVATE-MARKER';

/** A member 1, a plain admin 8 and a Super Admin 9, each with a stepped-up session; two synthetic sources. */
function fixture(envExtra: Record<string, unknown> = {}) {
  const db = migratedDatabase();
  db.exec(`
    INSERT INTO users(id,email,name,role,is_active) VALUES
      (1,'member-10090@example.test','Synthetic member','founder',1),
      (8,'admin-10090@example.test','Synthetic admin','admin',1),
      (9,'super-10090@example.test','Synthetic super admin','admin',1);
    INSERT INTO super_admins(user_id) VALUES (9);
    INSERT INTO network_directory_sources(uid,name,url) VALUES
      ('src-b','Synthetic source B','https://example.org/b'), ('src-a','Synthetic source A','https://example.org/a');
  `);
  for (const id of [1, 8, 9]) db.prepare(`INSERT INTO user_sessions(user_id,jti,factor,assurance_level,last_step_up_at) VALUES (?,?,'totp','totp',datetime('now'))`).run(id, 'synthetic-' + id);
  const app = new Hono<any>().route('/api/network/directory', directory);
  app.onError((e, c) => c.json({ error: 'refused' }, (AUTH_ERROR_STATUSES[e.message] || 500) as any));
  const env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', ...envExtra } as any;
  async function call(path: string, who: number | null = 9) {
    const headers: Record<string, string> = {};
    if (who !== null) headers.Authorization = 'Bearer ' + await new SignJWT({ user_id: who, jti: 'synthetic-' + who })
      .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const r = await app.request('https://unit.test/api/network/directory' + path, { headers }, env,
      { waitUntil() {}, passThroughOnException() {} } as any);
    const text = await r.text();
    return { status: r.status, text, body: JSON.parse(text) as any };
  }
  let seq = 0;
  /** A run with its plan counts; `rows` are checkpoints written by the apply, as [source, disposition]. */
  function run(uid: string, createdAt: string, plan: [number, number, number], rows: [string, string][] = [], completedAt: string | null = null) {
    db.prepare(`INSERT INTO network_directory_import_runs(uid,planner_version,input_hash,input_count,accepted_count,review_count,skipped_count,status,created_at,completed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(uid, 'directory-plan-v-synthetic', 'sha256:' + uid, plan[0] + plan[1] + plan[2], plan[0], plan[1], plan[2],
      completedAt ? 'complete' : 'planned', createdAt, completedAt);
    for (const [source, disposition] of rows) {
      const rec = 'rec-' + (++seq);
      db.prepare(`INSERT INTO network_directory_source_records(uid,source_uid,external_record_id,content_hash,decision_hash,disposition,observed_at)
        VALUES (?,?,?,?,?,?,'2026-12-01T00:00:00.000Z')`).run(rec, source, 'ext-' + seq, 'c' + seq, 'd' + seq, disposition);
      db.prepare(`INSERT INTO network_directory_private_sources(source_record_uid,raw_json) VALUES (?,?)`).run(rec, JSON.stringify({ Email: MARKER + '@example.test' }));
      db.prepare(`INSERT INTO network_directory_import_rows(run_uid,row_key,source_record_uid,observed_at) VALUES (?,?,?,'2026-12-01T00:00:00.000Z')`).run(uid, 'row-' + seq, rec);
    }
  }
  return { db, call, run };
}

test('gate: only a Super Admin on HQ reads import runs; a member, a plain admin, no session and a branch deployment are refused', async () => {
  const f = fixture();
  f.run('run-1', '2026-12-01 10:00:00', [1, 0, 0], [['src-a', 'accept']], '2026-12-01 10:05:00');
  assert.equal((await f.call('/admin/import-runs', null)).status, 401);
  for (const who of [1, 8]) {
    const r = await f.call('/admin/import-runs', who);
    assert.equal(r.status, 403, `user ${who} is refused`);
    assert.equal(r.body.runs, undefined);
  }
  assert.equal((await f.call('/admin/import-runs', 9)).status, 200);
  // A branch's deployment never reads HQ's directory runs, even as a Super Admin.
  const branch = fixture({ BRANCH_CODE: 'synthbranch' });
  branch.run('run-1', '2026-12-01 10:00:00', [1, 0, 0], [['src-a', 'accept']], '2026-12-01 10:05:00');
  const refused = await branch.call('/admin/import-runs', 9);
  assert.equal(refused.status, 403);
  assert.equal(refused.body.runs, undefined);
});

/** What a run's first apply stores (#10107); a run inserted without them reads as not recorded. */
const ENVELOPE = ['snapshot_sha256', 'snapshot_record_count', 'review_manifest_hash', 'applied_by'];

test('empty: no run recorded answers an empty list and a true zero total, not an error', async () => {
  const f = fixture();
  const r = await f.call('/admin/import-runs');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { runs: [], total: 0, next_after: null });
});

test('populated: planned and checkpointed counts, sources from the checkpoints, and unstored fields named, never zeroed', async () => {
  const f = fixture();
  f.run('run-old', '2026-12-01 10:00:00', [2, 1, 1], [['src-a', 'accept'], ['src-b', 'accept'], ['src-a', 'review'], ['src-b', 'skip']], '2026-12-01 10:05:00');
  f.run('run-new', '2026-12-02 09:00:00', [3, 0, 2]);
  const r = await f.call('/admin/import-runs');
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 2);
  assert.deepEqual(r.body.runs.map((x: any) => x.uid), ['run-new', 'run-old'], 'newest first');
  const [fresh, done] = r.body.runs;
  assert.deepEqual(done, {
    uid: 'run-old', status: 'complete', mapping_version: 'directory-plan-v-synthetic', input_hash: 'sha256:run-old',
    started_at: '2026-12-01 10:00:00', completed_at: '2026-12-01 10:05:00', refusal: null,
    planned: { input: 4, accepted: 2, review: 1, skipped: 1 },
    applied: { rows: 4, accepted: 2, review: 1, skipped: 1 },
    sources: [{ uid: 'src-a', name: 'Synthetic source A', rows: 2 }, { uid: 'src-b', name: 'Synthetic source B', rows: 2 }],
    snapshot_version: null, snapshot_sha256: null, snapshot_record_count: null, review_manifest_hash: null, applied_by: null,
    not_recorded: ['snapshot_version', ...ENVELOPE],
  });
  // A planned run with no checkpoint yet: its plan counts stand, and what it has not recorded says so.
  assert.deepEqual(fresh.planned, { input: 5, accepted: 3, review: 0, skipped: 2 });
  assert.deepEqual(fresh.applied, { rows: 0, accepted: 0, review: 0, skipped: 0 });
  assert.equal(fresh.sources, null, 'no checkpoint names no source');
  assert.equal(fresh.completed_at, null);
  assert.deepEqual(fresh.not_recorded, ['snapshot_version', ...ENVELOPE, 'completed_at', 'sources']);
  // Counts and source names only.
  assert.ok(!r.text.includes(MARKER), 'no private source cell');
  assert.ok(!/ext-\d|rec-\d|row-\d/.test(r.text), 'no record or row reference');
});

test('paging: newest first by (started, uid), a cursor continues after the last run, and bad input is refused', async () => {
  const f = fixture();
  f.run('run-b', '2026-12-01 10:00:00', [1, 0, 0]);
  f.run('run-a', '2026-12-01 10:00:00', [1, 0, 0]);
  f.run('run-c', '2026-12-03 10:00:00', [1, 0, 0]);
  const first = await f.call('/admin/import-runs?limit=2');
  assert.deepEqual(first.body.runs.map((x: any) => x.uid), ['run-c', 'run-b']);
  assert.equal(first.body.next_after, 'run-b');
  assert.equal(first.body.total, 3);
  const second = await f.call('/admin/import-runs?limit=2&after=run-b');
  assert.deepEqual(second.body.runs.map((x: any) => x.uid), ['run-a'], 'a tie on the start time pages by uid');
  assert.equal(second.body.next_after, null);
  for (const [q, code] of [['limit=0', 'invalid_limit'], ['limit=51', 'invalid_limit'], ['limit=x', 'invalid_limit'],
    ['after=bad%20uid', 'invalid_cursor'], ['after=run-unknown', 'invalid_cursor']] as const) {
    const r = await f.call('/admin/import-runs?' + q);
    assert.equal(r.status, 400, q);
    assert.equal(r.body.error, code, q);
    assert.equal(r.body.runs, undefined, q);
  }
});

test('unreadable store: a missing run table answers 503 import_runs_unavailable, never an empty list', async () => {
  const f = fixture();
  f.db.exec('PRAGMA foreign_keys=OFF; DROP TABLE network_directory_import_rows; DROP TABLE network_directory_import_runs;');
  const r = await f.call('/admin/import-runs');
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'import_runs_unavailable');
  assert.equal(r.body.runs, undefined);
  assert.equal(r.body.total, undefined);
});
