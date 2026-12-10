/**
 * #10111 (#7753 follow-up) — a seal never overwrites a run that stopped being open after the seal read it. A close (`failed`)
 * or another tab's seal that commits in that window stays; the late seal writes nothing, leaves no `sealed` audit row,
 * and answers 409 `run_not_open` naming the status the run is in now, which the console reads as Closed (or reads back
 * a `complete` run). Invented records only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/research_source_seal_close_race_10111.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AUDIT_ACTIONS, reconcileImportRun, sealImportRun } from '../src/services/researchSourceImports.ts';
import { membershipDigest, openRun, sealRun, writeChunk, type SourceRecordInput } from '../src/services/researchSourceRecords.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'research-source-seal-race-'));
const seedPath = join(scratch, 'schema.sqlite');
const seed = new DatabaseSync(seedPath, SCHEMA_OPTIONS);
loadSchema(seed); seed.close();
after(() => rmSync(scratch, { recursive: true, force: true }));

const SUPER = 1;
const NOW = new Date('2026-12-09T13:00:00Z');
const S = 'invented_seal_race';
const COLUMNS = ['name', 'website'];
const CLASSES = { [S]: { name: { class: 'fact' }, website: { class: 'fact' } } };
const RECORDS: SourceRecordInput[] = [
  { source_key: S, provider_record_id: 'r1', stated_row_hash: 'h1', captured_at: '2026-12-01', cells: [['name', 'Example One'], ['website', 'https://one.example.org']] },
  { source_key: S, provider_record_id: 'r2', stated_row_hash: 'h2', captured_at: '2026-12-01', cells: [['name', 'Example Two'], ['website', 'https://two.example.org']] },
];
const EXPECTED = { expected: RECORDS.map((r) => [S, r.provider_record_id, r.stated_row_hash]) };

let n = 0;
async function fixture(startStatus: 'running' | 'partial' | 'uncertain') {
  const file = join(scratch, `case-${++n}.sqlite`);
  copyFileSync(seedPath, file);
  const db = new DatabaseSync(file, SCHEMA_OPTIONS);
  db.prepare('INSERT INTO users(id, email, name, role) VALUES (?, ?, ?, ?)').run(SUPER, 'super@synthetic.invalid', 'Sam Super', 'admin');
  const DB = d1Over(db) as any;
  const env = { DB, JWT_SECRET: 'synthetic-seal-race-only'.repeat(3), ENVIRONMENT: 'test' } as any;
  const manifest = { sources: [{ source_key: S, columns: COLUMNS, expected_records: RECORDS.length,
    expected_cells: RECORDS.length * COLUMNS.length, digest: await membershipDigest(RECORDS) }] };
  const run = await openRun(DB, { idempotencyKey: `synthetic-seal-race-${n}`, actorUserId: SUPER, payloadSha256: 'c'.repeat(64),
    hashRecipeId: null, manifest: manifest as any, columnClasses: CLASSES as any, now: NOW });
  await writeChunk(DB, env, { runUid: run.run_uid, chunkIndex: 0, records: RECORDS, now: NOW } as any);
  db.prepare('UPDATE research_source_runs SET status = ? WHERE uid = ?').run(startStatus, run.run_uid);
  const status = () => ({ ...(db.prepare('SELECT status, verified_at FROM research_source_runs WHERE uid = ?').get(run.run_uid) as any) });
  const sealedRows = () => (db.prepare('SELECT COUNT(*) AS n FROM admin_audit_log WHERE action = ?').get(AUDIT_ACTIONS.sealed) as any).n;
  /** The same DB, except that `before` commits just ahead of the first batch the seal sends: after its read, before its write. */
  const racing = (before: () => Promise<unknown>) => {
    let fired = false;
    return { ...DB, prepare: (q: string) => DB.prepare(q),
      batch: async (stmts: unknown[]) => { if (!fired) { fired = true; await before(); } return DB.batch(stmts); } };
  };
  return { db, DB, env, uid: run.run_uid, status, sealedRows, racing };
}

const audits = (f: { db: DatabaseSync }) => (f.db.prepare('SELECT action FROM admin_audit_log ORDER BY id').all() as any[]).map((r) => r.action);

const refusal = async (p: Promise<unknown>) => { try { await p; } catch (e: any) { return { status: e.status, code: e.code, detail: e.detail }; } return null; };

test('a close that commits while the seal reads stays closed; the seal writes nothing and names failed', async () => {
  const f = await fixture('partial');
  const raced = f.racing(() => reconcileImportRun(f.DB, f.env, SUPER, f.uid, { action: 'close' }, NOW));
  const r = await refusal(sealImportRun(raced as any, f.env, SUPER, f.uid, EXPECTED, NOW));
  assert.deepEqual(r, { status: 409, code: 'run_not_open', detail: { status: 'failed' } });
  assert.deepEqual(f.status(), { status: 'failed', verified_at: null });
  assert.equal(f.sealedRows(), 0, 'no sealed audit row for a seal that did not happen');
});

test('a close of an uncertain run is not undone by a late seal either', async () => {
  const f = await fixture('uncertain');
  const raced = f.racing(() => reconcileImportRun(f.DB, f.env, SUPER, f.uid, { action: 'close' }, NOW));
  const r = await refusal(sealImportRun(raced as any, f.env, SUPER, f.uid, EXPECTED, NOW));
  assert.equal(r?.code, 'run_not_open');
  assert.equal(f.status().status, 'failed');
});

test('another tab sealed first: the late seal names complete, so the console reads the run back', async () => {
  const f = await fixture('running');
  const raced = f.racing(() => sealImportRun(f.DB, f.env, SUPER, f.uid, EXPECTED, NOW));
  const r = await refusal(sealImportRun(raced as any, f.env, SUPER, f.uid, EXPECTED, NOW));
  assert.deepEqual(r, { status: 409, code: 'run_not_open', detail: { status: 'complete' } });
  assert.equal(f.status().status, 'complete');
  assert.equal(f.sealedRows(), 1, 'one sealed audit row: the seal that happened');
});

test('with no race the seal writes its status and one audit row, as before', async () => {
  const f = await fixture('running');
  const out = await sealImportRun(f.DB, f.env, SUPER, f.uid, EXPECTED, NOW) as any;
  assert.equal(out.status, 'complete');
  assert.deepEqual(f.status(), { status: 'complete', verified_at: NOW.toISOString() });
  assert.equal(f.sealedRows(), 1);
});

test('the store seal (sealRun) never reopens a run closed after its read', async () => {
  const f = await fixture('running');
  const raced = { ...f.DB, prepare: (q: string) => {
    const st = f.DB.prepare(q);
    if (!/^UPDATE research_source_runs SET status/.test(q.trim())) return st;
    return { bind: (...a: unknown[]) => { const b = st.bind(...a); return { ...b, run: async () => {
      f.db.prepare(`UPDATE research_source_runs SET status = 'failed' WHERE uid = ?`).run(f.uid);
      return b.run();
    } }; } };
  } };
  await sealRun(raced as any, f.uid, NOW);
  assert.equal(f.status().status, 'failed');
});

test('every open status still seals: a partial run and an uncertain one with no race write their status', async () => {
  for (const start of ['partial', 'uncertain'] as const) {
    const f = await fixture(start);
    const out = await sealImportRun(f.DB, f.env, SUPER, f.uid, EXPECTED, NOW) as any;
    assert.equal(f.status().status, out.status, `${start}: the seal wrote what it answered`);
    assert.equal(f.sealedRows(), 1, `${start}: one sealed audit row`);
  }
});

test('seal first, close after: a run the seal left partial closes to failed; a complete one refuses the close', async () => {
  const p = await fixture('running');
  // r2 never reached this run: the seal names it missing and answers partial.
  p.db.prepare(`DELETE FROM research_source_run_records WHERE run_uid = ? AND provider_record_id = 'r2'`).run(p.uid);
  assert.equal(((await sealImportRun(p.DB, p.env, SUPER, p.uid, EXPECTED, NOW)) as any).status, 'partial');
  const closed = await reconcileImportRun(p.DB, p.env, SUPER, p.uid, { action: 'close' }, NOW) as any;
  assert.equal(closed.run.status, 'failed');
  assert.equal(p.status().status, 'failed');
  assert.deepEqual(audits(p).slice(-2), [AUDIT_ACTIONS.sealed, AUDIT_ACTIONS.reconciled]);

  const c = await fixture('running');
  assert.equal(((await sealImportRun(c.DB, c.env, SUPER, c.uid, EXPECTED, NOW)) as any).status, 'complete');
  const r = await refusal(reconcileImportRun(c.DB, c.env, SUPER, c.uid, { action: 'close' }, NOW));
  assert.deepEqual(r, { status: 409, code: 'run_not_reconcilable', detail: { status: 'complete' } });
  assert.deepEqual(c.status(), { status: 'complete', verified_at: NOW.toISOString() });
  assert.equal(c.sealedRows(), 1);
  assert.equal(audits(c).filter((a) => a === AUDIT_ACTIONS.reconciled).length, 0, 'a refused close writes no reconcile row');
});

test('a seal that commits while the close reads wins: the close answers run_changed and the run stays complete', async () => {
  const f = await fixture('partial');
  const raced = f.racing(() => sealImportRun(f.DB, f.env, SUPER, f.uid, EXPECTED, NOW));
  const r = await refusal(reconcileImportRun(raced as any, f.env, SUPER, f.uid, { action: 'close' }, NOW));
  assert.deepEqual(r, { status: 409, code: 'run_changed', detail: { status: 'partial' } });
  assert.deepEqual(f.status(), { status: 'complete', verified_at: NOW.toISOString() });
  assert.equal(f.sealedRows(), 1);
  assert.equal(audits(f).filter((a) => a === AUDIT_ACTIONS.reconciled).length, 0, 'no reconcile row for a close that did not happen');
});

test('a reseal of a complete run stays harmless: the store answers its read-back and keeps the run as sealed', async () => {
  const f = await fixture('running');
  const SEALED_AT = new Date('2026-12-09T12:00:00Z');
  assert.equal(((await sealImportRun(f.DB, f.env, SUPER, f.uid, EXPECTED, SEALED_AT)) as any).status, 'complete');
  // The store's own seal on a complete run: no error, the same read-back, and the first seal's time kept.
  assert.equal((await sealRun(f.DB, f.uid, NOW)).status, 'complete');
  assert.deepEqual(f.status(), { status: 'complete', verified_at: SEALED_AT.toISOString() });
  // The route's reseal is refused before any write, as on main, and leaves no second sealed row.
  const r = await refusal(sealImportRun(f.DB, f.env, SUPER, f.uid, EXPECTED, NOW));
  assert.deepEqual(r, { status: 409, code: 'run_not_open', detail: { status: 'complete' } });
  assert.equal(f.sealedRows(), 1);
});
