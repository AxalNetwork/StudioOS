// D9459: an omitted fund name must use the existing canonical fund, never create another.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import { readFileSync } from 'node:fs';
import capital from '../src/routes/capital';
import { makeD1 } from './_d1_sqlite.mjs';

const SECRET = '9459-local-fixture-secret-not-production';
const CANONICAL_ID = 42;
const PUBLIC_NAME = 'Axal VC Spin-Out Fund I';
const MIGRATION = readFileSync(new URL('../sql/migrations/202611301643_9459_public_fund_name.sql', import.meta.url), 'utf8');
const RECOVERY = readFileSync(new URL('../sql/forward-fixes/202611301643_9459_public_fund_name.fix.sql', import.meta.url), 'utf8');
const SCHEMA = `
CREATE TABLE users (
  id INTEGER PRIMARY KEY, email TEXT, name TEXT, role TEXT,
  is_active INTEGER DEFAULT 1, email_verified INTEGER DEFAULT 1, last_active TEXT);
CREATE TABLE super_admins (user_id INTEGER PRIMARY KEY);
CREATE TABLE user_sessions (id INTEGER PRIMARY KEY, user_id INTEGER, jti TEXT, revoked_at TEXT);
CREATE TABLE vc_funds (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, slug TEXT UNIQUE, status TEXT DEFAULT 'active',
  total_commitment REAL DEFAULT 0, deployed_capital REAL DEFAULT 0, lp_count INTEGER DEFAULT 0,
  created_at TEXT, updated_at TEXT);
CREATE TABLE lp_investors (id INTEGER PRIMARY KEY, email TEXT, fund_name TEXT);
CREATE TABLE capital_calls (id INTEGER PRIMARY KEY, limited_partner_id INTEGER);
CREATE TABLE limited_partners (
  id INTEGER PRIMARY KEY, fund_id INTEGER REFERENCES vc_funds(id), user_id INTEGER,
  name TEXT, email TEXT, commitment_amount REAL DEFAULT 0, invested_amount REAL DEFAULT 0,
  returns REAL DEFAULT 0, status TEXT DEFAULT 'active', created_at TEXT, updated_at TEXT);
`;
const SEED = `
INSERT INTO users (id, email, name, role) VALUES (1, 'admin@example.test', 'Admin fixture', 'admin'),
  (2, 'existing@example.test', 'Investor fixture', 'investor');
INSERT INTO vc_funds (id, name, slug, lp_count)
  VALUES (${CANONICAL_ID}, 'Spin-Out Fund I', 'spinout-fund-i', 1);
INSERT INTO limited_partners (id, fund_id, user_id, name, email)
  VALUES (500, ${CANONICAL_ID}, 2, 'Existing fixture', 'existing@example.test');
`;

async function token(userId = 1, role = 'admin') {
  return new SignJWT({ user_id: userId, role })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(SECRET));
}
function fixture(t: any, seed = SEED) {
  const { DB, db } = makeD1(SCHEMA, seed);
  t.after(() => db.close());
  return { db, env: { DB, JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any };
}
async function post(env: any, extra: Record<string, unknown> = {}, userId = 1, role = 'admin') {
  return capital.request('/investors', {
    method: 'POST', headers: { Authorization: `Bearer ${await token(userId, role)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'New fixture', email: 'new@example.test', committed_capital: 100, ...extra }),
  }, env);
}
const funds = (db: any) => db.prepare('SELECT id, name, slug FROM vc_funds ORDER BY id').all()
  .map((row: any) => [row.id, row.name, row.slug]);

for (const migrated of [false, true]) for (const missing of ['omitted', 'null', 'empty', 'whitespace']) {
  test(`D9459: ${missing} fund_name preserves the canonical fund ${migrated ? 'after' : 'before'} migration`, async t => {
    const { db, env } = fixture(t);
    if (migrated) db.exec(MIGRATION);
    const expectedName = migrated ? PUBLIC_NAME : 'Spin-Out Fund I';
    const extra = missing === 'omitted' ? {} : { fund_name: missing === 'null' ? null : missing === 'empty' ? '' : '   ' };
    const response = await post(env, extra);
    assert.equal(response.status, 201, await response.clone().text());
    const created = await response.json() as { id: number; fund_id: number; fund_name: string };
    assert.deepEqual(funds(db), [[CANONICAL_ID, expectedName, 'spinout-fund-i']], 'no substitute fund was created');
    assert.equal(created.fund_id, CANONICAL_ID);
    assert.equal(created.fund_name, expectedName);
    assert.equal((db.prepare('SELECT fund_id FROM limited_partners WHERE id = 500').get() as any).fund_id,
      CANONICAL_ID, 'existing LP link is unchanged');
    assert.equal((db.prepare('SELECT lp_count FROM vc_funds WHERE id = ?').get(CANONICAL_ID) as any).lp_count, 2);
  });
}

test('D9459: a missing default refuses instead of creating or guessing by a matching name', async t => {
  const { db, env } = fixture(t, "INSERT INTO users (id, role) VALUES (1, 'admin');");
  const first = await post(env);
  assert.equal(first.status, 409);
  assert.equal((await first.json() as any).code, 'default_fund_unavailable');
  db.exec("INSERT INTO vc_funds (id, name) VALUES (7, 'Axal VC Spin-Out Fund I')");
  const second = await post(env);
  assert.equal(second.status, 409);
  assert.equal((await second.json() as any).code, 'default_fund_unavailable');
  assert.deepEqual(funds(db), [[7, PUBLIC_NAME, null]], 'a same-name row is not canonical identity');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM limited_partners').get() as any).n, 0);
});

test('D9459: ambiguous canonical identity refuses before any write', async t => {
  const { DB, db } = makeD1(SCHEMA.replace('slug TEXT UNIQUE', 'slug TEXT'), SEED);
  t.after(() => db.close());
  db.exec("INSERT INTO vc_funds (id, name, slug) VALUES (43, 'Other', 'spinout-fund-i')");
  const before = funds(db);
  const response = await post({ DB, JWT_SECRET: SECRET, ENVIRONMENT: 'development' });
  assert.equal(response.status, 409);
  assert.equal((await response.json() as any).code, 'fund_ambiguous');
  assert.deepEqual(funds(db), before);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM limited_partners').get() as any).n, 1);
});

for (const value of [false, 0, [], {}]) test(`D9459: invalid fund_name type ${JSON.stringify(value)} refuses`, async t => {
  const { db, env } = fixture(t);
  const response = await post(env, { fund_name: value });
  assert.equal(response.status, 422);
  assert.equal((await response.json() as any).code, 'invalid_fund_name');
  assert.deepEqual(funds(db), [[CANONICAL_ID, 'Spin-Out Fund I', 'spinout-fund-i']]);
});

test('D9459: an explicitly named separate fund preserves admin get-or-create behavior', async t => {
  const { db, env } = fixture(t);
  const response = await post(env, { fund_name: 'Other Fund' });
  assert.equal(response.status, 201);
  const added = await response.json() as any;
  assert.notEqual(added.fund_id, CANONICAL_ID);
  assert.equal(added.fund_name, 'Other Fund');
  assert.equal(funds(db).length, 2);
});

test('D9459: a duplicate explicit name refuses rather than choosing an arbitrary fund', async t => {
  const { db, env } = fixture(t);
  db.exec("INSERT INTO vc_funds (id, name) VALUES (43, 'Other Fund'), (44, 'Other Fund')");
  const before = funds(db);
  const response = await post(env, { fund_name: 'Other Fund' });
  assert.equal(response.status, 409);
  assert.equal((await response.json() as any).code, 'fund_ambiguous');
  assert.deepEqual(funds(db), before);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM limited_partners').get() as any).n, 1);
});

test('D9459: a non-admin still cannot add an investor', async t => {
  const { db, env } = fixture(t);
  const response = await post(env, {}, 2, 'investor');
  assert.equal(response.status, 403);
  assert.equal(funds(db).length, 1);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM limited_partners').get() as any).n, 1);
});

test('D9459: migration renames only the canonical fund, preserves links, and replays without changes', t => {
  const { db } = fixture(t);
  db.exec("INSERT INTO vc_funds (id, name, slug) VALUES (43, 'Spin-Out Fund I', 'unrelated')");
  db.exec(MIGRATION);
  assert.deepEqual(funds(db), [[42, PUBLIC_NAME, 'spinout-fund-i'], [43, 'Spin-Out Fund I', 'unrelated']]);
  assert.equal((db.prepare('SELECT fund_id FROM limited_partners WHERE id = 500').get() as any).fund_id, CANONICAL_ID);
  db.exec("UPDATE vc_funds SET updated_at = 'already-public-marker' WHERE id = 42");
  const before = db.prepare('SELECT * FROM vc_funds ORDER BY id').all();
  db.exec(MIGRATION);
  assert.deepEqual(db.prepare('SELECT * FROM vc_funds ORDER BY id').all(), before);
});

test('D9459: migration leaves an empty fresh database empty', t => {
  const { db } = fixture(t, '');
  db.exec(MIGRATION);
  assert.deepEqual(funds(db), []);
});

test('D9459: migration accepts the canonical row under the old fallback name', t => {
  const { db } = fixture(t);
  db.exec("UPDATE vc_funds SET name = 'Axal Fund I' WHERE id = 42");
  db.exec(MIGRATION);
  assert.deepEqual(funds(db), [[CANONICAL_ID, PUBLIC_NAME, 'spinout-fund-i']]);
});

for (const scenario of ['changed-name', 'name-conflict', 'legacy-reference', 'duplicate-slug']) {
  test(`D9459: migration refuses ${scenario} without changing the canonical row`, t => {
    const { db } = makeD1(SCHEMA.replace('slug TEXT UNIQUE', 'slug TEXT'), SEED);
    t.after(() => db.close());
    if (scenario === 'changed-name') db.exec("UPDATE vc_funds SET name = 'Unexpected operator name' WHERE id = 42");
    if (scenario === 'name-conflict') db.exec("INSERT INTO vc_funds (id, name) VALUES (43, 'Axal VC Spin-Out Fund I')");
    if (scenario === 'legacy-reference') db.exec("INSERT INTO lp_investors (id, email, fund_name) VALUES (1, 'fixture@example.test', 'Spin-Out Fund I')");
    if (scenario === 'duplicate-slug') db.exec("INSERT INTO vc_funds (id, name, slug) VALUES (43, 'Axal Fund I', 'spinout-fund-i')");
    const before = funds(db);
    assert.throws(() => db.exec(MIGRATION), /NOT NULL constraint failed: vc_funds.name/);
    assert.deepEqual(funds(db), before);
  });
}

for (const legacyName of [null, 'Axal Fund I', 'Axal VC Spin-Out Fund I']) {
  test(`D9459: migration refuses a legacy alias ${JSON.stringify(legacyName)}`, t => {
    const { db } = fixture(t);
    db.prepare('INSERT INTO lp_investors (id, email, fund_name) VALUES (?, ?, ?)')
      .run(1, 'fixture@example.test', legacyName);
    const before = funds(db);
    assert.throws(() => db.exec(MIGRATION), /NOT NULL constraint failed: vc_funds.name/);
    assert.deepEqual(funds(db), before);
  });
}

test('D9459: member Capital reads show the public name after migration without changing ownership', async t => {
  const { db, env } = fixture(t);
  db.exec(MIGRATION);
  const headers = { Authorization: `Bearer ${await token(2, 'investor')}` };
  const list = await capital.request('/investors', { headers }, env);
  assert.equal(list.status, 200);
  const rows = await list.json() as any[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].fund_name, PUBLIC_NAME);
  assert.equal(rows[0].fund_id, CANONICAL_ID);
  const detail = await capital.request('/investors/500', { headers }, env);
  assert.equal(detail.status, 200);
  assert.equal((await detail.json() as any).fund_name, PUBLIC_NAME);
});

test('D9459: recovery makes the legacy default lookup find the same fund, retaining LP links and replay state', async t => {
  const { db, env } = fixture(t);
  db.exec("INSERT INTO vc_funds (id, name, slug) VALUES (43, 'Other Fund', 'other')");
  db.exec(MIGRATION);
  db.exec(RECOVERY);
  // This is the old writer's exact lookup, not a new alias fund.
  assert.deepEqual(db.prepare('SELECT id FROM vc_funds WHERE name = ?').all('Axal Fund I')
    .map((row: any) => row.id), [CANONICAL_ID]);
  assert.deepEqual(funds(db), [[CANONICAL_ID, 'Axal Fund I', 'spinout-fund-i'], [43, 'Other Fund', 'other']]);
  assert.equal((db.prepare('SELECT fund_id FROM limited_partners WHERE id = 500').get() as any).fund_id, CANONICAL_ID);
  db.exec("UPDATE vc_funds SET updated_at = 'recovery-marker' WHERE id = 42");
  const before = db.prepare('SELECT * FROM vc_funds ORDER BY id').all();
  db.exec(RECOVERY);
  assert.deepEqual(db.prepare('SELECT * FROM vc_funds ORDER BY id').all(), before);
  // The new identity-based writer remains safe on a recovered database too.
  const response = await post(env);
  assert.equal(response.status, 201);
  assert.equal((await response.json() as any).fund_id, CANONICAL_ID);
  assert.equal(funds(db).length, 2);
});

test('D9459: recovery leaves an empty database empty', t => {
  const { db } = fixture(t, '');
  db.exec(RECOVERY);
  assert.deepEqual(funds(db), []);
});

for (const scenario of ['changed-name', 'name-conflict', 'legacy-reference', 'duplicate-slug']) {
  test(`D9459: recovery refuses ${scenario} without moving data`, t => {
    const { db } = makeD1(SCHEMA.replace('slug TEXT UNIQUE', 'slug TEXT'), SEED);
    t.after(() => db.close());
    db.exec(MIGRATION);
    if (scenario === 'changed-name') db.exec("UPDATE vc_funds SET name = 'Unexpected operator name' WHERE id = 42");
    if (scenario === 'name-conflict') db.exec("INSERT INTO vc_funds (id, name) VALUES (43, 'Axal Fund I')");
    if (scenario === 'legacy-reference') db.exec("INSERT INTO lp_investors (id, email, fund_name) VALUES (1, 'fixture@example.test', NULL)");
    if (scenario === 'duplicate-slug') db.exec("INSERT INTO vc_funds (id, name, slug) VALUES (43, 'Axal Fund I', 'spinout-fund-i')");
    const before = funds(db);
    assert.throws(() => db.exec(RECOVERY), /NOT NULL constraint failed: vc_funds.name/);
    assert.deepEqual(funds(db), before);
  });
}
