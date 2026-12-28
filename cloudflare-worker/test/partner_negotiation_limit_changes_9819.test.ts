// D9819 (#9819): a negotiation lane limit records who last set or cleared it, and when, in the same batch as the
// limit, and `GET /negotiations` returns both beside `wip_limits`. Invented firms and people; `.invalid` addresses.
import assert from 'node:assert/strict';
import test from 'node:test';
import { SignJWT } from 'jose';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';
import partnerPipeline from '../src/routes/partner_pipeline.ts';

const secret = 'unit-test-jwt-secret-0123456789-abcdef';
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const LANES = ['scoping', 'terms', 'legal', 'ready_to_sign'];
const none = Object.fromEntries(LANES.map(l => [l, null]));

test.after(() => removeMigratedDatabases());

function setup() {
  const db = migratedDatabase();
  db.exec(`
    INSERT INTO partners (id, name, email) VALUES
      (1, '[Sample Agency A]', 'agency-a@example.invalid'), (2, '[Sample Agency B]', 'agency-b@example.invalid');
    INSERT INTO users (id, name, email, role, partner_id) VALUES
      (80, '[Editor One]', 'editor-one@example.invalid', 'partner', 1),
      (83, '[Editor Two]', 'editor-two@example.invalid', 'partner', 1),
      (81, '[Other Firm Editor]', 'other-editor@example.invalid', 'partner', 2),
      (82, '[Sample Founder]', 'founder@example.invalid', 'founder', 1);
    INSERT INTO founders (id, name, email) VALUES (5, '[Sample Founder]', 'founder@example.invalid');
    INSERT INTO founder_needs (id, uid, project_id, founder_id, category, title, description)
      VALUES (1, 'need-9819-1', 9, 5, 'engineering', '[Sample need]', '[Sample description]');
    INSERT INTO quotes (id, uid, need_id, partner_id, price, deliverables)
      VALUES (1, 'quote-9819-1', 1, 1, 100, '[Sample quote]');
  `);
  const env = { JWT_SECRET: secret, ENVIRONMENT: 'development', DB: d1Over(db) };
  async function request(user: number, method = 'GET', path = '/negotiations', body?: unknown) {
    const role = user === 82 ? 'founder' : 'partner';
    const token = await new SignJWT({ user_id: user, role })
      .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
      .sign(new TextEncoder().encode(secret));
    const response = await partnerPipeline.request(path, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, env as never);
    return { status: response.status, body: await response.json() as any };
  }
  const changeRows = () => db.prepare('SELECT partner_id, stage, set_by_user_id, set_at FROM partner_negotiation_wip_limit_changes ORDER BY partner_id, stage').all() as any[];
  return { db, env, request, changeRows };
}

const put = (stage: string) => `/negotiations/wip-limits/${stage}`;

test('a set records the editor and the time; a second editor replaces both; a clear keeps who cleared it', async t => {
  // The route stamps set_at from the Date clock, to the second; the test moves that clock instead of sleeping.
  const T0 = Date.UTC(2026, 11, 6, 12, 0, 0);
  t.mock.timers.enable({ apis: ['Date'], now: T0 });
  const { request, changeRows } = setup();
  assert.deepEqual((await request(80)).body.wip_limit_changes, none, 'nothing recorded before any write');

  const first = await request(80, 'PUT', put('terms'), { limit: 3 });
  assert.equal(first.status, 200);
  assert.equal(first.body.limit, 3);
  assert.equal(first.body.set_by_name, '[Editor One]');
  assert.match(first.body.set_at, ISO);
  let read = (await request(80)).body;
  assert.equal(read.wip_limits.terms, 3);
  assert.deepEqual(read.wip_limit_changes.terms, { set_by_name: '[Editor One]', set_at: first.body.set_at });
  assert.equal(read.wip_limit_changes.scoping, null, 'an untouched lane stays unrecorded');

  t.mock.timers.setTime(T0 + 2_000);
  const second = await request(83, 'PUT', put('terms'), { limit: 4 });
  assert.equal(second.status, 200);
  assert.ok(second.body.set_at > first.body.set_at, 'the second write carries its own, later time');
  read = (await request(80)).body;
  assert.equal(read.wip_limits.terms, 4);
  assert.deepEqual(read.wip_limit_changes.terms, { set_by_name: '[Editor Two]', set_at: second.body.set_at });
  assert.deepEqual((await request(83)).body.wip_limit_changes, read.wip_limit_changes, 'both editors read the same record');

  const cleared = await request(80, 'PUT', put('terms'), { limit: null });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.limit, null);
  read = (await request(83)).body;
  assert.equal(read.wip_limits.terms, null, 'the clear removed the limit');
  assert.deepEqual(read.wip_limit_changes.terms, { set_by_name: '[Editor One]', set_at: cleared.body.set_at });
  assert.equal(changeRows().length, 1, 'one row per firm and lane, replaced in place');
});

test('a legacy limit reads with unknown attribution until someone changes it', async () => {
  const { db, request } = setup();
  db.exec("INSERT INTO partner_negotiation_wip_limits (partner_id, stage, wip_limit) VALUES (1, 'legal', 6)");
  let read = (await request(80)).body;
  assert.equal(read.wip_limits.legal, 6);
  assert.equal(read.wip_limit_changes.legal, null, 'no invented editor for a limit set before #9819');
  await request(83, 'PUT', put('legal'), { limit: 6 });
  read = (await request(80)).body;
  assert.equal(read.wip_limits.legal, 6);
  assert.equal(read.wip_limit_changes.legal.set_by_name, '[Editor Two]');
});

test('an erased editor leaves the time and no name', async () => {
  const { db, request } = setup();
  const set = await request(83, 'PUT', put('scoping'), { limit: 2 });
  db.exec('DELETE FROM users WHERE id = 83');
  assert.deepEqual((await request(80)).body.wip_limit_changes.scoping, { set_by_name: null, set_at: set.body.set_at });
});

test('a refused write records nothing and leaves the earlier limit and attribution', async () => {
  const { db, request, changeRows } = setup();
  const kept = await request(80, 'PUT', put('scoping'), { limit: 5 });
  const before = changeRows();
  assert.equal((await request(82, 'PUT', put('scoping'), { limit: 1 })).status, 403, 'a founder is not a partner');
  assert.equal((await request(83, 'PUT', put('closed'), { limit: 1 })).status, 400, 'closed has no limit');
  for (const invalid of [{}, { limit: '1' }, { limit: -1 }, { limit: 1.5 }, { limit: 2 ** 53 }, null]) {
    assert.equal((await request(83, 'PUT', put('scoping'), invalid)).status, 400);
  }
  assert.deepEqual(changeRows(), before);
  const read = (await request(80)).body;
  assert.equal(read.wip_limits.scoping, 5);
  assert.deepEqual(read.wip_limit_changes.scoping, { set_by_name: '[Editor One]', set_at: kept.body.set_at });

  // Together or not at all: when the attribution cannot be written, the limit is not changed either.
  db.exec(`CREATE TRIGGER refuse_change BEFORE UPDATE ON partner_negotiation_wip_limit_changes
           BEGIN SELECT RAISE(ABORT, 'fixture refuses'); END`);
  for (const limit of [9, null]) {
    const failed = await request(83, 'PUT', put('scoping'), { limit });
    assert.ok(failed.status >= 400, `a failed batch is refused, got ${failed.status}`);
  }
  db.exec('DROP TRIGGER refuse_change');
  const after = (await request(80)).body;
  assert.equal(after.wip_limits.scoping, 5, 'neither the set nor the clear landed without its attribution');
  assert.deepEqual(after.wip_limit_changes.scoping, read.wip_limit_changes.scoping);
});

test('two firms never see each other\'s limits or editors', async () => {
  const { request } = setup();
  const mine = await request(80, 'PUT', put('terms'), { limit: 2 });
  const theirs = await request(81, 'PUT', put('terms'), { limit: 7 });
  await request(81, 'PUT', put('legal'), { limit: 1 });
  const a = (await request(80)).body;
  const b = (await request(81)).body;
  assert.deepEqual(a.wip_limits, { ...none, terms: 2 });
  assert.deepEqual(a.wip_limit_changes, { ...none, terms: { set_by_name: '[Editor One]', set_at: mine.body.set_at } });
  assert.deepEqual(b.wip_limits, { ...none, terms: 7, legal: 1 });
  assert.equal(b.wip_limit_changes.terms.set_by_name, '[Other Firm Editor]');
  assert.equal(b.wip_limit_changes.terms.set_at, theirs.body.set_at);
  assert.equal(b.wip_limit_changes.legal.set_by_name, '[Other Firm Editor]');
  assert.ok(!JSON.stringify(a).includes('[Other Firm Editor]'), 'firm A never reads firm B\'s editor');
  assert.ok(!JSON.stringify(b).includes('[Editor One]'), 'firm B never reads firm A\'s editor');
});

test('moves never consult a limit, and a move leaves the limit\'s attribution alone', async () => {
  const { request } = setup();
  const set = await request(80, 'PUT', put('scoping'), { limit: 0 });
  const moved = await request(83, 'PUT', '/negotiations/1', { stage: 'scoping' });
  assert.equal(moved.status, 200, 'a move into a full lane succeeds');
  let read = (await request(80)).body;
  assert.equal(read.items[0].negotiation.stage, 'scoping');
  assert.equal(read.wip_limits.scoping, 0);
  assert.deepEqual(read.wip_limit_changes.scoping, { set_by_name: '[Editor One]', set_at: set.body.set_at });

  await request(83, 'PUT', put('terms'), { limit: 1 });
  assert.equal((await request(80, 'PUT', '/negotiations/1', { stage: 'terms' })).status, 200, 'and into a lane at its limit');
  read = (await request(80)).body;
  assert.equal(read.items[0].negotiation.stage, 'terms');
  assert.equal(read.wip_limit_changes.terms.set_by_name, '[Editor Two]', 'the move by Editor One did not take the attribution');
});

test('#9817: the receipt names the editor of this save when a colleague saves the same lane straight after', async () => {
  const { db, env, request } = setup();
  await request(83, 'PUT', put('legal'), { limit: 1 });
  const batch = env.DB.batch.bind(env.DB);
  env.DB.batch = (async (statements: any) => {
    const result = await batch(statements);
    db.exec("UPDATE partner_negotiation_wip_limit_changes SET set_by_user_id = 83, set_at = '2030-01-01T00:00:00Z'");
    return result;
  }) as any;
  for (const limit of [3, null]) {
    const saved = await request(80, 'PUT', put('terms'), { limit });
    assert.deepEqual([saved.status, saved.body.stage, saved.body.limit, saved.body.set_by_name], [200, 'terms', limit, '[Editor One]']);
    assert.match(saved.body.set_at, ISO);
    assert.notEqual(saved.body.set_at, '2030-01-01T00:00:00Z');
  }
  assert.equal((await request(80)).body.wip_limit_changes.terms.set_by_name, '[Editor Two]', 'the list says who saved last');
});
