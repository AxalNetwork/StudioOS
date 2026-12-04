/**
 * D5457 part 2 (#5457, ADP-03) — the package preflight and source picker mounted for admins at
 * `/api/admin/deals/:uid/readiness` and `/api/admin/deals/:uid/sources/:kind`, end to end on real `node:sqlite`.
 *
 *   R1 readiness: an admin reads the four-dimension checks and the manifest's resolved sources; a partner or investor
 *      is refused; an unknown id, another deployment's preparation and a missing submitted revision are 404; a bad
 *      pointer is 400; a failed read is 503 `readiness_unavailable`, never a passed check.
 *   R2 sources: one page of the preparation's own project only (no Trash, no `nobody` file, no other studio's file),
 *      paged by cursor; a kind not integrated is `unavailable`; a forbidden or unknown kind is 400; a failed read is
 *      503 `sources_unavailable`, never an empty page.
 *
 * Mutation checks run by hand, each fails this file:
 *   M1 the readiness route answers a failed read with 200 and no checks;
 *   M2 `pickPreparationSources` passes an `unreadable` page through as a success;
 *   M3 the preparation lookup ignores the deployment scope in its SQL and in its row capability check (either one
 *      alone still refuses: the two are deliberate defence in depth, so removing one survives by design);
 *   M4 the route drops the source-kind check.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/deal_package_routes_5457_p2.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { mount } from '../src/routes/admin_deal_package.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import type { PreparationCapability } from '../src/services/dealPreparation.ts';
import { createPreparationDraft } from '../src/services/dealDraftStore.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const ADMIN = 1, PARTNER = 2, INVESTOR = 3;
const ROLE: Record<number, string> = { 1: 'admin', 2: 'partner', 3: 'investor' };
const ALL: ReadonlySet<PreparationCapability> = new Set(['read', 'create', 'edit']);
const NOW = new Date('2026-12-04T12:00:00.000Z');

function freshDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec(`
    INSERT INTO users (id, role, name, email, is_active) VALUES
      (1, 'admin', 'Ada Admin', 'ada@example.test', 1), (2, 'partner', 'Pia Partner', 'pia@example.test', 1),
      (3, 'investor', 'Ivo Investor', 'ivo@example.test', 1);
    INSERT INTO company_profiles (id, uid, company_name) VALUES (70, 'co-70', 'Harbor Ledger Inc'), (71, 'co-71', 'Rival Studio Ltd');
    INSERT INTO projects (id, name, company_id) VALUES (10, 'Harbor Ledger', 70), (12, 'Rival Venture', 71);
    INSERT INTO data_room_folders (id, uid, project_id, name, visibility) VALUES (300, 'fo-open', 10, 'Company', 'open'), (310, 'fo-rival', 12, 'Rival', 'open');
    INSERT INTO data_room_files (id, uid, project_id, folder_id, name, r2_key, visibility, access_tier, source_kind, removed_at, updated_at) VALUES
      (401, 'f-open', 10, 300, 'Harbor overview.pdf', 'k1', 'open', 'invited', 'document', NULL, '2026-10-01 09:00:00'),
      (402, 'f-model', 10, 300, 'Harbor model.xlsx', 'k2', 'open', 'invited', 'document', NULL, '2026-10-02 09:00:00'),
      (404, 'f-nobody', 10, 300, 'Harbor internal.pdf', 'k4', 'open', 'nobody', 'document', NULL, '2026-10-04 09:00:00'),
      (406, 'f-trash', 10, 300, 'Harbor removed.pdf', 'k6', 'open', 'invited', 'document', '2026-11-01 09:00:00', '2026-10-06 09:00:00'),
      (410, 'f-rival', 12, 310, 'Rival secret term sheet.pdf', 'k10', 'open', 'invited', 'document', NULL, '2026-10-08 09:00:00');
    INSERT INTO data_room_file_versions (file_id, version, r2_key) VALUES (401, 1, 'k1-v1');
  `);
  return db;
}

const env = (db: DatabaseSync) => ({ DB: d1Over(db) }) as any;

async function preparation(db: DatabaseSync) {
  const out: any = await createPreparationDraft(env(db), { id: ADMIN, role: 'admin', email: 'ada@example.test' } as any, {
    company_id: 70, project_id: 10, operation_key: 'route-5457-0001',
    content: { title: 'Harbor Ledger Seed', package_items: [{ kind: 'data_room_file', ref: 'f-open', version: 1, purpose: 'publication_attachment' }] },
  }, { capabilities: ALL, now: () => NOW } as any);
  assert.equal(out.ok, true, JSON.stringify(out));
  return out.preparation_uid as string;
}

const app = (() => {
  const a = new Hono();
  a.route(mount.path, mount.router as any);
  a.onError((err: any, c) => {
    const st = AUTH_ERROR_STATUSES[err?.message ?? ''];
    return st ? c.json({ detail: err.message }, st) : c.json({ detail: 'Internal server error' }, 500);
  });
  return a;
})();

/** A D1 over `db` whose statements matching `failOn` throw, as a lost or failed read does. */
function failingD1(db: DatabaseSync, failOn: RegExp) {
  const inner = d1Over(db) as any;
  return {
    ...inner,
    prepare(sql: string) {
      if (!failOn.test(sql)) return inner.prepare(sql);
      const boom = async () => { throw new Error('synthetic read failure'); };
      const api: any = { bind: () => api, all: boom, first: boom, run: boom };
      return api;
    },
  };
}

async function call(DB: unknown, who: number, path: string) {
  const tok = await new SignJWT({ user_id: who, role: ROLE[who] }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.fetch(new Request(`http://x/api/admin/deals${path}`, { headers: { Authorization: `Bearer ${tok}` } }),
    { JWT_SECRET, ENVIRONMENT: 'development', DB } as any);
  return { status: res.status, body: await res.json().catch(() => null) as any };
}

test('R1 · readiness: admin only, four dimensions, and a failed read is 503, never a pass', async () => {
  const db = freshDb();
  try {
    const uid = await preparation(db);
    const ok = await call(d1Over(db), ADMIN, `/${uid}/readiness`);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.pointer, 'working');
    assert.ok(Array.isArray(ok.body.result.checks) && ok.body.result.checks.length > 0);
    assert.equal(ok.body.result.checks.find((c: any) => c.id === 'manifest_valid')?.state, 'pass');
    assert.deepEqual(ok.body.sources.map((s: any) => s.ref), ['f-open']);
    assert.equal((await call(d1Over(db), PARTNER, `/${uid}/readiness`)).status, 403);
    assert.equal((await call(d1Over(db), INVESTOR, `/${uid}/readiness`)).status, 403);
    const unknown = await call(d1Over(db), ADMIN, '/no-such-prep-01/readiness');
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.error, 'preparation_not_found');
    const submitted = await call(d1Over(db), ADMIN, `/${uid}/readiness?pointer=submitted`);
    assert.equal(submitted.status, 404);
    assert.equal(submitted.body.error, 'no_revision');
    assert.equal((await call(d1Over(db), ADMIN, `/${uid}/readiness?pointer=live`)).status, 400);
    const broken = await call(failingD1(db, /FROM deal_preparation_revisions/), ADMIN, `/${uid}/readiness`);
    assert.equal(broken.status, 503);
    assert.equal(broken.body.error, 'readiness_unavailable');
    assert.ok(!broken.body.result, 'no checks stand in for a failed read');
    // Another deployment's preparation is not this one's to read.
    db.prepare('UPDATE deal_preparations SET scope_code = ? WHERE uid = ?').run('br-other', uid);
    assert.equal((await call(d1Over(db), ADMIN, `/${uid}/readiness`)).status, 404);
  } finally { db.close(); }
});

test('R2 · sources: the preparation\'s own project only, paged, and a failed read is 503, never an empty page', async () => {
  const db = freshDb();
  try {
    const uid = await preparation(db);
    const page = await call(d1Over(db), ADMIN, `/${uid}/sources/data_room_file`);
    assert.equal(page.status, 200, JSON.stringify(page.body));
    assert.equal(page.body.state, 'recorded');
    assert.deepEqual(page.body.rows.map((r: any) => r.ref), ['f-model', 'f-open'], 'no Trash, no nobody file, no rival file');
    const first = await call(d1Over(db), ADMIN, `/${uid}/sources/data_room_file?limit=1`);
    assert.deepEqual(first.body.rows.map((r: any) => r.ref), ['f-model']);
    assert.ok(first.body.next_cursor);
    const second = await call(d1Over(db), ADMIN, `/${uid}/sources/data_room_file?limit=1&cursor=${first.body.next_cursor}`);
    assert.deepEqual(second.body.rows.map((r: any) => r.ref), ['f-open']);
    assert.equal(second.body.next_cursor, null);
    const searched = await call(d1Over(db), ADMIN, `/${uid}/sources/data_room_file?q=model`);
    assert.deepEqual(searched.body.rows.map((r: any) => r.ref), ['f-model']);
    const pending = await call(d1Over(db), ADMIN, `/${uid}/sources/venture_scorecard`);
    assert.equal(pending.status, 200);
    assert.equal(pending.body.state, 'unavailable');
    assert.equal(pending.body.rows, null, 'a kind not integrated yet is not an empty list');
    const forbidden = await call(d1Over(db), ADMIN, `/${uid}/sources/bank_balance`);
    assert.equal(forbidden.status, 400);
    assert.equal(forbidden.body.error, 'invalid_source_kind');
    assert.equal((await call(d1Over(db), PARTNER, `/${uid}/sources/data_room_file`)).status, 403);
    assert.equal((await call(d1Over(db), ADMIN, '/no-such-prep-01/sources/data_room_file')).status, 404);
    const broken = await call(failingD1(db, /FROM data_room_files f/), ADMIN, `/${uid}/sources/data_room_file`);
    assert.equal(broken.status, 503);
    assert.equal(broken.body.error, 'sources_unavailable');
    assert.ok(!Array.isArray(broken.body.rows), 'no empty page stands in for a failed read');
    db.prepare('UPDATE deal_preparations SET scope_code = ? WHERE uid = ?').run('br-other', uid);
    assert.equal((await call(d1Over(db), ADMIN, `/${uid}/sources/data_room_file`)).status, 404, 'another deployment\'s preparation');
  } finally { db.close(); }
});
