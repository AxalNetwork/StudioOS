/**
 * D10662 part 2 (#10662) — a case for an order whose outcome is unknown, over the full migrated schema with synthetic rows:
 * who may act, evidence before an outcome, one settlement across duplicates, a restore and competing reviews, a stale
 * change that applies nothing, permitted codes and dated references only, and a queue that never reads empty when blocked.
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { encodeCursor } from '../src/util/keyset.ts';
import { mount } from '../src/routes/admin_operation_cases.ts';
import { CaseRefusal, changeCase, openCase, readCase } from '../src/services/operationCases.ts';

const JWT_SECRET = 'synthetic-10662-only-not-a-real-credential'.repeat(2);
const MEMBER = 10, HQ = 2, SUE = 3, SAM = 4;
const NOW = Date.UTC(2026, 11, 25, 12, 0, 0);
const DAY = '2026-12-25';
const BASE = '/api/admin/operation-cases';
const item = (price: string) => ({ price_id: price, quantity: 1 });

function fixture(orders = ['ord-1', 'ord-2', 'ord-3']) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active) VALUES (?, ?, ?, ?, 1)');
  u.run(MEMBER, 'founder', 'Mia Member', 'mia@example.test');
  u.run(HQ, 'admin', 'Hal Admin', 'hal@axal.example');
  u.run(SUE, 'admin', 'Sue Super', 'sue@axal.example');
  u.run(SAM, 'admin', 'Sam Super', 'sam@axal.example');
  db.exec(`DELETE FROM super_admins; INSERT INTO super_admins(user_id) VALUES (${SUE}), (${SAM})`);
  const s = db.prepare("INSERT INTO user_sessions (jti, user_id, factor, created_at, last_step_up_at) VALUES (?, ?, 'totp', datetime(?, 'unixepoch'), datetime(?, 'unixepoch'))");
  for (const id of [MEMBER, HQ, SUE, SAM]) { s.run(`fresh-${id}`, id, NOW / 1000, NOW / 1000); s.run(`old-${id}`, id, NOW / 1000 - 86400, NOW / 1000 - 86400); }
  orders.forEach((ref, i) => db.prepare("INSERT INTO orders (id, order_ref, user_id, status, items_json, created_at, paid_at) VALUES (?, ?, ?, 'paid', ?, ?, ?)")
    .run(ref, ref, MEMBER, JSON.stringify([item('price_a')]), `2026-12-20 0${i}:00:00`, `2026-12-20 0${i}:00:00`));
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development', STRIPE_PRICE_AI_TOPUP: 'price_pack1' };
  return { db, env };
}
const grant = (db: DatabaseSync, ref: string) => db.prepare("INSERT INTO user_products (id, user_id, order_ref, price_id, label, activated_at) VALUES (?, ?, ?, 'price_a', 'x', '2026-12-24 09:00:00')").run('g-' + ref, MEMBER, ref);

const app = new Hono<any>();
app.route(mount.path, mount.router as any);
app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));

async function call(env: any, method: string, path: string, body?: unknown, who: number | null = SUE, session = 'fresh') {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (who != null) headers.Authorization = `Bearer ${await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setJti(`${session}-${who}`).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
  const w = console.warn, e = console.error; console.warn = () => {}; console.error = () => {};
  try {
    const res = await app.request(BASE + (path === '/' ? '' : path), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env);
    return { status: res.status, body: await res.json().catch(() => null) as any };
  } finally { console.warn = w; console.error = e; }
}
const at = (name: string, fn: () => Promise<void>) => test(name, async () => {
  mock.timers.enable({ apis: ['Date'], now: NOW });
  try { await fn(); } finally { mock.timers.reset(); }
});
const count = (db: DatabaseSync, table: string) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n);
const open = async (env: any, id = 'ord-1') => (await call(env, 'POST', '/', { kind: 'orders', id })).body.case;
const receipt = (based_on: number, over: object = {}) => ({ based_on, source: 'independent', receipt_ref: 'ent_5b01', operation_key: 'ord-1', shows: 'granted', dated: DAY, ...over });
const settle = (based_on: number, over: object = {}) => ({ based_on, outcome: 'granted_once', reason_code: 'entitlement_receipt_matches', reference: 'EVR-2304', dated: DAY, ...over });
const raise = (based_on: number, over: object = {}) => ({ based_on, reason_code: 'evidence_not_available', reference: 'EVR-9', dated: DAY, ...over });
const ask = (based_on: number, over: object = {}) => ({ based_on, source: 'provider', reason_code: 'evidence_for_unknown_outcome', reference: 'EVR-2301', dated: DAY, ...over });

at('only a Super Admin reads or acts, and a write needs a recent step-up', async () => {
  const { db, env } = fixture();
  const c = await open(env);
  const calls: Array<[string, string, unknown?]> = [['GET', '/queue'], ['PUT', '/queue/cursor', { cursor: null }], ['GET', '/' + c.uid], ['POST', '/', { kind: 'orders', id: 'ord-2' }],
    ['POST', `/${c.uid}/evidence-requests`, ask(1)], ['POST', `/${c.uid}/receipts`, receipt(1)], ['POST', `/${c.uid}/outcome`, settle(1)], ['POST', `/${c.uid}/escalations`, raise(1)]];
  for (const [m, p, b] of calls) {
    assert.equal((await call(env, m, p, b, null)).status, 401, m + p);
    for (const who of [MEMBER, HQ]) assert.equal((await call(env, m, p, b, who)).status, 403, `${m} ${p} as ${who}`);
    const stale = await call(env, m, p, b, SUE, 'old');
    if (m === 'POST') assert.equal(stale.body.detail, 'step_up_required', p); else assert.equal(stale.status, 200, p);
  }
  assert.equal(count(db, 'operation_case_events'), 1);
  assert.equal(count(db, 'operation_cases'), 1);
});

at('a case opens once for an unresolved order, with what is missing left unknown', async () => {
  const { db, env } = fixture();
  const first = await call(env, 'POST', '/', { kind: 'orders', id: 'ord-1' });
  assert.equal(first.status, 200); assert.equal(first.body.opened, true);
  const c = first.body.case;
  assert.deepEqual([c.revision, c.state, c.listed_reason, c.source_id, c.listed_age_at], [1, 'open', 'paid_line_without_grant', 'ord-1', '2026-12-20 00:00:00']);
  assert.deepEqual(c.stages.map((s: any) => [s.stage, s.state]), [['approved', 'recorded'], ['locally_committed', 'recorded'], ['dispatched', 'unknown'], ['provider_confirmed', 'unknown'], ['independently_verified', 'not_recorded']]);
  assert.equal(c.history[0].actor_name, 'Sue Super');
  assert.equal(c.id, undefined);
  const again = await call(env, 'POST', '/', { kind: 'orders', id: 'ord-1' }, SAM);
  assert.equal(again.body.opened, false); assert.equal(again.body.case.uid, c.uid);
  assert.equal(count(db, 'operation_case_events'), 1);
  assert.equal(count(db, 'admin_audit_log'), 1);
  grant(db, 'ord-2');
  for (const [b, status, code] of [[{ kind: 'orders', id: 'ord-2' }, 409, 'not_unresolved'], [{ kind: 'orders', id: 'nope' }, 404, 'order_not_found'], [{ kind: 'orders' }, 400, 'order_required'], [{ kind: 'publish_sends', id: 'ord-3' }, 400, 'unknown_kind']] as const) {
    const r = await call(env, 'POST', '/', b); assert.deepEqual([r.status, r.body.error], [status, code]);
  }
  assert.equal((await call(env, 'GET', '/none')).body.error, 'case_not_found');
});

at('two people opening one order at the same moment get one case with one history line', async () => {
  const { db, env } = fixture();
  const [a, b] = await Promise.all([openCase(env, SUE, { kind: 'orders', id: 'ord-1' }, new Date()), openCase(env, SAM, { kind: 'orders', id: 'ord-1' }, new Date())]);
  assert.equal(a.case.uid, b.case.uid);
  assert.deepEqual([a.opened, b.opened].sort(), [false, true]);
  assert.equal(count(db, 'operation_case_events'), 1);
});

at('an outcome needs an independent receipt for this order, and settles once', async () => {
  const { db, env } = fixture();
  const { uid } = await open(env);
  const none = await call(env, 'POST', `/${uid}/outcome`, settle(1));
  assert.deepEqual([none.status, none.body.error], [409, 'evidence_missing']);
  assert.equal((await call(env, 'POST', `/${uid}/receipts`, receipt(1, { operation_key: 'ord-2' }))).body.error, 'receipt_for_another_operation');
  const prov = await call(env, 'POST', `/${uid}/receipts`, receipt(1, { source: 'provider', receipt_ref: 'evt_0031' }));
  assert.equal(prov.body.case.revision, 2);
  assert.deepEqual(prov.body.case.stages[3], { stage: 'provider_confirmed', state: 'recorded', at: DAY });
  assert.equal((await call(env, 'POST', `/${uid}/outcome`, settle(2))).body.error, 'evidence_missing', 'the provider alone is not independent');
  // The same receipt twice counts once and moves nothing.
  const dup = await call(env, 'POST', `/${uid}/receipts`, receipt(2, { source: 'provider', receipt_ref: 'evt_0031' }));
  assert.deepEqual([dup.body.duplicate, dup.body.case.revision, dup.body.case.receipts.length], [true, 2, 1]);
  for (const over of [{ shows: 'not_granted' }, { dated: '2026-12-24' }]) assert.equal((await call(env, 'POST', `/${uid}/receipts`, receipt(2, { source: 'provider', receipt_ref: 'evt_0031', ...over }))).body.error, 'receipt_differs');
  assert.equal((await call(env, 'POST', `/${uid}/receipts`, receipt(2))).body.case.revision, 3);
  assert.equal((await call(env, 'POST', `/${uid}/outcome`, settle(3, { outcome: 'not_granted' }))).body.error, 'receipts_disagree');
  const done = await call(env, 'POST', `/${uid}/outcome`, settle(3));
  assert.deepEqual([done.status, done.body.case.revision, done.body.case.state, done.body.case.outcome], [200, 4, 'settled', 'granted_once']);
  assert.deepEqual(done.body.case.stages[4], { stage: 'independently_verified', state: 'recorded', at: new Date(NOW).toISOString() });
  assert.deepEqual(done.body.case.history.map((h: any) => [h.revision, h.action, h.detail]), [[4, 'outcome_recorded', 'granted_once'], [3, 'receipt_recorded', 'independent:granted'], [2, 'receipt_recorded', 'provider:granted'], [1, 'opened', 'paid_line_without_grant']]);
  for (const [p, b] of [['outcome', settle(4)], ['receipts', receipt(4, { receipt_ref: 'ent_late' })], ['evidence-requests', ask(4)]] as const) assert.equal((await call(env, 'POST', `/${uid}/${p}`, b)).body.error, 'already_settled', p);
  // Recording an outcome repeats nothing: the order and its grants are as they were.
  assert.equal(count(db, 'user_products'), 0);
  assert.equal((db.prepare("SELECT status FROM orders WHERE order_ref = 'ord-1'").get() as any).status, 'paid');
  // A restored order that reads unresolved again is met by the settlement, not by a second case.
  assert.deepEqual((await call(env, 'GET', '/queue')).body.items.map((i: any) => i.id), ['ord-2', 'ord-3']);
  const again = await call(env, 'POST', '/', { kind: 'orders', id: 'ord-1' });
  assert.deepEqual([again.body.opened, again.body.case.state], [false, 'settled']);
  assert.equal(count(db, 'operation_cases'), 1);
});

at('not granted is an outcome of its own, from a receipt that shows it', async () => {
  const { db, env } = fixture();
  const { uid } = await open(env);
  grant(db, 'ord-2'); // another order's access says nothing about this one
  const only = await call(env, 'POST', `/${uid}/receipts`, receipt(1, { shows: 'not_granted' }));
  assert.deepEqual(only.body.case.stages[3], { stage: 'provider_confirmed', state: 'unknown', at: null }, 'an independent receipt is not the provider’s');
  assert.equal((await call(env, 'POST', `/${uid}/outcome`, settle(2))).body.error, 'receipts_disagree');
  assert.equal((await call(env, 'POST', `/${uid}/outcome`, settle(2, { outcome: 'not_granted' }))).body.case.outcome, 'not_granted');
});

at('an order granted while its case is open cannot settle as not granted, for one line or two', async () => {
  const { db, env } = fixture();
  db.prepare("UPDATE orders SET items_json = ? WHERE order_ref = 'ord-1'").run(JSON.stringify([item('price_a'), item('price_b')]));
  const { uid } = await open(env);
  await call(env, 'POST', `/${uid}/receipts`, receipt(1, { shows: 'not_granted' }));
  grant(db, 'ord-1');
  const no = await call(env, 'POST', `/${uid}/outcome`, settle(2, { outcome: 'not_granted' }));
  assert.deepEqual([no.status, no.body.error], [409, 'grant_recorded']);
  const c = (await call(env, 'GET', '/' + uid)).body.case;
  assert.deepEqual([c.revision, c.outcome, c.history.length], [2, null, 2]);
  assert.equal((await call(env, 'POST', `/${uid}/escalations`, raise(2))).body.case.state, 'escalated', 'the way out');
});

at('a grant that lands between the check and the save is caught, and is not reported as a moved revision', async () => {
  for (const alsoMoved of [false, true]) {
    const { db, env } = fixture();
    const { uid } = await open(env);
    await changeCase(env, SUE, uid, 'receipt_recorded', receipt(1, { shows: 'not_granted' }), new Date());
    const real = env.DB; let landed = false;
    const racing = { ...env, DB: { prepare: (q: string) => real.prepare(q), batch: async (list: any[]) => {
      if (!landed) { landed = true; grant(db, 'ord-1'); if (alsoMoved) await changeCase(env, SAM, uid, 'escalated', raise(2), new Date()); }
      return real.batch(list);
    } } };
    await assert.rejects(changeCase(racing, SUE, uid, 'outcome_recorded', settle(2, { outcome: 'not_granted' }), new Date()), (e: any) => e.code === (alsoMoved ? 'revision_conflict' : 'grant_recorded'));
    assert.equal((await readCase(env, uid, new Date())).outcome, null);
  }
});

at('a stale change applies nothing, is kept as not applied, and is answered with the current case', async () => {
  const { db, env } = fixture();
  const { uid } = await open(env);
  await call(env, 'POST', `/${uid}/receipts`, receipt(1));
  await call(env, 'POST', `/${uid}/outcome`, settle(2), SAM);
  const late = await call(env, 'POST', `/${uid}/outcome`, settle(2, { outcome: 'not_granted', reference: 'EVR-1' }));
  assert.deepEqual([late.status, late.body.error, late.body.current.revision, late.body.current.outcome], [409, 'revision_conflict', 3, 'granted_once']);
  const top = late.body.current.history[0];
  assert.deepEqual([top.applied, top.revision, top.based_on, top.detail, top.reference, top.actor_name], [false, null, 2, 'not_granted', 'EVR-1', 'Sue Super']);
  assert.equal(late.body.current.history[1].applied, true);
  for (const p of ['receipts', 'escalations']) assert.equal((await call(env, 'POST', `/${uid}/${p}`, p === 'receipts' ? receipt(1, { receipt_ref: 'ent_9999' }) : raise(1))).body.error, 'revision_conflict');
  assert.equal(count(db, 'operation_case_receipts'), 1);
  assert.equal((await call(env, 'GET', '/' + uid)).body.case.escalated_at, null);
  assert.equal((await call(env, 'POST', `/${uid}/outcome`, settle(99))).body.error, 'revision_conflict', 'a revision not reached yet is not current either');
});

at('competing reviews at the same moment: one settles, the others are kept as not applied', async () => {
  const { db, env } = fixture();
  const { uid } = await open(env);
  await changeCase(env, SUE, uid, 'receipt_recorded', receipt(1), new Date());
  const outs = await Promise.allSettled([SUE, SAM, SUE, SAM].map((who, i) => changeCase(env, who, uid, 'outcome_recorded', settle(2, { reference: `EVR-${i}` }), new Date())));
  assert.equal(outs.filter((o) => o.status === 'fulfilled').length, 1);
  for (const o of outs) if (o.status === 'rejected') { assert.ok(o.reason instanceof CaseRefusal); assert.equal(o.reason.code, 'revision_conflict'); }
  const c = await readCase(env, uid, new Date());
  assert.equal(c.revision, 3);
  assert.deepEqual(c.history.filter((h: any) => h.action === 'outcome_recorded').map((h) => h.applied).sort(), [false, false, false, true]);
  assert.equal(count(db, 'operation_case_receipts'), 1);
});

at('a receipt goes to its own case, and two different ones at the same moment store one', async () => {
  const { db, env } = fixture();
  await open(env, 'ord-1');
  const { uid } = await open(env, 'ord-2');
  const outs = await Promise.allSettled(['ent_aaaa', 'ent_bbbb'].map((receipt_ref) => changeCase(env, SUE, uid, 'receipt_recorded', receipt(1, { receipt_ref, operation_key: 'ord-2' }), new Date())));
  assert.deepEqual(outs.map((o) => o.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(count(db, 'operation_case_receipts'), 1);
  assert.equal((await readCase(env, uid, new Date())).receipts.length, 1);
});

at('a receipt that lands between the read and the save makes the outcome stale', async () => {
  const { db, env } = fixture();
  const { uid } = await open(env);
  await changeCase(env, SUE, uid, 'receipt_recorded', receipt(1), new Date());
  const real = env.DB; let landed = false;
  const racing = { ...env, DB: { prepare: (q: string) => real.prepare(q), batch: async (list: any[]) => {
    if (!landed) { landed = true; await changeCase(env, SAM, uid, 'receipt_recorded', receipt(2, { receipt_ref: 'ent_other', shows: 'not_granted' }), new Date()); }
    return real.batch(list);
  } } };
  await assert.rejects(changeCase(racing, SUE, uid, 'outcome_recorded', settle(2), new Date()), (e: any) => e.code === 'revision_conflict');
  assert.equal((await readCase(env, uid, new Date())).outcome, null);
  assert.equal(count(db, 'operation_case_receipts'), 2);
});

at('only permitted codes and dated references are stored', async () => {
  const { db, env } = fixture();
  const { uid } = await open(env);
  const cases: Array<[string, object, string]> = [
    ['outcome', settle(1, { reason_code: 'evidence_not_available' }), 'reason_code_invalid'], ['escalations', raise(1, { reason_code: 'the customer Mia called' }), 'reason_code_invalid'],
    ['evidence-requests', ask(1, { reason_code: undefined }), 'reason_code_invalid'], ['escalations', raise(1, { reference: 'mia@example.test' }), 'reference_invalid'],
    ['escalations', raise(1, { reference: 'EVR-1 and a note' }), 'reference_invalid'], ['escalations', raise(1, { reference: 'mia@example.test-1' }), 'reference_invalid'], ['escalations', raise(1, { dated: undefined }), 'date_invalid'], ['escalations', raise(1, { dated: '2026-12-26' }), 'date_invalid'],
    ['escalations', raise(1, { dated: '2026-02-30' }), 'date_invalid'], ['evidence-requests', ask(1, { source: 'member' }), 'receipt_source_invalid'], ['receipts', receipt(1, { source: 'member' }), 'receipt_source_invalid'],
    ['receipts', receipt(1, { shows: 'maybe' }), 'receipt_shows_invalid'], ['receipts', receipt(1, { receipt_ref: 'mia@example.test' }), 'receipt_ref_invalid'], ['outcome', settle(1, { outcome: 'resent' }), 'outcome_invalid'],
    ['outcome', settle(1, { based_on: undefined }), 'based_on_required'], ['outcome', settle(1, { based_on: 0 }), 'based_on_required'],
  ];
  for (const [p, b, code] of cases) { const r = await call(env, 'POST', `/${uid}/${p}`, b); assert.deepEqual([r.status, r.body.error], [400, code], p + ' ' + code); }
  assert.equal(count(db, 'operation_case_events'), 1);
  const ok = await call(env, 'POST', `/${uid}/evidence-requests`, ask(1));
  assert.deepEqual([ok.body.case.history[0].detail, ok.body.case.history[0].reason_code, ok.body.case.stages[3].state], ['provider', 'evidence_for_unknown_outcome', 'unknown']);
});

at('an escalated case comes first and stays open; settling clears it, and a settled case can be escalated', async () => {
  const { env } = fixture();
  const { uid } = await open(env, 'ord-3');
  assert.equal((await call(env, 'GET', '/queue')).body.items[2].case.state, 'open');
  const r = await call(env, 'POST', `/${uid}/escalations`, raise(1));
  assert.deepEqual([r.body.case.state, r.body.case.outcome], ['escalated', null]);
  const q = (await call(env, 'GET', '/queue', undefined, SAM)).body;
  assert.deepEqual(q.escalated.map((c: any) => c.source_id), ['ord-3']);
  assert.deepEqual([q.items[2].case.state, q.items[0].case, q.escalated_complete], ['escalated', null, true]);
  await call(env, 'POST', `/${uid}/receipts`, receipt(2, { operation_key: 'ord-3' }));
  const kept = (await call(env, 'GET', '/' + uid)).body.case; assert.equal(kept.state, 'escalated', 'a receipt does not lower it');
  await call(env, 'POST', `/${uid}/outcome`, settle(3));
  assert.deepEqual((await call(env, 'GET', '/queue')).body.escalated, []);
  const disagree = await call(env, 'POST', `/${uid}/escalations`, raise(4));
  assert.deepEqual([disagree.status, disagree.body.case.outcome, disagree.body.case.state], [200, 'granted_once', 'settled']);
  assert.equal((await call(env, 'GET', '/queue')).body.escalated.length, 1);
});

at('the saved place gets past a record that stays stuck, per operator, and survives a reload', async () => {
  const { env } = fixture();
  const first = (await call(env, 'GET', '/queue?limit=1')).body;
  assert.deepEqual([first.items[0].id, first.has_more, first.saved_cursor], ['ord-1', true, null]);
  assert.equal((await call(env, 'PUT', '/queue/cursor', { cursor: first.next_cursor })).body.saved_cursor, first.next_cursor);
  const back = (await call(env, 'GET', '/queue?limit=1')).body;
  assert.equal(back.saved_cursor, first.next_cursor);
  const second = (await call(env, 'GET', '/queue?limit=1&cursor=' + encodeURIComponent(back.saved_cursor))).body;
  assert.equal(second.items[0].id, 'ord-2');
  await call(env, 'PUT', '/queue/cursor', { cursor: second.next_cursor });
  assert.equal((await call(env, 'GET', '/queue')).body.saved_cursor, second.next_cursor);
  assert.equal((await call(env, 'GET', '/queue', undefined, SAM)).body.saved_cursor, null);
  for (const bad of ['zzz', 'WzEsMl0', encodeCursor(['2026-12-20 00:00:00', 5])]) { assert.equal((await call(env, 'PUT', '/queue/cursor', { cursor: bad })).body.error, 'invalid_cursor'); assert.equal((await call(env, 'GET', '/queue?cursor=' + bad)).body.error, 'invalid_cursor'); }
  await call(env, 'PUT', '/queue/cursor', { cursor: null });
  assert.equal((await call(env, 'GET', '/queue')).body.saved_cursor, null);
});

at('a source that cannot be read is blocked, never empty and never resolved', async () => {
  const { db, env } = fixture();
  const { uid } = await open(env);
  db.exec('DROP INDEX idx_user_products_order');
  const q = (await call(env, 'GET', '/queue')).body;
  assert.deepEqual([q.status, q.items, q.reasons[0].code], ['blocked', null, 'index_missing']);
  assert.equal((await call(env, 'GET', '/' + uid)).body.case.stages[2].state, 'unreadable');
  const r = await call(env, 'POST', '/', { kind: 'orders', id: 'ord-2' });
  assert.deepEqual([r.status, r.body.error], [503, 'source_unreadable']);
  assert.equal(count(db, 'operation_cases'), 1);
  db.exec('PRAGMA foreign_keys = OFF; DROP TABLE orders');
  assert.deepEqual((await call(env, 'GET', '/' + uid)).body.case.stages.slice(0, 3).map((s: any) => s.state), ['unreadable', 'unreadable', 'unreadable']);
  db.exec('DROP TABLE operation_cases');
  const gone = await call(env, 'GET', '/queue');
  assert.deepEqual([gone.status, gone.body.error, gone.body.items], [503, 'cases_unreadable', undefined]);
});

at('an order past the window the list reads is not called resolved', async () => {
  const { db, env } = fixture();
  const add = db.prepare("INSERT INTO orders (id, order_ref, user_id, status, items_json, created_at) VALUES (?, ?, ?, 'pending', '[]', '2026-12-21 00:00:00')");
  for (let i = 0; i < 500; i += 1) add.run('n' + i, 'new-' + i, MEMBER);
  assert.equal((await call(env, 'POST', '/', { kind: 'orders', id: 'ord-1' })).body.error, 'source_unreadable');
});

at('an order among many of the same second is found, and one granted later reads as dispatched', async () => {
  const { db, env } = fixture(['ord-1']);
  const add = db.prepare("INSERT INTO orders (id, order_ref, user_id, status, items_json, created_at, paid_at) VALUES (?, ?, ?, 'paid', ?, '2026-12-20 00:00:00', '2026-12-20 00:00:00')");
  for (let i = 0; i < 150; i += 1) add.run('a' + i, `aaa-${String(i).padStart(3, '0')}`, MEMBER, JSON.stringify([item('price_a')]));
  const c = await open(env, 'ord-1');
  assert.equal(c.source_id, 'ord-1');
  grant(db, 'ord-1');
  assert.deepEqual((await call(env, 'GET', '/' + c.uid)).body.case.stages[2], { stage: 'dispatched', state: 'recorded', at: '2026-12-24 09:00:00' });
});

at('history and receipts cannot be rewritten, and no member detail is in what is stored or answered', async () => {
  const { db, env } = fixture();
  const { uid } = await open(env);
  const r = await call(env, 'POST', `/${uid}/receipts`, receipt(1));
  assert.throws(() => db.exec("UPDATE operation_case_events SET detail = 'x'"), /operation_case_event_immutable/);
  assert.throws(() => db.exec("UPDATE operation_case_receipts SET shows = 'not_granted'"), /operation_case_receipt_immutable/);
  const text = JSON.stringify([r.body, (await call(env, 'GET', '/queue')).body]);
  for (const s of ['mia@', 'Mia Member', 'items_json', 'price_a']) assert.ok(!text.includes(s), s);
});
