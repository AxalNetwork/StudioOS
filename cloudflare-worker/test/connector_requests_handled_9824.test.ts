/**
 * D9824 (#9824): HQ's Requested tools read and the handled state, on the full migrated schema.
 *
 * `GET /api/connectors/requests` keeps its ids, order (newest first, then id), 50-a-page offset paging and Super
 * Admin gate, and adds the requester's and company's names (null when missing or blank, never the id), an
 * authoritative total and a count per tool across every page. `POST /api/connectors/requests/:id/handled` changes
 * an open request once and writes one audit row; a retry, a lost response or a race changes nothing more, and a
 * refused caller changes nothing at all. Every person, company and tool here is invented.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import integrations from '../src/routes/integrations.ts';
import { isUnauthenticated, unauthenticatedBody } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';

const MIGRATION = '202612051257_9824_connector_requests_handled.sql';
const migrationSql = readFileSync(new URL(`../sql/migrations/${MIGRATION}`, import.meta.url), 'utf8');
const JWT_SECRET = ['synthetic', '9824', 'local', 'test', 'signing', 'seed', 'not', 'a', 'credential'].join('-');
const ADMIN = 900; // the Super Admin
const OTHER_ADMIN = 901; // a Super Admin too, for the race
const MEMBER = 902; // signed in, not a Super Admin
const PLATFORM_ADMIN = 903; // an admin who is not a Super Admin

const app = new Hono<any>();
app.route('/api/connectors', integrations);
// As index.ts's onError: no session answers the one shared 401 body.
app.onError((e: any, c) => (isUnauthenticated(e) ? c.json(unauthenticatedBody(), 401) : c.json({ error: e.message }, 500)));

async function token(userId: number) {
  return new SignJWT({ user_id: userId, role: userId === MEMBER ? 'founder' : 'admin' })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
}

/**
 * The migrated schema, with invented members and requests. `requests` lists [tool, user_id, company_id] oldest
 * first; each is created a minute after the one before, so newest-first is the reverse of this list.
 */
function fixture(requests: Array<[string, number, number]>) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const user = db.prepare('INSERT INTO users (id, email, name, role, is_active) VALUES (?, ?, ?, ?, 1)');
  user.run(ADMIN, 'hq-admin@example.invalid', 'Ada Fixture', 'admin');
  user.run(OTHER_ADMIN, 'hq-other@example.invalid', 'Bo Fixture', 'admin');
  user.run(MEMBER, 'member@example.invalid', 'Cy Fixture', 'founder');
  user.run(PLATFORM_ADMIN, 'platform@example.invalid', 'Di Fixture', 'admin');
  user.run(910, 'requester-a@example.invalid', 'Requester Able', 'founder');
  user.run(911, 'requester-b@example.invalid', '   ', 'founder'); // a blank name
  // 912 has no users row at all (a deleted account): its name is missing too.
  db.prepare('INSERT INTO super_admins (user_id) VALUES (?), (?)').run(ADMIN, OTHER_ADMIN);
  const company = db.prepare("INSERT INTO company_profiles (id, uid, company_name) VALUES (?, 'co-' || ?, ?)");
  company.run(70, 70, '[Sample Orchard Co]');
  company.run(71, 71, '');
  const add = db.prepare("INSERT INTO connector_requests (user_id, company_id, tool, intended_use, created_at) VALUES (?, ?, ?, ?, datetime('2026-11-01 09:00:00', ?))");
  requests.forEach(([tool, userId, companyId], i) => add.run(userId, companyId, tool, `[use ${i + 1}]`, `+${i} minutes`));
  const env = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' } as any;
  const call = async (method: string, path: string, userId = ADMIN) => {
    const res = await app.request(path, { method, headers: { Authorization: `Bearer ${await token(userId)}` } }, env);
    return { status: res.status, body: await res.json() as any };
  };
  const audits = () => db.prepare("SELECT user_id, action, details FROM activity_logs WHERE action = 'connector_request_handled' ORDER BY id").all()
    .map((r: any) => ({ ...r, details: JSON.parse(r.details) }));
  const row = (id: number) => ({ ...db.prepare('SELECT handled_at, handled_by FROM connector_requests WHERE id = ?').get(id) as any });
  return { db, env, call, audits, row };
}

/**
 * 112 requests: three pages (50, 50, 12). Tool names repeat, one only in case (`[sample crm]`, counted apart: the
 * screen folds spellings, the Worker does not), and every fourth requester has a blank or no name.
 */
function manyRequests(): Array<[string, number, number]> {
  const tools = ['[Sample CRM]', '[Sample CRM]', '[Sample Ledger]', '[sample crm]', '[Sample CRM]', '[Sample Pager]', '[Sample Ledger]'];
  return Array.from({ length: 112 }, (_, i) => [tools[i % tools.length], [910, 910, 911, 912][i % 4], i % 5 === 0 ? 71 : i % 7 === 0 ? 4242 : 70]);
}

test('#9824 the migration adds two nullable columns, and every row already stored reads as open', () => {
  const below = Number(MIGRATION.slice(0, 12));
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db, { below });
  const before = db.prepare('PRAGMA table_info(connector_requests)').all().map((c: any) => c.name);
  assert.ok(!before.includes('handled_at') && !before.includes('handled_by'), 'the schema below this migration has no handled state');
  db.prepare("INSERT INTO users (id, email, name, role) VALUES (910, 'old@example.invalid', 'Old', 'founder')").run();
  db.prepare("INSERT INTO company_profiles (id, uid, company_name) VALUES (70, 'co-70', '[Old Co]')").run();
  db.prepare("INSERT INTO connector_requests (user_id, company_id, tool, intended_use) VALUES (910, 70, '[Old Tool]', '[old use]'), (910, 70, '[Old Tool 2]', '[old use]')").run();
  db.exec(migrationSql);
  const cols = Object.fromEntries(db.prepare('PRAGMA table_info(connector_requests)').all().map((c: any) => [c.name, { type: c.type, notnull: c.notnull, dflt: c.dflt_value }]));
  assert.deepEqual(cols.handled_at, { type: 'TEXT', notnull: 0, dflt: null });
  assert.deepEqual(cols.handled_by, { type: 'INTEGER', notnull: 0, dflt: null });
  const fk = db.prepare('PRAGMA foreign_key_list(connector_requests)').all().find((f: any) => f.from === 'handled_by') as any;
  assert.deepEqual({ table: fk?.table, to: fk?.to }, { table: 'users', to: 'id' });
  assert.deepEqual(db.prepare('SELECT tool, handled_at, handled_by FROM connector_requests ORDER BY id').all().map((r: any) => ({ ...r })), [
    { tool: '[Old Tool]', handled_at: null, handled_by: null }, { tool: '[Old Tool 2]', handled_at: null, handled_by: null },
  ], 'existing rows are open after the migration');
  db.close();
  // The full build (baseline plus every migration) carries the same columns.
  const full = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(full);
  const names = full.prepare('PRAGMA table_info(connector_requests)').all().map((c: any) => c.name);
  assert.ok(names.includes('handled_at') && names.includes('handled_by'));
  full.close();
});

test('#9824 three pages keep ids, order and paging, with names, an authoritative total and counts per tool across every page', async () => {
  const requests = manyRequests();
  const f = fixture(requests);
  try {
    const before = await f.call('GET', '/api/connectors/requests?page=1');
    const pages = [before];
    for (const n of [2, 3, 4]) pages.push(await f.call('GET', `/api/connectors/requests?page=${n}`));
    assert.deepEqual(pages.map((p) => p.status), [200, 200, 200, 200]);
    assert.deepEqual(pages.map((p) => [p.body.page, p.body.page_size, p.body.items.length]), [[1, 50, 50], [2, 50, 50], [3, 50, 12], [4, 50, 0]]);
    const items = pages.flatMap((p) => p.body.items);
    // Ids and order: newest first, every request once, across the pages.
    const expectedIds = (f.db.prepare('SELECT id FROM connector_requests ORDER BY created_at DESC, id DESC').all() as any[]).map((r) => r.id);
    assert.deepEqual(items.map((i: any) => i.id), expectedIds);
    assert.equal(new Set(items.map((i: any) => i.id)).size, 112);
    // The fields #9890 reads are unchanged; the new ones are added beside them.
    assert.deepEqual(Object.keys(items[0]), ['id', 'user_id', 'company_id', 'tool', 'use', 'created_at', 'user_name', 'company_name', 'handled_at', 'handled_by']);
    // Names: joined when recorded; a blank, missing or unknown name is null, never the id.
    const byId = new Map(items.map((i: any) => [i.id, i]));
    for (const [id, [tool, userId, companyId]] of requests.entries()) {
      const item: any = byId.get(id + 1);
      assert.deepEqual([item.tool, item.user_id, item.company_id], [tool, userId, companyId]);
      assert.equal(item.user_name, userId === 910 ? 'Requester Able' : null, `request ${id + 1}'s requester name`);
      assert.equal(item.company_name, companyId === 70 ? '[Sample Orchard Co]' : null, `request ${id + 1}'s company name`);
      assert.deepEqual([item.handled_at, item.handled_by], [null, null]);
    }
    assert.ok(items.some((i: any) => i.company_id === 4242 && i.company_name === null), 'a company with no row is null');
    // Total and counts: the same on every page, and they add up to every row, not the page.
    for (const p of pages) {
      assert.equal(p.body.total, 112, `page ${p.body.page}'s total`);
      assert.deepEqual(p.body.tool_counts, [
        { tool: '[Sample CRM]', count: 48 }, { tool: '[Sample Ledger]', count: 32 }, { tool: '[Sample Pager]', count: 16 }, { tool: '[sample crm]', count: 16 },
      ], `page ${p.body.page}'s counts per tool`);
    }
    assert.equal(pages[0].body.tool_counts.reduce((n: number, t: any) => n + t.count, 0), 112);
    const counted = new Map<string, number>();
    for (const i of items) counted.set(i.tool, (counted.get(i.tool) ?? 0) + 1);
    for (const t of pages[0].body.tool_counts) assert.equal(counted.get(t.tool), t.count, `${t.tool} matches the rows`);
  } finally { f.db.close(); }
});

test('#9824 names, totals and counts are for a Super Admin only: anyone else gets the same 403 and no data', async () => {
  const f = fixture(manyRequests());
  try {
    for (const userId of [MEMBER, PLATFORM_ADMIN]) {
      const read = await f.call('GET', '/api/connectors/requests', userId);
      assert.deepEqual(read, { status: 403, body: { error: 'forbidden' } }, `user ${userId} reads nothing`);
    }
    const res = await app.request('/api/connectors/requests', {}, f.env);
    assert.equal(res.status, 401, 'signed out');
    assert.doesNotMatch(await res.text(), /Requester Able|Sample Orchard|total/);
  } finally { f.db.close(); }
});

test('#9824 marking handled: one state change and one audit row, through retries, a lost response and a race', async () => {
  const f = fixture([['[Sample CRM]', 910, 70], ['[Sample Ledger]', 911, 71], ['[Sample Pager]', 912, 70]]);
  try {
    const first = await f.call('POST', '/api/connectors/requests/2/handled');
    assert.equal(first.status, 200);
    assert.equal(first.body.changed, true);
    assert.equal(first.body.handled_by, ADMIN);
    assert.match(first.body.handled_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
    const stored = f.row(2);
    assert.deepEqual(stored, { handled_at: first.body.handled_at, handled_by: ADMIN });
    // A lost response: the client never saw `first` and sends it again, twice.
    const retries = [await f.call('POST', '/api/connectors/requests/2/handled'), await f.call('POST', '/api/connectors/requests/2/handled')];
    for (const r of retries) assert.deepEqual(r, { status: 200, body: { ok: true, id: 2, handled_at: stored.handled_at, handled_by: ADMIN, changed: false } });
    // Another Super Admin, at the same moment: the first one stays.
    assert.equal((await f.call('POST', '/api/connectors/requests/2/handled', OTHER_ADMIN)).body.changed, false);
    assert.deepEqual(f.row(2), stored, 'the state changed once');
    assert.deepEqual(f.audits(), [{ user_id: ADMIN, action: 'connector_request_handled', details: { request_id: 2, requester_id: 911, company_id: 71 } }],
      'one audit row, naming the request, not its text');
    // A race between two Super Admins on an open request: exactly one wins.
    const race = await Promise.all([f.call('POST', '/api/connectors/requests/3/handled'), f.call('POST', '/api/connectors/requests/3/handled', OTHER_ADMIN)]);
    assert.deepEqual(race.map((r) => r.body.changed).sort(), [false, true]);
    assert.equal(f.audits().filter((a: any) => a.details.request_id === 3).length, 1);
    const winner = race.find((r) => r.body.changed)!.body.handled_by;
    assert.deepEqual(race.map((r) => r.body.handled_by), [winner, winner], 'both answers name the one who changed it');
    // The read shows it; request 1 is untouched.
    const read = await f.call('GET', '/api/connectors/requests');
    assert.deepEqual(read.body.items.map((i: any) => [i.id, i.handled_by]), [[3, winner], [2, ADMIN], [1, null]]);
    assert.deepEqual(f.row(1), { handled_at: null, handled_by: null });
  } finally { f.db.close(); }
});

test('#9824 a refused or invalid mark changes nothing and writes no audit row', async () => {
  const f = fixture([['[Sample CRM]', 910, 70]]);
  try {
    for (const userId of [MEMBER, PLATFORM_ADMIN]) {
      const denied = await f.call('POST', '/api/connectors/requests/1/handled', userId);
      assert.equal(denied.status, 403);
      assert.equal(denied.body.error, 'forbidden');
      assert.equal(typeof denied.body.message, 'string');
    }
    const signedOut = await app.request('/api/connectors/requests/1/handled', { method: 'POST' }, f.env);
    assert.equal(signedOut.status, 401);
    for (const bad of ['0', '-1', 'abc', '1.5', '99999999999999999']) {
      const r = await f.call('POST', `/api/connectors/requests/${bad}/handled`);
      assert.deepEqual([r.status, r.body.error], [400, 'invalid_request'], bad);
    }
    const missing = await f.call('POST', '/api/connectors/requests/404/handled');
    assert.deepEqual([missing.status, missing.body.error], [404, 'request_not_found']);
    assert.deepEqual(f.row(1), { handled_at: null, handled_by: null }, 'state unchanged');
    assert.deepEqual(f.audits(), [], 'no audit row');
    // The denied caller did not block the Super Admin after them.
    assert.equal((await f.call('POST', '/api/connectors/requests/1/handled')).body.changed, true);
    assert.equal(f.audits().length, 1);
  } finally { f.db.close(); }
});
