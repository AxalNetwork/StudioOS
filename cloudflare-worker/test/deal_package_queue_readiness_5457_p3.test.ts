/**
 * D5457 part 3 (#5457, ADP-03) — the preparation queue's release checks: `GET /api/admin/deals/queue/readiness`,
 * one summary per listed preparation, each the same evaluator's answer as `/:uid/readiness`, end to end on real
 * `node:sqlite` with synthetic fixtures.
 *
 *   Q1 the queue answer equals each preparation's own readiness: every dimension's state and blocking count, and
 *      the revision it was evaluated on;
 *   Q2 the request is bounded: 1 to 25 distinct, well-formed ids, else 400 `invalid_ids`;
 *   Q3 only an admin reads it: a partner and an investor are refused;
 *   Q4 one row's failed read is that row's `unreadable` and the others still answer; every row failing is 503
 *      `readiness_unavailable`, never an empty or passed list;
 *   Q5 an unknown id and another deployment's preparation read `not_found`, naming nothing.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/deal_package_queue_readiness_5457_p3.test.ts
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

async function preparation(db: DatabaseSync, project = 10, key = 'queue-5457-0001', content: Record<string, unknown> = {}) {
  const out: any = await createPreparationDraft(env(db), { id: ADMIN, role: 'admin', email: 'ada@example.test' } as any, {
    company_id: 70, project_id: project, operation_key: key,
    content: { title: 'Harbor Ledger Seed', package_items: [{ kind: 'data_room_file', ref: 'f-open', version: 1, purpose: 'publication_attachment' }], ...content },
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

/** A D1 whose first `n` statements matching `failOn` throw, then behaves: one row's read fails, the next succeeds. */
function failingFirst(db: DatabaseSync, failOn: RegExp, n: number) {
  const inner = d1Over(db) as any;
  let left = n;
  return {
    ...inner,
    prepare(sql: string) {
      if (!failOn.test(sql) || left <= 0) return inner.prepare(sql);
      left -= 1;
      const boom = async () => { throw new Error('synthetic read failure'); };
      const api: any = { bind: () => api, all: boom, first: boom, run: boom };
      return api;
    },
  };
}

async function twoPreparations(db: DatabaseSync) {
  db.exec(`INSERT INTO projects (id, name, company_id) VALUES (11, 'Harbor Ledger Two', 70)`);
  const a = await preparation(db);
  const b = await preparation(db, 11, 'queue-5457-0002', { package_items: null });
  return [a, b];
}

test('Q1 · the queue answer is each preparation\'s own readiness, dimension by dimension', async () => {
  const db = freshDb();
  try {
    const [a, b] = await twoPreparations(db);
    const q = await call(d1Over(db), ADMIN, `/queue/readiness?uids=${a},${b}`);
    assert.equal(q.status, 200, JSON.stringify(q.body));
    assert.deepEqual(q.body.items.map((i: any) => i.uid), [a, b], 'one row per id, in the order asked');
    for (const item of q.body.items) {
      const own = await call(d1Over(db), ADMIN, `/${item.uid}/readiness`);
      assert.equal(own.status, 200);
      assert.equal(item.state, 'checked');
      assert.equal(item.revision_id, own.body.result.revision_id);
      assert.equal(item.release_ready, own.body.result.release_ready);
      for (const [k, d] of Object.entries(own.body.result.dimensions) as any) {
        assert.deepEqual(item.dimensions[k], { state: d.state, blocking: d.blocking }, `${item.uid} ${k}`);
      }
      assert.equal(item.checks, undefined, 'the queue carries no check bodies');
    }
    const blocking = (i: any) => Object.values(i.dimensions).reduce((n: number, d: any) => n + d.blocking, 0);
    assert.notEqual(blocking(q.body.items[0]), blocking(q.body.items[1]), 'the two fixtures differ, so a swapped row is caught');
  } finally { db.close(); }
});

test('Q2 · the read is bounded: 1 to 25 distinct, well-formed ids', async () => {
  const db = freshDb();
  try {
    const [a] = await twoPreparations(db);
    for (const qs of ['', '?uids=', `?uids=${a},${a}`, '?uids=short', `?uids=${a},bad id`,
      `?uids=${Array.from({ length: 26 }, (_, i) => `prep-${String(i).padStart(8, '0')}`).join(',')}`]) {
      const r = await call(d1Over(db), ADMIN, `/queue/readiness${qs}`);
      assert.deepEqual([r.status, r.body?.error], [400, 'invalid_ids'], qs);
    }
    const max = await call(d1Over(db), ADMIN, `/queue/readiness?uids=${[a, ...Array.from({ length: 24 }, (_, i) => `prep-${String(i).padStart(8, '0')}`)].join(',')}`);
    assert.equal(max.status, 200, '25 ids is the bound, not past it');
    assert.equal(max.body.items.length, 25);
  } finally { db.close(); }
});

test('Q3 · only an admin reads the queue\'s checks', async () => {
  const db = freshDb();
  try {
    const [a] = await twoPreparations(db);
    assert.equal((await call(d1Over(db), PARTNER, `/queue/readiness?uids=${a}`)).status, 403);
    assert.equal((await call(d1Over(db), INVESTOR, `/queue/readiness?uids=${a}`)).status, 403);
  } finally { db.close(); }
});

test('Q4 · one row\'s failed read is that row\'s unreadable; every row failing is 503, never an empty list', async () => {
  const db = freshDb();
  try {
    const [a, b] = await twoPreparations(db);
    const partial = await call(failingFirst(db, /FROM deal_preparation_revisions/, 1), ADMIN, `/queue/readiness?uids=${a},${b}`);
    assert.equal(partial.status, 200, JSON.stringify(partial.body));
    assert.deepEqual(partial.body.items[0], { uid: a, state: 'unreadable' }, 'no dimensions stand in for a failed read');
    assert.equal(partial.body.items[1].state, 'checked');
    // A statement that throws before it runs (not one that rejects) reaches the route's own guard: still that row only.
    const inner = d1Over(db) as any;
    let thrown = 0;
    const throwing = { ...inner, prepare(sql: string) { if (/FROM deal_preparations WHERE uid/.test(sql) && thrown++ === 0) throw new Error('synthetic prepare failure'); return inner.prepare(sql); } };
    const guarded = await call(throwing, ADMIN, `/queue/readiness?uids=${a},${b}`);
    assert.equal(guarded.status, 200, JSON.stringify(guarded.body));
    assert.deepEqual(guarded.body.items[0], { uid: a, state: 'unreadable' });
    assert.equal(guarded.body.items[1].state, 'checked');
    const all = await call(failingFirst(db, /FROM deal_preparation_revisions/, 99), ADMIN, `/queue/readiness?uids=${a},${b}`);
    assert.deepEqual([all.status, all.body.error], [503, 'readiness_unavailable']);
    assert.equal(all.body.items, undefined);
  } finally { db.close(); }
});

test('Q5 · an unknown id and another deployment\'s preparation read not_found and name nothing', async () => {
  const db = freshDb();
  try {
    const [a, b] = await twoPreparations(db);
    db.prepare('UPDATE deal_preparations SET scope_code = ? WHERE uid = ?').run('br-other', b);
    const q = await call(d1Over(db), ADMIN, `/queue/readiness?uids=${a},${b},no-such-prep-01`);
    assert.equal(q.status, 200);
    assert.deepEqual(q.body.items.slice(1), [{ uid: b, state: 'not_found' }, { uid: 'no-such-prep-01', state: 'not_found' }]);
    assert.equal(q.body.items[0].state, 'checked');
  } finally { db.close(); }
});
