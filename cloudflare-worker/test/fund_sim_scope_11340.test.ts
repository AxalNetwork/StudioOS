/**
 * D11340 (#11340) — the fund simulator answers a fund's GP of record, an admin, and that fund's own LPs.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/fund_sim_scope_11340.test.ts
 *
 * The real router on the complete migrated schema. Every person, fund and amount is synthetic.
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import router from '../src/routes/fund_simulator.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { schemaPath, SCHEMA_OPTIONS } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const dir = mkdtempSync(join(tmpdir(), 'fund-scope-'));
let db: DatabaseSync;

const ADMIN = 9001, GP = 9040, OTHER_GP = 9041, LP = 9010, EMAIL_LP = 9011, STRANGER = 9012, FOUNDER = 9060, LOW_GP = 9042;
const users: Array<[number, string, string]> = [
  [ADMIN, 'admin', 'free'], [GP, 'investor', 'institutional'], [OTHER_GP, 'investor', 'institutional'], [LP, 'investor', 'free'],
  [EMAIL_LP, 'investor', 'free'], [STRANGER, 'investor', 'institutional'], [FOUNDER, 'founder', 'free'], [LOW_GP, 'investor', 'professional'],
];
before(() => {
  copyFileSync(schemaPath(), join(dir, 'fixture.sqlite'));
  db = new DatabaseSync(join(dir, 'fixture.sqlite'), SCHEMA_OPTIONS);
  for (const [id, role, tier] of users) {
    db.prepare('INSERT INTO users (id, role, name, email, email_verified, is_active, investor_tier) VALUES (?, ?, ?, ?, 1, 1, ?)')
      .run(id, role, `Synthetic ${id}`, `u${id}@example.test`, tier);
  }
  db.exec(`INSERT INTO vc_funds (id, name, gp_user_id, deployed_capital) VALUES (901, 'Fund A', ${GP}, 0), (902, 'Fund B', ${OTHER_GP}, 0), (903, 'Fund C', ${LOW_GP}, 0);
    INSERT INTO limited_partners (fund_id, user_id, name, email, commitment_amount, invested_amount) VALUES (903, NULL, 'Other LP', 'other@example.test', 600, 60);
    INSERT INTO limited_partners (fund_id, user_id, name, email, commitment_amount, invested_amount) VALUES
      (901, ${STRANGER + 100}, 'Other LP', 'other@example.test', 600, 60),
      (901, ${LP}, 'Row LP', 'u${LP}@example.test', 300, 30),
      (901, NULL, 'Email LP', 'U${EMAIL_LP}@example.test', 100, 10);`);
});
after(() => { db?.close(); rmSync(dir, { recursive: true, force: true }); });

const app = new Hono<any>().route('/api/fund-sim', router);
/** One request; a gate that throws its refusal as a Response is answered as the Worker's fetch wrapper does. */
async function send(who: number, path: string, method = 'GET', body?: unknown) {
  const jwt = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  app.onError((e: any) => (e instanceof Response ? e : new Response(JSON.stringify({ detail: String(e?.message || e) }), { status: 500 })));
  const r: Response = await Promise.resolve(app.request(`/api/fund-sim${path}`, {
    method, headers: { 'content-type': 'application/json', Authorization: `Bearer ${jwt}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' })).catch((e: unknown) => { if (e instanceof Response) return e; throw e; });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
}

const waterfall = (who: number, fund: number | string = 901) => send(who, `/funds/${fund}/waterfall/simulate`, 'POST', { exit_value: 5000 });

test('the GP of record and an admin read every LP row', async () => {
  for (const who of [GP, ADMIN]) {
    const r = await waterfall(who);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.lp_scope, 'all');
    assert.deepEqual(r.body.lp_rows.map((x: any) => x.commitment_amount), [600, 300, 100]);
  }
});

test('an LP reads the same totals and only their own row, with its true share', async () => {
  const all = (await waterfall(GP)).body;
  for (const [who, commitment, at] of [[LP, 300, 1], [EMAIL_LP, 100, 2]]) {
    const r = await waterfall(who);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.lp_scope, 'own');
    assert.deepEqual(r.body.totals, all.totals);
    assert.equal(r.body.lp_rows.length, 1);
    assert.equal(r.body.lp_rows[0].commitment_amount, commitment);
    assert.deepEqual(r.body.lp_rows[0], (await waterfall(GP)).body.lp_rows[at], 'the row the GP reads for this LP');
    assert.doesNotMatch(JSON.stringify(r.body), /Other LP|other@example/);
  }
  const claimed = db.prepare("SELECT user_id FROM limited_partners WHERE fund_id = 901 AND name = 'Email LP'").get() as any;
  assert.equal(claimed.user_id, EMAIL_LP, 'the read claims the row its address granted');
});

test('anyone else reads the same 404 as for a fund that does not exist', async () => {
  const missing = await waterfall(STRANGER, 999);
  assert.equal(missing.status, 404);
  for (const who of [STRANGER, OTHER_GP, FOUNDER]) {
    assert.deepEqual(await waterfall(who), missing, String(who));
    assert.deepEqual(await send(who, '/funds/901/scenarios'), missing, String(who));
  }
  assert.equal((await waterfall(LP, 902)).status, 404, 'an LP of one fund is a stranger to another');
  for (const id of ['abc', '0', '-1', '901.5']) assert.equal((await waterfall(STRANGER, id)).status, 404, id);
});

test('the reserve plan is read and simulated by the GP of record or an admin only', async () => {
  for (const who of [GP, ADMIN]) {
    assert.equal((await send(who, '/funds/901/reserves')).status, 200);
    assert.equal((await send(who, '/funds/901/reserves/simulate', 'POST', {})).status, 200);
  }
  for (const who of [LP, EMAIL_LP, STRANGER, OTHER_GP, FOUNDER]) {
    for (const r of [await send(who, '/funds/901/reserves'), await send(who, '/funds/901/reserves/simulate', 'POST', {})]) {
      assert.ok(r.status === 402 || r.status === 404 || r.status === 403, `${who}: ${r.status}`);
      assert.doesNotMatch(JSON.stringify(r.body), /Fund A|items|allocations/);
    }
  }
});

test('scenarios list for the fund\'s GP, an admin and its LPs', async () => {
  for (const who of [GP, ADMIN, LP, EMAIL_LP]) assert.equal((await send(who, '/funds/901/scenarios')).status, 200, String(who));
});

test('a GP of record below the Institutional tier runs the model without the LP rows, and reads no reserve plan', async () => {
  const r = await waterfall(LOW_GP, 903);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.lp_scope, r.body.lp_rows, r.body.totals.total_committed], ['own', [], 600]);
  assert.equal((await send(LOW_GP, '/funds/903/reserves')).status, 402);
});

test('a saved scenario gives other LPs\' rows and the reserve plan to the fund\'s manager only', async () => {
  const save = (uid: string, by: number, kind: string) => db.prepare(`INSERT INTO fund_scenarios (uid, fund_id, kind, name, inputs_json, result_json, created_by_user_id)
    VALUES (?, 901, ?, 'Saved', '{"exit_value":5}', '{"exit_value":5,"lp_rows":[{"name":"Other LP"}]}', ?)`).run(uid, kind, by);
  save('lp-w', LP, 'waterfall'); save('lp-r', LP, 'reserves'); save('gp-w', GP, 'waterfall'); save('gp-r', GP, 'reserves'); save('out-w', OTHER_GP, 'waterfall');
  const uids = (b: any) => b.items.map((s: any) => s.uid).sort();

  const mine = (await send(LP, '/funds/901/scenarios')).body;
  assert.deepEqual(uids(mine), ['lp-w']);
  assert.deepEqual(mine.items[0].result, { exit_value: 5, lp_rows: [] });
  assert.deepEqual((await send(LP, '/scenarios/lp-w')).body.result.lp_rows, []);
  assert.equal((await send(LP, '/scenarios/lp-r')).status, 404);
  assert.equal((await send(LP, '/scenarios/gp-w')).status, 403);

  const gps = (await send(GP, '/funds/901/scenarios')).body;
  assert.deepEqual(uids(gps), ['gp-r', 'gp-w']);
  assert.equal(gps.items[0].result.lp_rows.length, 1);
  assert.equal((await send(GP, '/scenarios/gp-r')).status, 200);
  assert.equal((await send(ADMIN, '/scenarios/gp-w')).body.result.lp_rows.length, 1);

  const gone = await send(OTHER_GP, '/scenarios/out-w');
  assert.deepEqual([gone.status, gone.body], [404, { error: 'Fund not found' }], 'saved by someone who no longer reads the fund');
});
