/**
 * #10167 (part of #5460) — the investor picker an invited audience is chosen with, and the saves it feeds. Through
 * the router over a private copy of the cached schema; synthetic data only.
 *
 *   P1  an admin lists investors: id and name only, keyset-paged, `q` on the name, no email in the body
 *   P2  no match is an empty page, never an error: `{ items: [], next_cursor: null }`
 *   P3  a failed read is `503 picker_unavailable`, never an empty list
 *   P4  refused: a partner (403) and a signed-out caller (401); an inactive investor or a non-investor is not listed
 *   P5  an empty `invited` audience reads `recipients_missing` with the `edit_audience` repair before Submit
 *   P6  picked ids save through the draft save and readiness passes; a stale save of other picks conflicts, names
 *       the field and changes nothing
 *   P7  the bounds stay the parser's: a 26th pick, a duplicate and picks on a teaser are refused field by field
 *   P8  limit and cursor are validated: 0, junk and over-cap limits fall back or clamp; a junk cursor is the first page
 *   P9  name ties page by id: two investors with one name never repeat or skip across pages
 *   P10 scope: any platform admin with `read` lists (Super Admin or not); a disabled investor reads as absent (200
 *       and an empty page), which is not the same answer as an unavailable read (503)
 *   P11 owner answer A: the investor licence lists, not the role alone
 *   P12 part 2: `ids` answers which saved recipients the picker would list, by the same rule, and nothing wider; a
 *       malformed `ids` is 400 `invalid_ids`, after the admin gate and before any read
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/deal_investor_picker_10167.test.ts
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

/** A D1 whose investor list read rejects, as an unavailable store would; every other read is untouched. */
const failing = (d1: any) => ({ ...d1, prepare: (sql: string) => {
  if (!(/FROM users/i.test(sql) && /investor/i.test(sql))) return d1.prepare(sql);
  // As D1 fails: the statement is built, and its execution rejects.
  const reject = async () => { throw new Error('synthetic: investor read unavailable'); };
  const stmt: any = { all: reject, first: reject, run: reject, raw: reject };
  stmt.bind = () => stmt;
  return stmt;
} });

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

async function call(db: DatabaseSync, who: number, path: string, init: { method?: string; body?: unknown; failInvestorRead?: boolean } = {}) {
  const tok = await new SignJWT({ user_id: who, role: ROLE[who] }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.fetch(new Request(`http://x/api/admin/deals${path}`, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${tok}` },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  }), { JWT_SECRET, ENVIRONMENT: 'development', DB: init.failInvestorRead ? failing(d1Over(db)) : d1Over(db) } as any);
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

const pick = (db: DatabaseSync, who: number, qs = '', failInvestorRead = false) => call(db, who, `/pickers/investors${qs}`, { failInvestorRead });

test('P1 · an admin lists investors: id and name only, paged, q matches the name', async () => {
  const db = freshDb();
  try {
    const all = await pick(db, AUTHOR, '?limit=2');
    assert.equal(all.status, 200, all.text);
    assert.deepEqual(all.body.items, [{ id: IVY, name: 'Ivy Investor' }, { id: IAN, name: 'Ian Investor' }]);
    assert.equal(typeof all.body.next_cursor, 'string');
    const next = await pick(db, AUTHOR, `?limit=2&cursor=${all.body.next_cursor}`);
    assert.deepEqual(next.body, { items: [{ id: UNA, name: 'Una Outsider' }], next_cursor: null });
    assert.deepEqual((await pick(db, AUTHOR, '?q=Ian')).body.items, [{ id: IAN, name: 'Ian Investor' }]);
    assert.doesNotMatch(all.text, /@example\.test/, 'no email leaves the picker');
  } finally { db.close(); }
});

test('P2 · no match is an empty page, never an error', async () => {
  const db = freshDb();
  try {
    const none = await pick(db, AUTHOR, '?q=Nobody');
    assert.deepEqual([none.status, none.body], [200, { items: [], next_cursor: null }]);
  } finally { db.close(); }
});

test('P3 · a failed read is 503 picker_unavailable, never an empty list', async () => {
  const db = freshDb();
  try {
    const down = await pick(db, AUTHOR, '', true);
    assert.deepEqual([down.status, down.body?.error], [503, 'picker_unavailable'], down.text);
    assert.equal(down.body?.items, undefined);
  } finally { db.close(); }
});

test('P4 · a partner and a signed-out caller are refused; an inactive investor or a non-investor is not listed', async () => {
  const db = freshDb();
  try {
    assert.equal((await pick(db, PARTNER)).status, 403);
    const anon = await app.fetch(new Request('http://x/api/admin/deals/pickers/investors'), { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any);
    assert.equal(anon.status, 401);
    assert.ok(!(await pick(db, AUTHOR)).body.items.some((x: any) => [AUTHOR, REVIEWER, SUPER, PARTNER, 30].includes(x.id)), 'admins, partners and founders are never listed');
    db.exec('UPDATE users SET is_active = 0 WHERE id = 22');
    assert.deepEqual((await pick(db, AUTHOR)).body.items.map((x: any) => x.id), [IVY, IAN]);
  } finally { db.close(); }
});

test('P5 · before Submit, an empty invited audience reads recipients_missing with the edit_audience repair', async () => {
  const db = freshDb();
  try {
    const uid = await draft(db);
    assert.equal((await saveAudience(db, AUTHOR, uid, { audience: 'invited', recipients: [] })).status, 200);
    const res = await call(db, AUTHOR, `/${uid}/readiness`);
    const c = res.body.result.checks.find((x: any) => x.id === 'audience_selected');
    assert.deepEqual([c.state, c.code, c.repair], ['fail', 'recipients_missing', 'edit_audience']);
  } finally { db.close(); }
});

test('P6 · picked ids save and pass readiness; a stale save of other picks conflicts and changes nothing', async () => {
  const db = freshDb();
  try {
    const uid = await draft(db);
    const start = lock(db, uid);
    const picked = (await pick(db, AUTHOR, '?q=Ivy')).body.items.map((x: any) => x.id);
    assert.deepEqual(picked, [IVY]);
    assert.equal((await saveAudience(db, AUTHOR, uid, { audience: 'invited', recipients: picked }, start)).status, 200);
    const res = await call(db, AUTHOR, `/${uid}/readiness`);
    const c = res.body.result.checks.find((x: any) => x.id === 'audience_selected');
    assert.deepEqual([c.state, c.code], ['pass', 'ok']);
    const before = revisions(db);
    const stale = await saveAudience(db, REVIEWER, uid, { audience: 'invited', recipients: [IAN] }, start);
    assert.deepEqual([stale.status, stale.body.error], [409, 'revision_conflict'], stale.text);
    assert.deepEqual(stale.body.fields.map((f: any) => f.key), ['audience_manifest']);
    assert.equal(revisions(db), before);
    assert.deepEqual((await call(db, AUTHOR, `/${uid}`)).body.preparation.content.audience_manifest, { audience: 'invited', recipients: [IVY] });
  } finally { db.close(); }
});

test('P7 · the bounds stay the parser’s: a 26th pick, a duplicate and picks on a teaser are refused field by field', async () => {
  const db = freshDb();
  try {
    const uid = await draft(db);
    const cases: Array<[unknown, string]> = [
      [{ audience: 'invited', recipients: Array.from({ length: 26 }, (_, k) => 100 + k) }, 'recipients_over_bound'],
      [{ audience: 'invited', recipients: [IVY, IVY] }, 'recipient_duplicate'],
      [{ audience: 'marketplace_teaser', recipients: [IVY] }, 'recipients_on_teaser'],
    ];
    for (const [audience, code] of cases) {
      const res = await saveAudience(db, AUTHOR, uid, audience);
      assert.equal(res.status, 422, res.text);
      assert.equal(res.body.error, 'invalid_fields');
      assert.match(JSON.stringify(res.body.fields), new RegExp(code));
    }
  } finally { db.close(); }
});

test('P8 · limit and cursor are validated: bad limits fall back or clamp, a junk cursor is the first page', async () => {
  const db = freshDb();
  try {
    const ins = db.prepare("INSERT INTO users (id, role, name, email, is_active) VALUES (?, 'investor', ?, ?, 1)");
    for (let k = 0; k < 60; k += 1) ins.run(100 + k, `Synthetic Investor ${k}`, `si${k}@example.test`);
    assert.equal((await pick(db, AUTHOR, '?limit=0')).body.items.length, 20, 'limit 0 falls back to 20');
    assert.equal((await pick(db, AUTHOR, '?limit=abc')).body.items.length, 20, 'a non-number falls back to 20');
    assert.equal((await pick(db, AUTHOR, '?limit=999')).body.items.length, 50, 'the cap is 50');
    const first = (await pick(db, AUTHOR, '?limit=5')).body.items.map((x: any) => x.id);
    for (const junk of ['x', '-3', '1e3', '0']) {
      assert.deepEqual((await pick(db, AUTHOR, `?limit=5&cursor=${junk}`)).body.items.map((x: any) => x.id), first, `cursor ${junk}`);
    }
  } finally { db.close(); }
});

test('P9 · name ties page by id: every investor appears once across pages', async () => {
  const db = freshDb();
  try {
    const ins = db.prepare("INSERT INTO users (id, role, name, email, is_active) VALUES (?, 'investor', 'Same Name', ?, 1)");
    for (const id of [205, 201, 203, 202, 204]) ins.run(id, `same${id}@example.test`);
    const seen: number[] = [];
    let cursor = '';
    for (let guard = 0; guard < 10; guard += 1) {
      const page = (await pick(db, AUTHOR, `?q=Same&limit=2${cursor ? `&cursor=${cursor}` : ''}`)).body;
      seen.push(...page.items.map((x: any) => x.id));
      if (!page.next_cursor) break;
      cursor = page.next_cursor;
    }
    assert.deepEqual(seen, [201, 202, 203, 204, 205]);
  } finally { db.close(); }
});

test('P10 · any platform admin lists; a disabled investor reads as absent (200, empty), not as unavailable (503)', async () => {
  const db = freshDb();
  try {
    assert.equal((await pick(db, REVIEWER)).status, 200, 'a non-Super admin with read');
    assert.equal((await pick(db, SUPER)).status, 200, 'a Super Admin');
    db.exec("UPDATE users SET is_active = 0 WHERE role = 'investor'");
    const disabled = await pick(db, AUTHOR);
    assert.deepEqual([disabled.status, disabled.body], [200, { items: [], next_cursor: null }]);
    const down = await pick(db, AUTHOR, '', true);
    assert.equal(down.status, 503);
    assert.notDeepEqual(down.body, disabled.body);
  } finally { db.close(); }
});

test('P11 · owner answer A (10 Dec): the investor licence lists, not the role alone', async () => {
  const db = freshDb();
  try {
    db.exec(`
      INSERT INTO users (id, role, name, email, is_active) VALUES
        (40, 'founder', 'Gus Granted', 'gus@example.test', 1), (41, 'founder', 'Rae Revoked', 'rae@example.test', 1),
        (42, 'investor', 'Sid Suspended', 'sid@example.test', 1), (43, 'investor', 'Lia Licensed', 'lia@example.test', 1);
      INSERT INTO account_licences (user_id, licence, source, granted_at, revoked_at) VALUES
        (40, 'investor', 'admin', '2026-12-01', NULL), (41, 'investor', 'admin', '2026-12-01', '2026-12-05');
      INSERT INTO licences (uid, licence_ref, licence_family, licence_type, holder_type, holder_id, status, created_at) VALUES
        ('lic-42', 'U-42', 'user', 'investor', 'user', '42', 'suspended', '2026-12-01'),
        ('lic-43', 'U-43', 'user', 'investor', 'user', '43', 'active', '2026-12-01');
    `);
    const ids = (await pick(db, AUTHOR, '?limit=50')).body.items.map((i: any) => i.id);
    assert.ok(ids.includes(40), 'a live investor grant on another primary role is listed');
    assert.ok(!ids.includes(41), 'a revoked grant is not');
    assert.ok(!ids.includes(42), 'an investor role whose licence is suspended is not');
    assert.ok(ids.includes(43), 'an investor role whose licence is active is');
    assert.ok(!ids.includes(30), 'a founder with no investor licence is not');
  } finally { db.close(); }
});

test('P12 · part 2: ids answers which saved recipients the picker would list, and a malformed ids is refused', async () => {
  const db = freshDb();
  try {
    const found = await pick(db, AUTHOR, `?ids=${UNA},${IVY},30,999`);
    assert.equal(found.status, 200, found.text);
    assert.deepEqual(found.body, { items: [{ id: IVY, name: 'Ivy Investor' }, { id: UNA, name: 'Una Outsider' }], next_cursor: null },
      'the investors among the ids, by id; a founder and an unknown id are absent');
    assert.doesNotMatch(found.text, /@example\.test/, 'no email');
    assert.deepEqual((await pick(db, AUTHOR, `?ids=${IVY},${IAN}&limit=1&q=zzz&cursor=999`)).body.items.map((i: any) => i.id), [IVY, IAN],
      'ids is the whole question: q, cursor and limit do not narrow it');
    assert.deepEqual((await pick(db, AUTHOR, `?ids=${IVY},${IVY}`)).body.items, [{ id: IVY, name: 'Ivy Investor' }], 'a repeated id is one');
    db.exec(`UPDATE users SET is_active = 0 WHERE id = ${IAN}`);
    assert.deepEqual((await pick(db, AUTHOR, `?ids=${IAN}`)).body, { items: [], next_cursor: null }, 'a deactivated recipient is not listed');
    assert.equal((await pick(db, AUTHOR, '?ids=')).body.items.length, 2, 'a blank ids is the ordinary listing');
    const tooMany = Array.from({ length: 26 }, (_, i) => i + 1).join(',');
    for (const bad of ['abc', '1,,2', '0', '-1', '1.5', `${IVY},`, tooMany]) {
      const res = await pick(db, AUTHOR, `?ids=${encodeURIComponent(bad)}`);
      assert.equal(res.status, 400, `${bad}: ${res.text}`);
      assert.equal(res.body.code ?? res.body.detail?.code ?? res.body.error, 'invalid_ids', res.text);
    }
    assert.equal((await pick(db, AUTHOR, `?ids=${Array.from({ length: 25 }, (_, i) => i + 1).join(',')}`)).status, 200, '25 ids are allowed');
    assert.equal((await pick(db, PARTNER, '?ids=abc')).status, 403, 'the admin gate comes before the ids check');
    assert.equal((await pick(db, AUTHOR, `?ids=${IVY}`, true)).status, 503, 'a failed lookup is unavailable, never an empty answer');
  } finally { db.close(); }
});
