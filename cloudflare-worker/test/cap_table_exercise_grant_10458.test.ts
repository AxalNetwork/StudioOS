/**
 * #10458 (D10458) — an option exercise names the grant it came from, or none.
 *
 * WHAT IS PINNED, on the real migrated schema through the cap-table routes:
 *   - an exercise with `related_uid` naming the holder's own recorded grant from
 *     the same pool is recorded, and the record returns the link;
 *   - naming another holder's grant (`grant_other_holder`), another pool's
 *     grant (`grant_other_pool`), something that is not a recorded grant
 *     (`bad_related_uid`), or more than the grant has left (`grant_exceeded`,
 *     409) is refused;
 *   - an exercise with no link is still recorded (no guess is made);
 *   - the pool's `options_granted`, `options_exercised` and `unallocated` are
 *     the same with and without the link.
 * Synthetic venture and holders only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/cap_table_exercise_grant_10458.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';

import captable from '../src/routes/captable.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { splitStatements } from './_baseline.mjs';
import { BASELINE_CUTOFF, migrationNumber, compareMigrations } from '../../scripts/lib/migrationPlan.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const MIGRATIONS = resolve(ROOT, 'cloudflare-worker/sql/migrations');
const RECORD = '573_cap_table_record.sql';
const JWT_SECRET = 'unit-test-jwt-secret-10458-0123456789';

// 1 admin · 2 partner (unrelated) · 3 investor member · 4 owner · 5 co-founder · 6 advisor
// 7 co-founder on the free plan · 8 a member whose recorded role is owner · 9 another venture's founder
const USERS: Array<[number, string, number | null, string]> = [
  [1, 'admin', null, 'studio'], [2, 'partner', null, 'studio'], [3, 'investor', null, 'studio'], [4, 'founder', 40, 'studio'],
  [5, 'founder', 50, 'studio'], [6, 'advisor', null, 'studio'], [7, 'founder', 70, 'free'], [8, 'founder', 80, 'studio'], [9, 'founder', 90, 'studio'],
];
const ADMIN = 1, PARTNER = 2, INVESTOR = 3, OWNER = 4, COFOUNDER = 5, ADVISOR = 6, FREE = 7, MEMBER_OWNER = 8, OTHER = 9;

function built(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true });
  db.exec(readFileSync(resolve(ROOT, 'cloudflare-worker/sql/schema_baseline.sql'), 'utf8'));
  for (const f of readdirSync(MIGRATIONS).filter((x) => x.endsWith('.sql') && x !== RECORD).sort(compareMigrations)
    .filter((x) => migrationNumber(x) > BASELINE_CUTOFF)) {
    for (const stmt of splitStatements(readFileSync(resolve(MIGRATIONS, f), 'utf8'))) {
      try { db.exec(stmt); } catch { /* already present on the baseline */ }
    }
  }
  // Whole, as the deploy applies it: a failure here fails the file.
  db.exec(readFileSync(resolve(MIGRATIONS, RECORD), 'utf8'));
  return db;
}
const BUILT = built();

function fresh() {
  const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true });
  const objs = BUILT.prepare(`SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
                               ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END`).all() as any[];
  for (const o of objs) { try { db.exec(o.sql); } catch { /* views and triggers naming absent objects */ } }
  db.exec('PRAGMA foreign_keys = OFF');
  for (const [id, role, founder, tier] of USERS) {
    db.prepare('INSERT INTO users (id, uid, email, name, role, founder_id, is_active, subscription_tier) VALUES (?, ?, ?, ?, ?, ?, 1, ?)')
      .run(id, `u-${id}`, `person${id}@example.test`, `Person ${id}`, role, founder, tier);
  }
  db.exec(`INSERT INTO projects (id, uid, name, founder_id) VALUES (10, 'p-10', 'Synthetic Venture', 40), (20, 'p-20', 'Other Venture', 90);
    INSERT INTO project_members (project_id, user_id, role, status) VALUES
      (10, ${COFOUNDER}, 'cofounder', 'accepted'), (10, ${ADVISOR}, 'advisor', 'accepted'), (10, ${INVESTOR}, 'cofounder', 'accepted'),
      (10, ${FREE}, 'cofounder', 'accepted'), (10, ${MEMBER_OWNER}, 'owner', 'accepted');
    INSERT INTO cap_table_holders (id, user_id, project_id, name) VALUES (101, ${OWNER}, 10, 'Ada Founder'), (201, ${OTHER}, 20, 'Elsewhere');`);
  return { db, env: { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' } as any };
}

async function call(f: any, id: number, path: string, method = 'GET', body?: unknown) {
  const token = await new SignJWT({ user_id: id }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await captable.request(path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }, f.env);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, body: json, text };
}
const one = (f: any, sql: string, ...args: any[]) => f.db.prepare(sql).get(...args) as any;
const audits = (f: any, action: string, uid?: string) =>
  one(f, `SELECT COUNT(*) AS n FROM activity_logs WHERE action = ?${uid ? ' AND entity_id = ?' : ''}`, ...(uid ? [action, uid] : [action])).n;

async function classes(f: any) {
  const common = (await call(f, OWNER, '/record/10/classes', 'POST', { name: 'Common', kind: 'common' })).body.class;
  const prefA = (await call(f, OWNER, '/record/10/classes', 'POST', { name: 'Series A Preferred', kind: 'preferred', price_per_share_micros: 2_500_000 })).body.class;
  const pool = (await call(f, OWNER, '/record/10/classes', 'POST', { name: '2026 Plan', kind: 'option_pool', authorized_shares: 1000 })).body.class;
  return { common, prefA, pool };
}

async function record(f: any, body: Record<string, unknown>, who = OWNER) {
  const r = await call(f, who, '/record/10/issuances', 'POST', body);
  assert.equal(r.status, 201, r.text);
  return r.body.issuance;
}


/** Two holders on venture 10, two pools, and three recorded grants. */
async function world(f: any) {
  f.db.exec(`INSERT INTO cap_table_holders (id, user_id, project_id, name) VALUES (102, 5, 10, 'Bo Employee'), (103, 6, 10, 'Cy Advisor')`);
  const c = await classes(f);
  const pool2 = (await call(f, OWNER, '/record/10/classes', 'POST', { name: '2027 Plan', kind: 'option_pool', authorized_shares: 500 })).body.class;
  const g1 = await record(f, { kind: 'grant', holder_id: 102, class_uid: c.pool.uid, shares: 100, issued_on: '2026-02-01' });
  const g2 = await record(f, { kind: 'grant', holder_id: 102, class_uid: c.pool.uid, shares: 60, issued_on: '2026-05-01' });
  const gOther = await record(f, { kind: 'grant', holder_id: 103, class_uid: c.pool.uid, shares: 40, issued_on: '2026-02-01' });
  const gPool2 = await record(f, { kind: 'grant', holder_id: 102, class_uid: pool2.uid, shares: 30, issued_on: '2026-02-01' });
  return { c, pool2, g1, g2, gOther, gPool2 };
}
const exercise = (c: any, over: Record<string, unknown>) => ({ kind: 'exercise', holder_id: 102, class_uid: c.common.uid, from_class_uid: c.pool.uid, shares: 25, issued_on: '2026-08-01', ...over });
const poolRow = async (f: any, uid: string) => ((await call(f, OWNER, '/record/10')).body.by_class.rows as any[]).find((r) => r.uid === uid);

test('#10458 a linked exercise is recorded and the record returns its grant', async () => {
  const f = fresh();
  try {
    const w = await world(f);
    const ex = await record(f, exercise(w.c, { related_uid: w.g2.uid }));
    const row = ((await call(f, OWNER, '/record/10')).body.issuances.rows as any[]).find((r) => r.uid === ex.uid);
    assert.equal(row.related_uid, w.g2.uid);
  } finally { f.db.close(); }
});

test('#10458 refusals: another holder, another pool, not a grant, more than the grant has left', async () => {
  const f = fresh();
  try {
    const w = await world(f);
    const post = (over: Record<string, unknown>) => call(f, OWNER, '/record/10/issuances', 'POST', exercise(w.c, over));
    const other = await post({ related_uid: w.gOther.uid });
    assert.deepEqual([other.status, other.body.error], [400, 'grant_other_holder']);
    const pool = await post({ related_uid: w.gPool2.uid });
    assert.deepEqual([pool.status, pool.body.error], [400, 'grant_other_pool']);
    const founding = await record(f, { kind: 'founding', holder_id: 101, class_uid: w.c.common.uid, shares: 10, issued_on: '2026-01-01' });
    const notGrant = await post({ related_uid: founding.uid });
    assert.deepEqual([notGrant.status, notGrant.body.error], [400, 'bad_related_uid']);
    await record(f, exercise(w.c, { related_uid: w.g2.uid, shares: 50 }));
    const over = await post({ related_uid: w.g2.uid, shares: 11 });
    assert.deepEqual([over.status, over.body.error, over.body.held], [409, 'grant_exceeded', 10], 'grant of 60 less 50 already exercised');
    await record(f, exercise(w.c, { related_uid: w.g2.uid, shares: 10 }));
  } finally { f.db.close(); }
});

test('#10458 an exercise with no link is still recorded, and the pool totals do not depend on the link', async () => {
  const linked = fresh();
  const unlinked = fresh();
  try {
    const a = await world(linked);
    const b = await world(unlinked);
    await record(linked, exercise(a.c, { related_uid: a.g1.uid }));
    const ex = await record(unlinked, exercise(b.c, {}));
    assert.equal(ex.related_uid ?? null, null);
    const pa = await poolRow(linked, a.c.pool.uid);
    const pb = await poolRow(unlinked, b.c.pool.uid);
    const pick = (p: any) => [p.options_granted, p.options_exercised, p.unallocated];
    assert.deepEqual(pick(pa), [175, 25, 800]);
    assert.deepEqual(pick(pb), pick(pa));
  } finally { linked.db.close(); unlinked.db.close(); }
});
