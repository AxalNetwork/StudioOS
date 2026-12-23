/**
 * D10178 (#10178, owner's answer 1A): a refused directory apply records its last refusal on the run, a later
 * successful call clears it, a completed run is never overwritten, and the runs read serves it. Synthetic
 * organisations only, over the migrated schema.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import directory from '../src/routes/network_directory.ts';
import { APPLY_CONTRACT, APPLY_SCHEMA, recordsDigest } from '../src/services/networkDirectoryApply.ts';
import { VERSION, buildDirectoryPlan } from '../../scripts/lib/networkDirectoryPlan.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

test.after(removeMigratedDatabases);
const SECRET = `${crypto.randomUUID()}${crypto.randomUUID()}`;
const PATH = '/admin/organisation-apply';
const T1 = '2026-11-20T10:00:00.000Z';
const T2 = '2026-11-21T10:00:00.000Z';

function fixture() {
  const db = migratedDatabase();
  db.exec(`INSERT INTO users(id,email,name,role,is_active) VALUES (9,'super-10178@example.test','Synthetic super admin','admin',1);
    INSERT INTO super_admins(user_id) VALUES (9);`);
  db.prepare(`INSERT INTO user_sessions(user_id,jti,factor,assurance_level,last_step_up_at) VALUES (9,'synthetic-9','totp','totp',datetime('now'))`).run();
  const app = new Hono<any>().route('/api/network/directory', directory);
  app.onError((e, c) => c.json({ error: 'refused' }, (AUTH_ERROR_STATUSES[e.message] || 500) as any));
  const env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
  async function call(path: string, method = 'POST', body?: unknown, useEnv: any = env) {
    const token = await new SignJWT({ user_id: 9, jti: 'synthetic-9' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
      .sign(new TextEncoder().encode(SECRET));
    const pending: Promise<unknown>[] = [];
    const r = await app.request('https://unit.test/api/network/directory' + path,
      { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body === undefined ? undefined : JSON.stringify(body) },
      useEnv, { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} } as any);
    await Promise.allSettled(pending);
    return { status: r.status, body: await r.json() as any };
  }
  const run = () => ({ ...(db.prepare('SELECT status, last_refusal_code AS code, last_refused_at AS at FROM network_directory_import_runs').get() as any) });
  /** The same database, with a hook on each prepared SQL and a count of refusal writes. */
  function hooked(onPrepare: (sql: string) => void = () => {}, onBatch: (n: number) => void = () => {}) {
    const seen = { record: 0, clear: 0 };
    let batches = 0;
    const DB = { ...env.DB,
      prepare: (sql: string) => {
        if (sql.includes('SET last_refusal_code = ?')) seen.record++;
        if (sql.includes('SET last_refusal_code = NULL')) seen.clear++;
        onPrepare(sql);
        return env.DB.prepare(sql);
      },
      batch: async (list: unknown[]) => { onBatch(++batches); return env.DB.batch(list); } };
    return { env: { ...env, DB }, seen };
  }
  return { db, env, call, run, hooked };
}

const org = (id: string, name: string, observedAt = T1) => ({ source: 'airtable_angels', source_record_id: id, observed_at: observedAt,
  raw_fields: { Name: name, Type: ['VC'], Headquarters: 'Example Region', LinkedIn: `https://www.linkedin.com/company/${id.toLowerCase()}` } });
const row = (id: string, disposition = 'accept') => ({ source: 'airtable_angels', source_record_id: id, entity_kind: 'organization', disposition });
const THREE = [org('recOrgA', 'Alpha Example Ventures'), org('recOrgB', 'Beta Example Capital'), org('recOrgC', 'Gamma Example Partners')];
const MANIFEST = { version: 1, rows: [row('recOrgA'), row('recOrgB'), row('recOrgC', 'skip')] };

async function upload(records: any[] = THREE, manifest: any = MANIFEST, over: Record<string, unknown> = {}) {
  const plan = buildDirectoryPlan({ records, manifest });
  return { contract: APPLY_CONTRACT, target_environment: 'development', schema: APPLY_SCHEMA, planner_version: VERSION,
    snapshot: { records_sha256: await recordsDigest(records), record_count: records.length },
    plan: { run_uid: plan.summary.run_uid, review_manifest_hash: plan.summary.review_manifest_hash }, manifest, records, ...over };
}

test('migration: both columns are nullable, added to the existing run table, and the status CHECK is unchanged', () => {
  const f = fixture();
  const cols = Object.fromEntries((f.db.prepare('PRAGMA table_info(network_directory_import_runs)').all() as any[]).map(c => [c.name, c]));
  for (const name of ['last_refusal_code', 'last_refused_at']) {
    assert.ok(cols[name], name + ' exists');
    assert.equal(cols[name].notnull, 0, name + ' is nullable');
    assert.equal(cols[name].dflt_value, null, name + ' has no default');
  }
  const ddl = (f.db.prepare("SELECT sql FROM sqlite_master WHERE name='network_directory_import_runs'").get() as any).sql;
  assert.match(ddl, /CHECK \(status IN \('planned', 'complete'\)\)/, 'no failed status was added (1A, not 1B)');
});

test('a refused call records its code and time on the planned run, once, and the runs read serves it', async () => {
  const f = fixture();
  const body = await upload();
  assert.equal((await f.call(PATH, 'POST', { ...body, max_batches: 2 })).status, 202);
  assert.deepEqual(f.run(), { status: 'planned', code: null, at: null }, 'an in-progress run has no refusal');

  const failing = f.hooked(() => {}, n => { if (n === 1) throw new Error('synthetic batch failure quoting Alpha Example Ventures'); });
  const refused = await f.call(PATH, 'POST', body, failing.env);
  assert.equal(refused.body.error, 'apply_batch_failed', JSON.stringify(refused.body));
  assert.equal(failing.seen.record, 1, 'one refusal write per refused call');
  const stored = f.run();
  assert.equal(stored.status, 'planned');
  assert.equal(stored.code, 'apply_batch_failed');
  assert.match(stored.at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

  const runs = await f.call('/admin/import-runs', 'GET');
  assert.equal(runs.status, 200);
  assert.deepEqual(runs.body.runs[0].refusal, { code: 'apply_batch_failed', at: stored.at });
  assert.doesNotMatch(JSON.stringify(runs.body), /Alpha Example/, 'the stored refusal is a code, never the thrown text');
});

test('a later successful call clears the refusal: an in-progress call and a completing call alike', async () => {
  const f = fixture();
  const body = await upload();
  assert.equal((await f.call(PATH, 'POST', { ...body, max_batches: 1 })).status, 202);
  f.db.exec("UPDATE network_directory_import_runs SET last_refusal_code='apply_batch_failed', last_refused_at='2026-12-15 10:00:00'");
  const part = await f.call(PATH, 'POST', { ...body, max_batches: 1 });
  assert.equal(part.body.status, 'in_progress', JSON.stringify(part.body));
  assert.deepEqual(f.run(), { status: 'planned', code: null, at: null }, 'an in-progress call that applied a batch clears it');

  f.db.exec("UPDATE network_directory_import_runs SET last_refusal_code='apply_step_failed', last_refused_at='2026-12-15 11:00:00'");
  const done = await f.call(PATH, 'POST', body);
  assert.equal(done.body.status, 'complete', JSON.stringify(done.body));
  assert.deepEqual(f.run(), { status: 'complete', code: null, at: null }, 'completion clears it');
  assert.equal((await f.call('/admin/import-runs', 'GET')).body.runs[0].refusal, null);
});

test('a completed run is never overwritten by a later refusal, and the read never shows one on it', async () => {
  const f = fixture();
  const body = await upload();
  assert.equal((await f.call(PATH, 'POST', body)).body.status, 'complete');
  // A replay whose read-back no longer reconciles is refused, but the run stays complete and unrefused.
  f.db.exec('DELETE FROM network_directory_private_sources');
  const r = await f.call(PATH, 'POST', body);
  assert.equal(r.body.error, 'read_back_mismatch', JSON.stringify(r.body));
  assert.deepEqual(f.run(), { status: 'complete', code: null, at: null });
  // Even a stray value on a complete run is not served as a refusal.
  f.db.exec("UPDATE network_directory_import_runs SET last_refusal_code='apply_step_failed', last_refused_at='2026-12-15 10:00:00'");
  assert.equal((await f.call('/admin/import-runs', 'GET')).body.runs[0].refusal, null);
});

test('refusals before the apply touch no run: an unplanned run records nothing, and a stale upload leaves another run as it was', async () => {
  const f = fixture();
  // Planned first run, refused at its first batch: the run row is never created, so nothing is recorded.
  const first = f.hooked(() => {}, () => { throw new Error('synthetic'); });
  const r = await f.call(PATH, 'POST', await upload(), first.env);
  assert.equal(r.body.error, 'apply_batch_failed');
  assert.equal((f.db.prepare('SELECT COUNT(*) AS n FROM network_directory_import_runs').get() as any).n, 0);

  // A refusal from the envelope or the re-plan (here a stale plan) is about the upload, not the run it names.
  const body = await upload();
  assert.equal((await f.call(PATH, 'POST', { ...body, max_batches: 1 })).status, 202);
  const stale = await f.call(PATH, 'POST', { ...body, plan: { ...body.plan, review_manifest_hash: 'f'.repeat(64) } });
  assert.equal(stale.body.error, 'plan_stale');
  assert.deepEqual(f.run(), { status: 'planned', code: null, at: null });
});

test('a refusal the apply raises on its own checks is recorded too, and the latest replaces the earlier', async () => {
  const f = fixture();
  const body = await upload([org('recOrgA', 'Alpha Example Ventures')], { version: 1, rows: [row('recOrgA')] });
  assert.equal((await f.call(PATH, 'POST', { ...body, max_batches: 1 })).status, 202);
  // A newer observation of the same row lands elsewhere: this upload's review is stale.
  f.db.prepare(`INSERT INTO network_directory_source_records(uid,source_uid,external_record_id,content_hash,decision_hash,disposition,observed_at)
    VALUES ('rec-newer','airtable_angels','recOrgA','c','d','review',?)`).run(T2);
  const stale = await f.call(PATH, 'POST', body);
  assert.equal(stale.body.error, 'manifest_stale', JSON.stringify(stale.body));
  assert.equal(f.run().code, 'manifest_stale');
  const again = f.hooked(() => {}, () => { throw new Error('synthetic'); });
  f.db.exec("DELETE FROM network_directory_source_records WHERE uid='rec-newer'");
  assert.equal((await f.call(PATH, 'POST', body, again.env)).body.error, 'apply_batch_failed');
  assert.equal(f.run().code, 'apply_batch_failed', 'the last refusal is the one kept');
});

test('a refusal that cannot be recorded still leaves as the same refusal', async () => {
  const f = fixture();
  const body = await upload();
  assert.equal((await f.call(PATH, 'POST', { ...body, max_batches: 1 })).status, 202);
  const both = f.hooked(sql => { if (sql.includes('SET last_refusal_code = ?')) throw new Error('synthetic record failure'); },
    () => { throw new Error('synthetic batch failure'); });
  const r = await f.call(PATH, 'POST', body, both.env);
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'apply_batch_failed');
  assert.deepEqual(f.run(), { status: 'planned', code: null, at: null });
});
