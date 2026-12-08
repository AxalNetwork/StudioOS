/**
 * D9795 (#9795): share class and currency changes in History, who set the currency, the class edit precondition,
 * and Remove class. Synthetic ventures, people and classes only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';

import captable from '../src/routes/captable.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-d9795-0123456789';

// 1 admin · 4 owner · 5 co-founder · 6 advisor · 9 another venture's founder
const USERS: Array<[number, string, number | null, string]> = [[1, 'admin', null, 'Quinn Admin'], [4, 'founder', 40, 'Ada Owner'], [5, 'founder', 50, 'Ben Cofounder'], [6, 'advisor', null, 'Ari Advisor'], [9, 'founder', 90, 'Oz Other']];
const ADMIN = 1, OWNER = 4, COFOUNDER = 5, ADVISOR = 6, OTHER = 9;

function built(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  return db;
}
const BUILT = built();

function fresh() {
  const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true });
  const objs = BUILT.prepare(`SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
                               ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END`).all() as any[];
  for (const o of objs) { try { db.exec(o.sql); } catch { /* views and triggers naming absent objects */ } }
  db.exec('PRAGMA foreign_keys = OFF');
  for (const [id, role, founder, name] of USERS) {
    db.prepare('INSERT INTO users (id, uid, email, name, role, founder_id, is_active, subscription_tier) VALUES (?, ?, ?, ?, ?, ?, 1, ?)')
      .run(id, `u-${id}`, `person${id}@example.test`, name, role, founder, 'studio');
  }
  db.exec(`INSERT INTO projects (id, uid, name, founder_id) VALUES (10, 'p-10', 'Synthetic Venture', 40), (20, 'p-20', 'Other Venture', 90);
    INSERT INTO project_members (project_id, user_id, role, status) VALUES (10, ${COFOUNDER}, 'cofounder', 'accepted'), (10, ${ADVISOR}, 'advisor', 'accepted');
    INSERT INTO cap_table_holders (id, user_id, project_id, name, shares, ownership_pct, founder_role) VALUES (1, 4, 10, 'Ada Owner', 0, 0, 'CEO'), (2, 5, 10, 'Ben Cofounder', 0, 0, 'CTO');
    INSERT INTO data_room_files (id, uid, project_id, name, r2_key, content_type) VALUES (1, 'f-1', 10, 'Founders RSPA.pdf', 'k/rspa', 'application/pdf');
    INSERT INTO raise_rounds (id, uid, project_id, name, status) VALUES (1, 'rd-1', 10, 'Seed', 'active');
    INSERT INTO raise_closes (id, uid, project_id, round_id, name, sequence, state, closed_date) VALUES (1, 'cl-second', 10, 1, 'Second close', 1, 'closed', '2026-10-09');
    INSERT INTO raise_prospects (id, uid, project_id, name, firm, stage, amount, commit_status, instrument, close_id) VALUES
      (1, 'pr-harbor', 10, 'Hal Partner', 'Harbor Seed Fund', 'committed', 600000, 'signed', 'equity', 1);`);
  return { db, env: { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' } as any };
}

async function call(f: any, id: number, path: string, method = 'GET', body?: unknown) {
  const token = await new SignJWT({ user_id: id }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const saved = [console.warn, console.error]; console.warn = () => {}; console.error = () => {};
  try {
    const res = await captable.request(path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }, f.env);
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, body: json, text };
  } finally { [console.warn, console.error] = saved; }
}


const changes = async (f: any) => (await call(f, OWNER, '/record/10/history?section=changes&page_size=100')).body.rows.map((r: any) => r.activity);
const classRow = (f: any, uid: string) => f.db.prepare('SELECT * FROM cap_table_share_classes WHERE uid = ?').get(uid) as any;

async function withClasses() {
  const f = fresh();
  const mk = async (body: Record<string, unknown>) => {
    const r = await call(f, OWNER, '/record/10/classes', 'POST', body);
    assert.equal(r.status, 201, r.text);
    return r.body.class;
  };
  return { f, common: await mk({ name: 'Common', kind: 'common' }), pool: await mk({ name: 'Options', kind: 'option_pool', authorized_shares: 1_000_000 }) };
}

test('each class and currency write appears once in History › Changes, under its own action', async () => {
  const { f, common, pool } = await withClasses();
  assert.equal((await call(f, OWNER, `/record/10/classes/${common.uid}`, 'PATCH', { name: 'Common A', updated_at: common.updated_at })).status, 200);
  assert.equal((await call(f, OWNER, '/record/10/currency', 'PUT', { currency: 'EUR' })).status, 200);
  assert.equal((await call(f, OWNER, `/record/10/classes/${pool.uid}`, 'DELETE', {})).status, 200);
  const acts = (await changes(f)).map((a: any) => a.action).sort();
  assert.deepEqual(acts, ['captable.class.created', 'captable.class.created', 'captable.class.removed', 'captable.class.updated', 'captable.currency.set']);
  const updated = (await changes(f)).find((a: any) => a.action === 'captable.class.updated');
  assert.deepEqual(updated.details.fields, ['name']);
  assert.equal(updated.user_name, 'Ada Owner');
});

test('the record read names who set the currency and when; before it is set, both are null', async () => {
  const f = fresh();
  const before = (await call(f, OWNER, '/record/10')).body.currency;
  assert.deepEqual(before, { code: 'USD', source: 'default', set_by: null, updated_at: null });
  assert.equal((await call(f, OWNER, '/record/10/currency', 'PUT', { currency: 'CHF' })).status, 200);
  const after = (await call(f, OWNER, '/record/10')).body.currency;
  assert.deepEqual([after.code, after.source, after.set_by], ['CHF', 'set', 'Ada Owner']);
  assert.match(after.updated_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  // A setter with no name on file reads null (Not recorded on the page), never an email.
  f.db.prepare("UPDATE users SET name = '  ' WHERE id = ?").run(OWNER);
  const blank = (await call(f, OWNER, '/record/10'));
  assert.equal(blank.body.currency.set_by, null);
  assert.ok(!blank.text.includes('@example.test'), 'no email leaves the read');
});

test('a class edit names the updated_at it read: a stale one is refused 409 and changes nothing', async () => {
  const { f, common } = await withClasses();
  const missing = await call(f, OWNER, `/record/10/classes/${common.uid}`, 'PATCH', { name: 'No precondition' });
  assert.deepEqual([missing.status, missing.body.error], [400, 'incomplete']);
  assert.deepEqual(missing.body.missing, ['updated_at']);
  // Someone else's edit lands after this editor read the class.
  f.db.prepare("UPDATE cap_table_share_classes SET name = 'Edited elsewhere', updated_at = '2030-01-01 00:00:00' WHERE uid = ?").run(common.uid);
  const stale = await call(f, OWNER, `/record/10/classes/${common.uid}`, 'PATCH', { name: 'Mine', updated_at: common.updated_at });
  assert.equal(stale.status, 409, stale.text);
  assert.equal(stale.body.error, 'class_changed');
  assert.match(stale.body.message, /changed this share class after you opened it/);
  assert.equal(stale.body.current.name, 'Edited elsewhere', 'the refusal carries the class as it is now');
  assert.equal(classRow(f, common.uid).name, 'Edited elsewhere', 'nothing was written');
  assert.ok(!(await changes(f)).some((a: any) => a.action === 'captable.class.updated'), 'a refused edit writes no History line');
  const fresh2 = await call(f, OWNER, `/record/10/classes/${common.uid}`, 'PATCH', { name: 'Mine', updated_at: '2030-01-01 00:00:00' });
  assert.equal(fresh2.status, 200, fresh2.text);
  assert.equal(classRow(f, common.uid).name, 'Mine');
});

test('Remove is refused while any issuance names the class, whatever its status, and succeeds for an unused one', async () => {
  const { f, common, pool } = await withClasses();
  const spare = (await call(f, OWNER, '/record/10/classes', 'POST', { name: 'Series Seed', kind: 'preferred' })).body.class;
  // A proposal (not yet recorded) already holds the common class.
  assert.equal((await call(f, COFOUNDER, '/record/10/proposals', 'POST', { kind: 'founding', holder_name: 'Wanda Waiting', class_uid: common.uid, shares: 10, issued_on: '2026-10-01', source: 'typed' })).status, 201);
  // A grant from the pool, then voided: the void row still names the pool.
  const g = await call(f, OWNER, '/record/10/issuances', 'POST', { kind: 'grant', holder_name: 'Kai Engineer', class_uid: pool.uid, shares: 1_000, price_per_share_micros: 100_000, issued_on: '2026-07-01', source: 'typed' });
  assert.equal(g.status, 201, g.text);
  assert.equal((await call(f, OWNER, `/record/10/issuances/${g.body.issuance.uid}/void`, 'POST', { reason: 'Wrong person' })).status, 200);
  for (const [cls, n] of [[common, 1], [pool, 1]] as const) {
    const r = await call(f, OWNER, `/record/10/classes/${cls.uid}`, 'DELETE', {});
    assert.equal(r.status, 409, r.text);
    assert.deepEqual([r.body.error, r.body.issuances], ['class_in_use', n]);
    assert.ok(classRow(f, cls.uid), 'the class is still there');
  }
  // A row that only names it as the class shares move FROM (a conversion out of it) refuses it too.
  f.db.prepare("INSERT INTO cap_table_issuances (uid, project_id, kind, holder_name, from_class_id, shares, source, status, origin) VALUES ('conv-1', 10, 'conversion', 'Cy Converter', ?, 5, 'typed', 'proposed', 'owner')")
    .run(classRow(f, spare.uid).id);
  assert.equal((await call(f, OWNER, `/record/10/classes/${spare.uid}`, 'DELETE', {})).body.error, 'class_in_use');
  f.db.prepare("DELETE FROM cap_table_issuances WHERE uid = 'conv-1'").run();
  const ok = await call(f, OWNER, `/record/10/classes/${spare.uid}`, 'DELETE', {});
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(ok.body, { removed: spare.uid });
  assert.equal(classRow(f, spare.uid), undefined);
  assert.equal((await changes(f)).filter((a: any) => a.action === 'captable.class.removed').length, 1);
  assert.equal((await call(f, OWNER, `/record/10/classes/${spare.uid}`, 'DELETE', {})).status, 404, 'removing it twice is a 404');
});

test('a co-founder, another venture and an admin without a reason stay refused', async () => {
  const { f, common } = await withClasses();
  for (const [method, body] of [['PATCH', { name: 'x', updated_at: common.updated_at }], ['DELETE', {}]] as const) {
    const co = await call(f, COFOUNDER, `/record/10/classes/${common.uid}`, method, body);
    assert.deepEqual([co.status, co.body.error], [403, 'owner_records'], `${method}: a co-founder proposes, never edits a class`);
    assert.notEqual((await call(f, OTHER, `/record/10/classes/${common.uid}`, method, body)).status, 200, `${method}: another venture's founder`);
    const admin = await call(f, ADMIN, `/record/10/classes/${common.uid}`, method, body);
    assert.deepEqual([admin.status, admin.body.error], [400, 'reason_required'], `${method}: an admin without a reason`);
  }
  assert.ok(classRow(f, common.uid), 'nothing was removed');
  const withReason = await call(f, ADMIN, `/record/10/classes/${common.uid}`, 'DELETE', { reason: 'Duplicate class created by mistake' });
  assert.equal(withReason.status, 200, withReason.text);
});
