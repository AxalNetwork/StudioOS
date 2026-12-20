/**
 * #10091 — a stale region edit or retire is refused, and the newer write stays.
 *
 * Two admins open the same territory region. The first saves; the second still
 * holds the version it read. Before #10091 the second save compared only
 * against its own in-request read, so it silently overwrote the first.
 * Now PATCH and retire name the `fingerprint` the editor read as
 * `expected_fingerprint`. A different one answers 409 `region_stale`, writes
 * nothing, and returns the current record. The intervening write and its
 * audit row are kept.
 *
 * Synthetic data only: invented regions, users and sessions on node:sqlite
 * with the full schema (`_schema_once.mjs`).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { withThrownResponses } from '../src/util/thrownResponse.ts';
import { mount } from '../src/routes/admin_licence_exclusivity.ts';

const SECRET = ['r10091', 'region', 'fixture', 'secret'].join('-');
const FIRST = 1, SECOND = 2;
const R = '/api/admin/territory-regions';

function fixture() {
  const db = new DatabaseSync(':memory:', { ...SCHEMA_OPTIONS });
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email) VALUES (?, ?, ?, ?)');
  for (const id of [FIRST, SECOND]) u.run(id, 'admin', `Admin ${id}`, `admin${id}@example.test`);
  db.exec(`INSERT INTO super_admins (user_id) VALUES (${FIRST}), (${SECOND})`);
  const s = db.prepare("INSERT INTO user_sessions (user_id, jti, factor, created_at) VALUES (?, ?, 'totp', datetime('now'))");
  s.run(FIRST, 'totp-1'); s.run(SECOND, 'totp-2');
  db.exec(`INSERT INTO territory_regions (id, kind, name, countries_json, created_by) VALUES
    ('XA-NORTH', 'subnational', 'Example North', '["XA"]', 'user:1'),
    ('XA-METRO', 'metro', 'Example Metro', '["XA"]', 'user:1')`);
  const env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
  const app = new Hono<any>();
  for (const m of mount) app.route(m.path, m.router);
  app.onError((err: any, c) => {
    const status = ({ Unauthorized: 401, 'Admin required': 403 } as Record<string, 401 | 403>)[String(err?.message || '')];
    if (status) return c.json({ detail: err.message }, status);
    throw err;
  });
  async function call(who: number, method: string, path: string, body?: unknown) {
    const token = await new SignJWT({ user_id: who, jti: `totp-${who}` }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
      .sign(new TextEncoder().encode(SECRET));
    const saved = [console.warn, console.error, console.info]; console.warn = () => {}; console.error = () => {}; console.info = () => {};
    try {
      const res = await withThrownResponses(() => app.request(path, {
        method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }, env));
      let json: any = null; try { json = await res.json(); } catch { json = null; }
      return { status: res.status, body: json };
    } finally { [console.warn, console.error, console.info] = saved; }
  }
  const row = (id: string) => ({ ...(db.prepare('SELECT id, kind, name, countries_json, parent_region_id, retired_at FROM territory_regions WHERE id = ?').get(id) as any) });
  const audit = () => (db.prepare(`SELECT admin_user_id, action, filters_json FROM admin_audit_log
    WHERE action IN ('territory_region_edited', 'territory_region_retired') ORDER BY id`).all() as any[])
    .map((a) => [a.admin_user_id, a.action, JSON.parse(a.filters_json).name ?? null]);
  const read = async (who: number, id: string) => (await call(who, 'GET', R)).body.regions.find((x: any) => x.id === id);
  return { db, env, call, row, audit, read };
}

test('#10091 every region read carries a fingerprint, and a matching edit saves and returns the next one', async () => {
  const { call, row, read } = fixture();
  const seen = await read(FIRST, 'XA-NORTH');
  assert.match(seen.fingerprint, /^[0-9a-f]{32}$/);
  const saved = await call(FIRST, 'PATCH', `${R}/XA-NORTH`, { name: 'Example North (revised)', reason: 'Approved rename', expected_fingerprint: seen.fingerprint });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(row('XA-NORTH').name, 'Example North (revised)');
  assert.notEqual(saved.body.region.fingerprint, seen.fingerprint, 'a write changes the version');
  assert.equal(saved.body.region.fingerprint, (await read(FIRST, 'XA-NORTH')).fingerprint, 'the saved answer names the version a fresh read returns');
});

test('#10091 a concurrent edit: the second save from the same read is refused 409 with the current record, and the first stays', async () => {
  const { call, row, audit, read } = fixture();
  const firstRead = await read(FIRST, 'XA-NORTH');
  const secondRead = await read(SECOND, 'XA-NORTH');
  assert.equal(firstRead.fingerprint, secondRead.fingerprint);
  const first = await call(FIRST, 'PATCH', `${R}/XA-NORTH`, { name: 'North by first', reason: 'First editor', expected_fingerprint: firstRead.fingerprint });
  assert.equal(first.status, 200);
  const before = row('XA-NORTH');
  const second = await call(SECOND, 'PATCH', `${R}/XA-NORTH`, { name: 'North by second', reason: 'Second editor', expected_fingerprint: secondRead.fingerprint });
  assert.equal(second.status, 409, JSON.stringify(second.body));
  assert.equal(second.body.error, 'region_stale');
  assert.equal(second.body.region.name, 'North by first', 'the refusal carries the current record');
  assert.equal(second.body.region.fingerprint, first.body.region.fingerprint);
  assert.deepEqual(row('XA-NORTH'), before, 'nothing was written');
  assert.deepEqual(audit(), [[FIRST, 'territory_region_edited', 'North by first']], 'the intervening write keeps its audit row and the refusal adds none');
  // Reapplied from the current record, the second editor's change saves.
  const again = await call(SECOND, 'PATCH', `${R}/XA-NORTH`, { name: 'North by second', reason: 'Second editor, reapplied', expected_fingerprint: second.body.region.fingerprint });
  assert.equal(again.status, 200);
  assert.equal(row('XA-NORTH').name, 'North by second');
});

test('#10091 a retire after an edit from an older read is refused 409 and the region stays active', async () => {
  const { call, row, audit, read } = fixture();
  const old = await read(SECOND, 'XA-METRO');
  const edit = await call(FIRST, 'PATCH', `${R}/XA-METRO`, { name: 'Example Metro Area', reason: 'Rename', expected_fingerprint: old.fingerprint });
  assert.equal(edit.status, 200);
  const retire = await call(SECOND, 'POST', `${R}/XA-METRO/retire`, { reason: 'No longer offered', expected_fingerprint: old.fingerprint });
  assert.equal(retire.status, 409, JSON.stringify(retire.body));
  assert.equal(retire.body.error, 'region_stale');
  assert.equal(retire.body.region.name, 'Example Metro Area');
  assert.equal(row('XA-METRO').retired_at, null);
  assert.deepEqual(audit().map(([, action]) => action), ['territory_region_edited']);
  // An edit after a retire from an older read is refused the same way.
  const fresh = await read(FIRST, 'XA-METRO');
  assert.equal((await call(FIRST, 'POST', `${R}/XA-METRO/retire`, { reason: 'No longer offered', expected_fingerprint: fresh.fingerprint })).status, 200);
  const late = await call(SECOND, 'PATCH', `${R}/XA-METRO`, { name: 'Late rename', reason: 'Late', expected_fingerprint: fresh.fingerprint });
  assert.equal(late.status, 409);
  assert.equal(late.body.error, 'region_stale');
  assert.ok(late.body.region.retired_at, 'the current record shows the retirement');
  assert.equal(row('XA-METRO').name, 'Example Metro Area');
});

test('#10091 an edit or retire without a fingerprint is refused 400 and writes nothing; a missing region is still 404', async () => {
  const { call, row, audit } = fixture();
  const before = row('XA-NORTH');
  const edit = await call(FIRST, 'PATCH', `${R}/XA-NORTH`, { name: 'Blind', reason: 'No version' });
  assert.equal(edit.status, 400);
  assert.equal(edit.body.error, 'region_fingerprint_required');
  const retire = await call(FIRST, 'POST', `${R}/XA-NORTH/retire`, { reason: 'No version', expected_fingerprint: '  ' });
  assert.equal(retire.status, 400);
  assert.deepEqual(row('XA-NORTH'), before);
  assert.deepEqual(audit(), []);
  assert.equal((await call(FIRST, 'PATCH', `${R}/XA-NONE`, { name: 'Nowhere', reason: 'No such region', expected_fingerprint: '0'.repeat(32) })).status, 404);
});

test('#10091 a write that lands between the version check and the update still answers 409 with the current record', async () => {
  const { db, env, call, row, read } = fixture();
  const seen = await read(FIRST, 'XA-NORTH');
  const batch = env.DB.batch.bind(env.DB);
  env.DB.batch = (statements: unknown[]) => {
    env.DB.batch = batch;
    db.exec("UPDATE territory_regions SET name = 'Changed underneath' WHERE id = 'XA-NORTH'");
    return batch(statements);
  };
  const out = await call(FIRST, 'PATCH', `${R}/XA-NORTH`, { name: 'Mine', reason: 'Race', expected_fingerprint: seen.fingerprint });
  assert.equal(out.status, 409, JSON.stringify(out.body));
  assert.equal(out.body.error, 'region_changed');
  assert.equal(out.body.region.name, 'Changed underneath');
  assert.equal(row('XA-NORTH').name, 'Changed underneath');
});
