/**
 * D10107 (#10107, owner's answers 1A and 2A): a directory run stores the verified envelope of its first apply once,
 * refuses another snapshot, leaves an earlier run unrecorded, and the runs read serves what is stored. Synthetic
 * organisations and people only, over the migrated schema.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import directory from '../src/routes/network_directory.ts';
import { APPLY_CONTRACT, APPLY_SCHEMA, recordsDigest } from '../src/services/networkDirectoryApply.ts';
import { PEOPLE_APPLY_CONTRACT } from '../src/services/networkDirectoryPeopleApply.ts';
import { VERSION, buildDirectoryPlan } from '../../scripts/lib/networkDirectoryPlan.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

test.after(removeMigratedDatabases);
const SECRET = `${crypto.randomUUID()}${crypto.randomUUID()}`;
const ORG = '/admin/organisation-apply';
const T1 = '2026-11-20T10:00:00.000Z';
const FIELDS = ['snapshot_sha256', 'snapshot_record_count', 'review_manifest_hash', 'applied_by'];

function fixture() {
  const db = migratedDatabase();
  for (const id of [8, 9]) {
    db.exec(`INSERT INTO users(id,email,name,role,is_active) VALUES (${id},'super-${id}-10107@example.test','Synthetic super admin ${id}','admin',1);
      INSERT INTO super_admins(user_id) VALUES (${id});
      INSERT INTO user_sessions(user_id,jti,factor,assurance_level,last_step_up_at) VALUES (${id},'synthetic-${id}','totp','totp',datetime('now'));`);
  }
  const app = new Hono<any>().route('/api/network/directory', directory);
  app.onError((e, c) => c.json({ error: 'refused' }, (AUTH_ERROR_STATUSES[e.message] || 500) as any));
  const env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
  async function call(path: string, body?: unknown, user = 9, useEnv: any = env) {
    const token = await new SignJWT({ user_id: user, jti: `synthetic-${user}` }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt()
      .setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const pending: Promise<unknown>[] = [];
    const r = await app.request('https://unit.test/api/network/directory' + path,
      { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: body === undefined ? undefined : JSON.stringify(body) },
      useEnv, { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} } as any);
    await Promise.allSettled(pending);
    return { status: r.status, body: await r.json() as any };
  }
  const stored = () => ({ ...(db.prepare(`SELECT ${FIELDS.join(', ')} FROM network_directory_import_runs`).get() as any) });
  const rows = () => Number((db.prepare('SELECT COUNT(*) AS n FROM network_directory_import_rows').get() as any).n);
  /** The same database, running `before(n)` ahead of the nth batch of the call. */
  const beforeBatch = (before: (n: number) => Promise<void> | void) => {
    let n = 0;
    return { ...env, DB: { ...env.DB, prepare: (sql: string) => env.DB.prepare(sql), batch: async (list: unknown[]) => { await before(++n); return env.DB.batch(list); } } };
  };
  return { db, call, stored, rows, beforeBatch };
}

const org = (id: string, name: string) => ({ source: 'airtable_angels', source_record_id: id, observed_at: T1,
  raw_fields: { Name: name, Type: ['VC'], Headquarters: 'Example Region' } });
const row = (id: string) => ({ source: 'airtable_angels', source_record_id: id, entity_kind: 'organization', disposition: 'accept' });
const RECORDS = [org('recOrgA', 'Alpha Example Ventures'), org('recOrgB', 'Beta Example Capital')];
const MANIFEST = { version: 1, rows: [row('recOrgA'), row('recOrgB')] };

async function upload(records: any[] = RECORDS, manifest: any = MANIFEST, contract = APPLY_CONTRACT) {
  const { summary } = buildDirectoryPlan({ records, manifest });
  return { contract, target_environment: 'development', schema: APPLY_SCHEMA, planner_version: VERSION,
    snapshot: { records_sha256: await recordsDigest(records), record_count: records.length },
    plan: { run_uid: summary.run_uid, review_manifest_hash: summary.review_manifest_hash }, manifest, records };
}
const envelope = (u: Awaited<ReturnType<typeof upload>>, by: number) => ({ snapshot_sha256: u.snapshot.records_sha256,
  snapshot_record_count: u.snapshot.record_count, review_manifest_hash: u.plan.review_manifest_hash, applied_by: by });

test('migration: four nullable columns with no default, so an earlier run is not recorded', () => {
  const cols = Object.fromEntries((fixture().db.prepare('PRAGMA table_info(network_directory_import_runs)').all() as any[]).map(c => [c.name, c]));
  for (const name of FIELDS) {
    assert.ok(cols[name], name + ' exists');
    assert.equal(cols[name].notnull, 0, name + ' is nullable');
    assert.equal(cols[name].dflt_value, null, name + ' has no default');
  }
});

test('the first call stores the verified envelope and who applied it; a resume and a replay by someone else change nothing', async () => {
  const f = fixture();
  const body = await upload();
  const first = await f.call(ORG, { ...body, max_batches: 1 }, 9);
  assert.equal(first.status, 202, JSON.stringify(first.body));
  assert.deepEqual(f.stored(), envelope(body, 9), 'stored with the run, before any record');
  assert.equal(f.rows(), 0);
  assert.equal((await f.call(ORG, body, 8)).body.status, 'complete');
  assert.deepEqual(f.stored(), envelope(body, 9), 'a resume by another Super Admin keeps the first');
  assert.equal((await f.call(ORG, body, 8)).body.replayed, true);
  assert.deepEqual(f.stored(), envelope(body, 9), 'so does a replay');
});

test('the same rows in another order name the same run but are another snapshot: refused on a planned and a complete run', async () => {
  const f = fixture();
  const body = await upload();
  const reordered = await upload([...RECORDS].reverse());
  assert.equal(reordered.plan.run_uid, body.plan.run_uid, 'the planner sorts, so the run is the same');
  assert.notEqual(reordered.snapshot.records_sha256, body.snapshot.records_sha256);
  await f.call(ORG, { ...body, max_batches: 1 });
  const planned = await f.call(ORG, reordered, 8);
  assert.equal(planned.status, 409);
  assert.equal(planned.body.error, 'run_snapshot_differs');
  assert.equal(f.rows(), 0, 'no record was written from the other snapshot');
  assert.deepEqual(f.stored(), envelope(body, 9));
  assert.equal((await f.call('/admin/import-runs')).body.runs[0].refusal.code, 'run_snapshot_differs', 'the stopped run says why (#10178)');
  assert.equal((await f.call(ORG, body)).body.status, 'complete', 'the upload it was started with still resumes it');
  const done = await f.call(ORG, reordered);
  assert.equal(done.body.error, 'run_snapshot_differs', 'a complete run is not replayed from another snapshot');
  assert.deepEqual(f.stored(), envelope(body, 9));
});

test('concurrent first applies: the one that lands first is stored, and one from another snapshot stops before any record', async () => {
  for (const same of [true, false]) {
    const f = fixture();
    const winner = await upload();
    const loser = same ? winner : await upload([...RECORDS].reverse());
    // The other apply creates the run after this call read that there was none.
    const late = f.beforeBatch(async (n) => { if (n === 1) assert.equal((await f.call(ORG, { ...winner, max_batches: 1 }, 8)).status, 202); });
    const r = await f.call(ORG, loser, 9, late);
    assert.deepEqual(f.stored(), envelope(winner, 8), 'the first to land stands');
    if (same) assert.equal(r.body.status, 'complete', JSON.stringify(r.body));
    else {
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.equal(r.body.error, 'run_snapshot_differs');
      assert.equal(f.rows(), 0);
    }
  }
});

test('the envelope is stored in the transaction that creates the run: if that batch fails, neither exists', async () => {
  const f = fixture();
  f.db.exec(`CREATE TRIGGER refuse_snapshot BEFORE UPDATE OF snapshot_sha256 ON network_directory_import_runs BEGIN SELECT RAISE(ABORT, 'synthetic'); END`);
  const r = await f.call(ORG, await upload());
  assert.equal(r.body.error, 'apply_batch_failed', JSON.stringify(r.body));
  assert.equal(Number((f.db.prepare('SELECT COUNT(*) AS n FROM network_directory_import_runs').get() as any).n), 0);
});

test('a run from before the columns is resumed but stays not recorded: nothing is backfilled', async () => {
  const f = fixture();
  const body = await upload();
  await f.call(ORG, { ...body, max_batches: 1 });
  f.db.exec(`UPDATE network_directory_import_runs SET ${FIELDS.map(k => k + ' = NULL').join(', ')}`);
  assert.equal((await f.call(ORG, body)).body.status, 'complete');
  assert.deepEqual(f.stored(), Object.fromEntries(FIELDS.map(k => [k, null])));
  const [run] = (await f.call('/admin/import-runs')).body.runs;
  assert.deepEqual(run.not_recorded, ['snapshot_version', ...FIELDS]);
});

test('the runs read serves the stored fields and drops only those from not_recorded', async () => {
  const f = fixture();
  const body = await upload();
  await f.call(ORG, body);
  let [run] = (await f.call('/admin/import-runs')).body.runs;
  assert.deepEqual(Object.fromEntries(FIELDS.map(k => [k, run[k]])), envelope(body, 9));
  assert.deepEqual(run.not_recorded, ['snapshot_version']);
  f.db.exec('UPDATE network_directory_import_runs SET applied_by = NULL');
  [run] = (await f.call('/admin/import-runs')).body.runs;
  assert.deepEqual(run.not_recorded, ['snapshot_version', 'applied_by'], 'each field is named on its own');
});

test('the people contract stores it too', async () => {
  const f = fixture();
  const records = [{ source: 'airtable_angels', source_record_id: 'recPersonA', observed_at: T1, raw_fields: { Name: 'Person Example' } }];
  const manifest = { version: 1, rows: [{ source: 'airtable_angels', source_record_id: 'recPersonA', entity_kind: 'person', disposition: 'accept' }] };
  const body = await upload(records, manifest, PEOPLE_APPLY_CONTRACT);
  const r = await f.call('/admin/people-apply', body, 8);
  assert.equal(r.body.status, 'complete', JSON.stringify(r.body));
  assert.deepEqual(f.stored(), envelope(body, 8));
});
