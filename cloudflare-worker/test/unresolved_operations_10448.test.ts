/**
 * D10448 (#10448) — the unresolved-operations read, over the full migrated schema
 * with synthetic rows, one test per Done-when item:
 *   - paging: N unresolved items at page size P come back exactly once within
 *     ceil(N/P)+1 reads, for every kind; an item left stuck at the front does not
 *     hide the ones after it; resolved rows (a sent publish, a job with a result,
 *     a granted order, a token-pack line) are not listed;
 *   - one kind's source missing, dropped index or throwing: that kind is `blocked`
 *     with its reason and a null count (never 0), the others answer, no 500;
 *   - signed out 401, a member and a plain HQ admin 403, a Super Admin 200;
 *   - the response carries ids, reason codes and timestamps only (key lists).
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/unresolved_operations_10448.test.ts
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import router, { mount } from '../src/routes/admin_unresolved_operations.ts';
import { FLOW_ROWS, KINDS, PUBLISH_ROWS } from '../src/services/unresolvedOperations.ts';

const JWT_SECRET = 'synthetic-10448-only-not-a-real-credential'.repeat(2);
const MEMBER = 10, HQ_ADMIN = 2, SUPER = 3;
const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const SENTINELS = ['@', 'SECRET-ENVELOPE', 'Secret Label', 'job-key-secret', 'Synthetic Product'];

/**
 * Unresolved, by kind (the ids the read must return, oldest first):
 *   publish_sends        101 unknown (09:00), 105 unknown with its destination deleted (10:00),
 *                        102 sending since 11:00 (past STRANDED_MINUTES)
 *   connector_flow_steps 201..207 running, leases expired 08:00..11:00 (204 and 205 share one)
 *   job_idempotency      rowids 1, 2 claimed 09:00 and 10:00 with no result
 *   orders               ord-miss (paid 08:00, one line not granted), ord-bad (paid 09:00, lines unreadable)
 * Resolved or not yet due, never listed: send 103 (sending for 5 minutes), 104 (sent); step 208
 * (lease in the future), 209 (done); job claims with a result, a 5-minute-old claim, a deck marker;
 * ord-ok (every line granted), ord-pack (only a token-pack line), ord-pending (not paid).
 */
function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active) VALUES (?, ?, ?, ?, 1)');
  u.run(MEMBER, 'founder', 'Mia Member', 'mia@example.test');
  u.run(HQ_ADMIN, 'admin', 'Hal Admin', 'hal@axal.example');
  u.run(SUPER, 'admin', 'Sue Super', 'sue@axal.example');
  db.prepare('DELETE FROM super_admins').run();
  db.prepare('INSERT INTO super_admins(user_id) VALUES (?)').run(SUPER);

  db.exec(`INSERT INTO publish_destinations (id, uid, integration_id, company_id, provider_key, external_account_id, display_name)
             VALUES (1, 'pd1', 1, 1, 'x', 'acct-1', 'Secret Label')`);
  const send = db.prepare(`INSERT INTO publish_sends (id, uid, draft_id, destination_id, project_id, module, provider_key, destination_label,
      idempotency_key, envelope_json, envelope_hash, status, confirmed_by, claimed_at, sent_at)
    VALUES (?, ?, 1, ?, 1, 'grow', 'x', 'Secret Label', ?, '{"text":"SECRET-ENVELOPE"}', 'h', ?, ${SUPER}, ?, ?)`);
  send.run(101, 'ps101', 1, 'idem-key-101', 'unknown', '2026-12-15 09:00:00', null);
  send.run(102, 'ps102', 1, 'idem-key-102', 'sending', '2026-12-15 11:00:00', null);
  send.run(103, 'ps103', 1, 'idem-key-103', 'sending', '2026-12-15 11:55:00', null);
  send.run(104, 'ps104', 1, 'idem-key-104', 'sent', '2026-12-15 08:00:00', '2026-12-15 08:00:05');
  send.run(105, 'ps105', null, 'idem-key-105', 'unknown', '2026-12-15T10:00:00.000Z', null);

  const step = db.prepare(`INSERT INTO connector_flow_steps (id, run_uid, step_key, attempt, status, idempotency_key, lease_until)
    VALUES (?, 'run1', ?, 1, ?, ?, ?)`);
  const leases: Array<[number, string, string | null]> = [
    [201, 'running', '2026-12-15T08:00:00.000Z'], [202, 'running', '2026-12-15T08:30:00.000Z'],
    [203, 'running', '2026-12-15T09:00:00.000Z'], [204, 'running', '2026-12-15T09:30:00.000Z'],
    [205, 'running', '2026-12-15T09:30:00.000Z'], [206, 'running', '2026-12-15T10:00:00.000Z'],
    [207, 'running', '2026-12-15T11:00:00.000Z'], [208, 'running', '2026-12-15T12:05:00.000Z'],
    [209, 'done', null],
  ];
  for (const [id, status, lease] of leases) step.run(id, `s${id}`, status, `fk-${id}`, lease);

  const claim = db.prepare('INSERT INTO job_idempotency (rowid, idempotency_key, first_seen_at, result_json) VALUES (?, ?, ?, ?)');
  claim.run(1, 'job-key-secret:a', '2026-12-15 09:00:00', null);
  claim.run(2, 'job-key-secret:b', '2026-12-15 10:00:00', null);
  claim.run(3, 'job-key-secret:c', '2026-12-15 08:00:00', '{"ok":true}');
  claim.run(4, 'job-key-secret:d', '2026-12-15 11:55:00', null);
  claim.run(5, 'deck-ceiling-alert:2026-12-15:80', '2026-12-15 07:00:00', null);

  const order = db.prepare(`INSERT INTO orders (id, order_ref, user_id, status, items_json, created_at, paid_at) VALUES (?, ?, ${MEMBER}, ?, ?, ?, ?)`);
  const line = (price: string) => ({ price_id: price, product_id: 'prod_1', name: 'Synthetic Product', kind: 'service', quantity: 1, unit_amount: 100, line_total: 100 });
  order.run('o1', 'ord-ok', 'paid', JSON.stringify([line('price_a'), line('price_pack1')]), '2026-12-15 07:00:00', '2026-12-15 07:00:00');
  order.run('o2', 'ord-miss', 'paid', JSON.stringify([line('price_a'), line('price_b')]), '2026-12-15 08:00:00', '2026-12-15 08:00:00');
  order.run('o3', 'ord-pack', 'paid', JSON.stringify([line('price_pack1')]), '2026-12-15 08:30:00', '2026-12-15 08:30:00');
  order.run('o4', 'ord-bad', 'paid', 'not json', '2026-12-15 09:00:00', '2026-12-15 09:00:00');
  order.run('o5', 'ord-pending', 'pending', JSON.stringify([line('price_a')]), '2026-12-15 09:30:00', null);
  const grant = db.prepare(`INSERT INTO user_products (id, user_id, order_ref, price_id, label) VALUES (?, ${MEMBER}, ?, ?, 'Synthetic Product')`);
  grant.run('g1', 'ord-ok', 'price_a');
  grant.run('g2', 'ord-miss', 'price_a');

  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development', STRIPE_PRICE_AI_TOPUP: 'price_pack1' };
  return { db, env };
}

const EXPECTED: Record<string, Array<string | number>> = {
  publish_sends: [101, 105, 102],
  connector_flow_steps: [201, 202, 203, 204, 205, 206, 207],
  job_idempotency: [1, 2],
  orders: ['ord-miss', 'ord-bad'],
};

const app = new Hono<any>();
app.route(mount.path, mount.router as any);
app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));

async function get(env: any, path: string, who: number | null = SUPER) {
  const headers: Record<string, string> = {};
  if (who != null) {
    headers.Authorization = `Bearer ${await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
  }
  const w = console.warn; console.warn = () => {};
  try {
    const res = await app.request(path, { headers }, env);
    return { status: res.status, body: await res.json().catch(() => null) as any };
  } finally { console.warn = w; }
}

async function atNow<T>(fn: () => Promise<T>): Promise<T> {
  mock.timers.enable({ apis: ['Date'], now: NOW });
  try { return await fn(); } finally { mock.timers.reset(); }
}

const byKind = (body: any) => Object.fromEntries(body.kinds.map((k: any) => [k.kind, k]));

test('mounted at its one path, read only', () => {
  assert.equal(mount.path, '/api/admin/unresolved-operations');
  assert.equal(mount.router, router);
  const methods = new Set((router as any).routes.map((r: any) => r.method));
  assert.deepEqual([...methods], ['GET']);
});

test('summary: each kind counts only its unresolved rows, with the oldest and the reason counts', () => atNow(async () => {
  const { env } = fixture();
  const r = await get(env, '/api/admin/unresolved-operations');
  assert.equal(r.status, 200);
  const k = byKind(r.body);
  assert.deepEqual(r.body.kinds.map((x: any) => x.kind), [...KINDS]);
  assert.deepEqual(k.publish_sends, { kind: 'publish_sends', status: 'ok', count: 3, oldest_at: '2026-12-15 09:00:00', complete: true,
    reasons: [{ code: 'send_outcome_unknown', count: 2 }, { code: 'send_stuck_sending', count: 1 }] });
  assert.deepEqual(k.connector_flow_steps, { kind: 'connector_flow_steps', status: 'ok', count: 7, oldest_at: '2026-12-15 08:00:00', complete: true,
    reasons: [{ code: 'step_lease_expired', count: 7 }] });
  assert.deepEqual(k.job_idempotency, { kind: 'job_idempotency', status: 'ok', count: 2, oldest_at: '2026-12-15 09:00:00', complete: true,
    reasons: [{ code: 'claim_without_result', count: 2 }] });
  assert.deepEqual(k.orders, { kind: 'orders', status: 'ok', count: 2, oldest_at: '2026-12-15 08:00:00', complete: true,
    reasons: [{ code: 'paid_line_without_grant', count: 1 }, { code: 'order_lines_unreadable', count: 1 }] });
}));

test('items: every unresolved item exactly once within ceil(N/P)+1 reads, for every kind, and resolved rows never', () => atNow(async () => {
  const { env } = fixture();
  for (const kind of KINDS) {
    for (const P of [1, 2, 3]) {
      const want = EXPECTED[kind];
      const seen: Array<string | number> = [];
      let cursor: string | null = null; let reads = 0;
      do {
        const qs = new URLSearchParams({ kind, limit: String(P), ...(cursor ? { cursor } : {}) });
        const r = await get(env, `/api/admin/unresolved-operations/items?${qs}`);
        reads += 1;
        assert.equal(r.status, 200, `${kind} P=${P}`);
        assert.equal(r.body.status, 'ok');
        assert.ok(r.body.items.length <= P);
        seen.push(...r.body.items.map((i: any) => i.id));
        cursor = r.body.has_more ? r.body.next_cursor : null;
        if (r.body.has_more) assert.ok(cursor, 'has_more carries a cursor');
        assert.ok(reads <= Math.ceil(want.length / P) + 1, `${kind} P=${P}: ${reads} reads`);
      } while (cursor);
      assert.deepEqual(seen, want, `${kind} P=${P}: oldest first, each once, nothing resolved`);
    }
  }
}));

test('an item that stays stuck at the front does not hide the ones after it', () => atNow(async () => {
  const { db, env } = fixture();
  const first = await get(env, '/api/admin/unresolved-operations/items?kind=connector_flow_steps&limit=2');
  assert.deepEqual(first.body.items.map((i: any) => i.id), [201, 202]);
  // 201 is still stuck, and one more step gets stuck behind the rest.
  db.prepare(`INSERT INTO connector_flow_steps (id, run_uid, step_key, attempt, status, idempotency_key, lease_until)
    VALUES (210, 'run1', 's210', 1, 'running', 'fk-210', '2026-12-15T11:30:00.000Z')`).run();
  const second = await get(env, `/api/admin/unresolved-operations/items?kind=connector_flow_steps&limit=2&cursor=${first.body.next_cursor}`);
  assert.deepEqual(second.body.items.map((i: any) => i.id), [203, 204]);
  assert.equal(second.body.has_more, true);
  // The same for orders, whose page is cut in the Worker.
  const o1 = await get(env, '/api/admin/unresolved-operations/items?kind=orders&limit=1');
  assert.deepEqual(o1.body.items.map((i: any) => i.id), ['ord-miss']);
  const o2 = await get(env, `/api/admin/unresolved-operations/items?kind=orders&limit=1&cursor=${o1.body.next_cursor}`);
  assert.deepEqual(o2.body.items.map((i: any) => i.id), ['ord-bad']);
  assert.equal(o2.body.has_more, false);
  assert.equal(o2.body.next_cursor, null);
}));

test('a row that resolves leaves the list: a sent publish, a job with a result, a granted order, a finished step', () => atNow(async () => {
  const { db, env } = fixture();
  db.exec(`UPDATE publish_sends SET status = 'sent', sent_at = '2026-12-15 11:59:00' WHERE id = 101;
    UPDATE job_idempotency SET result_json = '{}' WHERE rowid = 1;
    INSERT INTO user_products (id, user_id, order_ref, price_id) VALUES ('g3', ${MEMBER}, 'ord-miss', 'price_b');
    UPDATE connector_flow_steps SET status = 'done', lease_until = NULL WHERE id = 201;`);
  const k = byKind((await get(env, '/api/admin/unresolved-operations')).body);
  assert.equal(k.publish_sends.count, 2);
  assert.equal(k.job_idempotency.count, 1);
  assert.equal(k.orders.count, 1);
  assert.equal(k.connector_flow_steps.count, 6);
}));

test('a missing table blocks only its kind, with its reason and no count; the others answer; not a 500', () => atNow(async () => {
  const { db, env } = fixture();
  db.exec('DROP TABLE connector_flow_steps');
  const r = await get(env, '/api/admin/unresolved-operations');
  assert.equal(r.status, 200);
  const k = byKind(r.body);
  assert.deepEqual(k.connector_flow_steps, { kind: 'connector_flow_steps', status: 'blocked', count: null, oldest_at: null, complete: null,
    reasons: [{ code: 'table_missing', count: null }] });
  assert.notEqual(k.connector_flow_steps.count, 0, 'a failed read is not zero');
  assert.equal(k.publish_sends.count, 3);
  assert.equal(k.job_idempotency.count, 2);
  assert.equal(k.orders.count, 2);
  const items = await get(env, '/api/admin/unresolved-operations/items?kind=connector_flow_steps');
  assert.equal(items.status, 200);
  assert.equal(items.body.status, 'blocked');
  assert.equal(items.body.items, null, 'a blocked kind lists no items, not an empty list');
}));

test('a source that throws blocks only its kind as source_unreadable, never a count of 0', () => atNow(async () => {
  const { env } = fixture();
  const real = env.DB;
  const DB = {
    ...real,
    prepare(sql: string) {
      const stmt = real.prepare(sql);
      if (!/FROM job_idempotency/.test(sql)) return stmt;
      const boom = async () => { throw new Error('D1_ERROR: synthetic storage fault'); };
      return { bind: () => ({ all: boom, first: boom, run: boom }), all: boom, first: boom, run: boom };
    },
  };
  const r = await get({ ...env, DB }, '/api/admin/unresolved-operations');
  assert.equal(r.status, 200);
  const k = byKind(r.body);
  assert.equal(k.job_idempotency.status, 'blocked');
  assert.equal(k.job_idempotency.count, null);
  assert.deepEqual(k.job_idempotency.reasons, [{ code: 'source_unreadable', count: null }]);
  assert.ok(!JSON.stringify(r.body).includes('synthetic storage fault'), 'the exception text stays in the log');
  for (const kind of ['publish_sends', 'connector_flow_steps', 'orders']) assert.equal(k[kind].status, 'ok', kind);
  const items = await get({ ...env, DB }, '/api/admin/unresolved-operations/items?kind=job_idempotency');
  assert.equal(items.status, 200);
  assert.deepEqual(items.body.reasons, [{ code: 'source_unreadable', count: null }]);
}));

test('a kind whose index is missing is blocked as index_missing instead of scanning', () => atNow(async () => {
  const { db, env } = fixture();
  db.exec('DROP INDEX idx_publish_sends_cap');
  const k = byKind((await get(env, '/api/admin/unresolved-operations')).body);
  assert.equal(k.publish_sends.status, 'blocked');
  assert.equal(k.publish_sends.count, null);
  assert.deepEqual(k.publish_sends.reasons, [{ code: 'index_missing', count: null }]);
  assert.equal(k.connector_flow_steps.status, 'ok');
}));

test('the publish and flow-step reads are index searches, not table scans', () => {
  const { db } = fixture();
  for (const [sql, binds] of [[PUBLISH_ROWS, ['2026-12-15T12:00:00.000Z', '-10 minutes']], [FLOW_ROWS, ['2026-12-15T12:00:00.000Z']]] as const) {
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...binds) as any[]).map((r) => String(r.detail));
    assert.ok(plan.some((d) => /SEARCH .* USING (COVERING )?INDEX/.test(d)), plan.join('\n'));
    assert.deepEqual(plan.filter((d) => /^SCAN (publish_sends|connector_flow_steps|s)\b/.test(d)), [], plan.join('\n'));
  }
});

test('signed out 401; a member and an HQ admin below Super Admin 403; a Super Admin reads', () => atNow(async () => {
  const { env } = fixture();
  for (const path of ['/api/admin/unresolved-operations', '/api/admin/unresolved-operations/items?kind=orders']) {
    assert.equal((await get(env, path, null)).status, 401, path);
    assert.equal((await get(env, path, MEMBER)).status, 403, path);
    const hq = await get(env, path, HQ_ADMIN);
    assert.equal(hq.status, 403, path);
    assert.equal(hq.body.kinds, undefined);
    assert.equal(hq.body.items, undefined);
    assert.equal((await get(env, path, SUPER)).status, 200, path);
  }
}));

test('bad input is a named refusal: an unknown kind, a malformed cursor', () => atNow(async () => {
  const { env } = fixture();
  const unknown = await get(env, '/api/admin/unresolved-operations/items?kind=users');
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error, 'unknown_kind');
  const bad = await get(env, '/api/admin/unresolved-operations/items?kind=orders&cursor=!!');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'invalid_cursor');
}));

test('the response carries ids, reason codes and timestamps only: no payload, email or free text', () => atNow(async () => {
  const { env } = fixture();
  const s = await get(env, '/api/admin/unresolved-operations');
  assert.deepEqual(Object.keys(s.body).sort(), ['kinds', 'read_at']);
  for (const k of s.body.kinds) {
    assert.deepEqual(Object.keys(k).sort(), ['complete', 'count', 'kind', 'oldest_at', 'reasons', 'status']);
    for (const reason of k.reasons) assert.deepEqual(Object.keys(reason).sort(), ['code', 'count']);
  }
  for (const kind of KINDS) {
    const p = await get(env, `/api/admin/unresolved-operations/items?kind=${kind}&limit=100`);
    assert.deepEqual(Object.keys(p.body).sort(), ['complete', 'has_more', 'items', 'kind', 'next_cursor', 'reasons', 'status']);
    assert.ok(p.body.items.length > 0, kind);
    for (const item of p.body.items) assert.deepEqual(Object.keys(item).sort(), ['age_at', 'id', 'reason']);
    const text = JSON.stringify(p.body) + JSON.stringify(s.body);
    for (const secret of SENTINELS) assert.ok(!text.includes(secret), `${kind}: ${secret}`);
  }
}));
