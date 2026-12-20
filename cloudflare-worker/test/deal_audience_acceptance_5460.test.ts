/**
 * #5460 (ADP-05) acceptance for the Audience tab, agreed with S12 on #5458: what the editor must show for a stale
 * audience save and for an empty selection, read through the same routes the editor calls (the draft save and
 * `GET /:uid/readiness`). It pins today's server answers so the tab can be wired to them; it changes no route.
 * Synthetic data only.
 *
 *   A1  an empty `invited` selection saves, readiness says `recipients_missing` with the `edit_audience` repair,
 *       and although submit and a second admin's approval go through, publish refuses it and releases nothing
 *   A2  a stale audience save conflicts and names the field; readiness still reads the audience that won
 *   A3  clearing the audience: readiness says `audience_missing`, and submit refuses with `audience_required`
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/deal_audience_acceptance_5460.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { SCHEMA_OPTIONS, openSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import adminDealPreparations from '../src/routes/admin_deal_preparations.ts';
import { mount as packageMount } from '../src/routes/admin_deal_package.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const AUTHOR = 1, REVIEWER = 6, SUPER = 7, PARTNER = 2;
const IVY = 20, IAN = 21, UNA = 22;
const ROLE: Record<number, string> = { 1: 'admin', 6: 'admin', 7: 'admin', 2: 'partner', 20: 'investor', 21: 'investor', 22: 'investor', 30: 'founder' };
const CO = 70, PROJ = 10;
const BASE = {
  title: 'Harbor Ledger Seed', summary: 'Ledger tooling for harbours.', description: 'A seed round for Harbor Ledger.', sector: 'fintech',
  instrument: 'SAFE', currency: 'USD', target_raise: 1000000, minimum_check: 25000,
};

function freshDb(): DatabaseSync {
  const db: DatabaseSync = openSchema({}, SCHEMA_OPTIONS as any);
  db.exec(`
    INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES
      (1, 'admin', 'Ada Author', 'ada@example.test', 1, NULL), (6, 'admin', 'Bea Reviewer', 'bea@example.test', 1, NULL),
      (7, 'admin', 'Cy Super', 'cy@example.test', 1, NULL), (2, 'partner', 'Pia Partner', 'pia@example.test', 1, NULL),
      (20, 'investor', 'Ivy Investor', 'ivy@example.test', 1, NULL), (21, 'investor', 'Ian Investor', 'ian@example.test', 1, NULL),
      (22, 'investor', 'Una Outsider', 'una@example.test', 1, NULL), (30, 'founder', 'Fay Founder', 'fay@example.test', 1, 300);
    INSERT INTO super_admins (user_id) VALUES (7);
    INSERT INTO founders (id, name, email) VALUES (300, 'Fay Founder', 'fay@example.test');
    INSERT INTO company_profiles (id, uid, company_name) VALUES (70, 'co-70', 'Harbor Ledger Inc');
    INSERT INTO projects (id, name, company_id, sector, founder_id) VALUES (10, 'Harbor Ledger', 70, 'fintech', 300);
    INSERT INTO pairwise_ndas (party_a_user_id, party_b_user_id, status) VALUES (30, 20, 'active');
  `);
  return db;
}

const app = (() => {
  const a = new Hono();
  a.route('/api/admin/deals', packageMount.router as any);
  a.route('/api/admin/deals', adminDealPreparations as any);
  a.onError((err: any, c) => {
    const st = AUTH_ERROR_STATUSES[err?.message ?? ''];
    return st ? c.json({ detail: err.message }, st) : c.json({ detail: 'Internal server error', m: String(err?.message) }, 500);
  });
  return a;
})();

async function call(db: DatabaseSync, who: number, path: string, init: { method?: string; body?: unknown } = {}) {
  const tok = await new SignJWT({ user_id: who, role: ROLE[who] }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.fetch(new Request(`http://x/api/admin/deals${path}`, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${tok}` },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  }), { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any);
  const text = await res.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { /* asserted on text */ }
  return { status: res.status, body, text };
}

let seq = 0;
const key = (tag = 'op') => `${tag}-${String(++seq).padStart(6, '0')}`;
const row = (db: DatabaseSync, sql: string, ...args: any[]) => db.prepare(sql).get(...args) as any;
const lock = (db: DatabaseSync, uid: string) => Number(row(db, 'SELECT lock_version AS n FROM deal_preparations WHERE uid = ?', uid).n);
const working = (db: DatabaseSync, uid: string) => String(row(db, 'SELECT r.uid AS u FROM deal_preparations p JOIN deal_preparation_revisions r ON r.id = p.working_revision_id WHERE p.uid = ?', uid).u);
const revisions = (db: DatabaseSync) => Number(row(db, 'SELECT COUNT(*) AS n FROM deal_preparation_revisions').n);
const releases = (db: DatabaseSync) => Number(row(db, 'SELECT COUNT(*) AS n FROM deal_preparation_releases').n);

/** A private draft with complete terms and no audience yet, created and saved by `who` through the router. */
async function draft(db: DatabaseSync, who = AUTHOR) {
  const post = await call(db, who, '', { body: { company_id: CO, project_id: PROJ, operation_key: key('c'), content: BASE } });
  assert.equal(post.status, 201, post.text);
  return post.body.preparation_uid as string;
}
const saveAudience = (db: DatabaseSync, who: number, uid: string, audience: unknown, expected = lock(db, uid)) =>
  call(db, who, `/${uid}`, { method: 'PATCH', body: { expected_revision: expected, operation_key: key('a'), changes: { audience_manifest: audience } } });
const submit = (db: DatabaseSync, uid: string, who = AUTHOR) => call(db, who, `/${uid}/submit`, { body: { expected_revision: lock(db, uid), operation_key: key('s') } });
const approve = (db: DatabaseSync, uid: string, who = REVIEWER, revision_uid = working(db, uid)) =>
  call(db, who, `/${uid}/review`, { body: { decision: 'approve', revision_uid, operation_key: key('r') } });
const publish = (db: DatabaseSync, uid: string, revision_uid = working(db, uid)) => call(db, SUPER, `/${uid}/publish`, { body: { revision_uid, operation_key: key('p') } });

const audienceCheck = async (db: DatabaseSync, uid: string) => {
  const res = await call(db, AUTHOR, `/${uid}/readiness`);
  assert.equal(res.status, 200, res.text);
  const c = res.body.result.checks.find((x: any) => x.id === 'audience_selected');
  return { state: c.state, code: c.code, repair: c.repair };
};

test('A1 · an empty invited selection saves; readiness names recipients_missing; approval passes but publish refuses it', async () => {
  const db = freshDb();
  try {
    const uid = await draft(db);
    const saved = await saveAudience(db, AUTHOR, uid, { audience: 'invited', recipients: [] });
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual(await audienceCheck(db, uid), { state: 'fail', code: 'recipients_missing', repair: 'edit_audience' });
    // S12's finding (#5458 comment 7569827817): today these pass, so the tab must show the readiness line before Submit.
    assert.equal((await submit(db, uid)).status, 200);
    assert.equal((await approve(db, uid)).status, 200);
    const pub = await publish(db, uid);
    assert.deepEqual([pub.status, pub.body.error], [409, 'release_not_ready'], pub.text);
    assert.equal(releases(db), 0);
  } finally { db.close(); }
});

test('A2 · a stale audience save conflicts and names the field; readiness still reads the audience that won', async () => {
  const db = freshDb();
  try {
    const uid = await draft(db);
    const start = lock(db, uid);
    assert.equal((await saveAudience(db, AUTHOR, uid, { audience: 'invited', recipients: [IVY] }, start)).status, 200);
    const before = revisions(db);
    const stale = await saveAudience(db, REVIEWER, uid, { audience: 'invited', recipients: [] }, start);
    assert.deepEqual([stale.status, stale.body.error], [409, 'revision_conflict'], stale.text);
    assert.deepEqual(stale.body.fields.map((f: any) => f.key), ['audience_manifest']);
    assert.equal(revisions(db), before, 'the stale save wrote no revision');
    assert.deepEqual(await audienceCheck(db, uid), { state: 'pass', code: 'ok', repair: 'none' });
  } finally { db.close(); }
});

test('A3 · a cleared audience reads audience_missing, and submit refuses it with audience_required', async () => {
  const db = freshDb();
  try {
    const uid = await draft(db);
    assert.equal((await saveAudience(db, AUTHOR, uid, { audience: 'invited', recipients: [IVY] })).status, 200);
    assert.equal((await saveAudience(db, AUTHOR, uid, null)).status, 200);
    assert.deepEqual(await audienceCheck(db, uid), { state: 'fail', code: 'audience_missing', repair: 'edit_audience' });
    const sub = await submit(db, uid);
    assert.deepEqual([sub.status, sub.body.error], [422, 'audience_required'], sub.text);
  } finally { db.close(); }
});
