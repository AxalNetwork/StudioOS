/**
 * D11339 (#11339) — an LP record is linked to an account by its verified email address only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/lp_account_link_11339.test.ts
 *
 * The real route on the complete migrated schema. Every person, fund and amount is synthetic.
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import router from '../src/routes/funds.ts';
import { LPs } from '../src/models/funds.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { schemaPath, SCHEMA_OPTIONS } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const dir = mkdtempSync(join(tmpdir(), 'fund-scope-'));
let db: DatabaseSync;

const GP = 9040, MEMBER = 9010, UNVERIFIED = 9011;
before(() => {
  copyFileSync(schemaPath(), join(dir, 'fixture.sqlite'));
  db = new DatabaseSync(join(dir, 'fixture.sqlite'), SCHEMA_OPTIONS);
  const add = db.prepare('INSERT INTO users (id, role, name, email, email_verified, is_active, investor_tier) VALUES (?, ?, ?, ?, ?, 1, ?)');
  add.run(GP, 'investor', 'Synthetic GP', 'gp@example.test', 1, 'institutional');
  add.run(MEMBER, 'investor', 'Synthetic member', 'member@example.test', 1, 'free');
  add.run(UNVERIFIED, 'investor', 'Synthetic unverified', 'unverified@example.test', 0, 'free');
  db.exec(`INSERT INTO vc_funds (id, name, gp_user_id) VALUES (901, 'Fund A', ${GP}), (902, 'Fund B', ${MEMBER})`);
});
after(() => { db?.close(); rmSync(dir, { recursive: true, force: true }); });

const app = new Hono<any>().route('/api/funds', router);
/** One request; a gate that throws its refusal as a Response is answered as the Worker's fetch wrapper does. */
async function send(who: number, path: string, method = 'GET', body?: unknown) {
  const jwt = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  app.onError((e: any) => (e instanceof Response ? e : new Response(JSON.stringify({ detail: String(e?.message || e) }), { status: 500 })));
  const r: Response = await Promise.resolve(app.request(`/api/funds${path}`, {
    method, headers: { 'content-type': 'application/json', Authorization: `Bearer ${jwt}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' })).catch((e: unknown) => { if (e instanceof Response) return e; throw e; });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
}

const add = (body: unknown) => send(GP, '/901/lps', 'POST', body);
const rows = () => db.prepare('SELECT * FROM limited_partners WHERE fund_id IN (901, 902) ORDER BY id').all() as any[];

test('an account id is refused and nothing is written', async () => {
  const before = rows().length;
  for (const user_id of [MEMBER, String(MEMBER), 0, [MEMBER]]) {
    const r = await add({ name: 'Synthetic LP', commitment_amount: 100, user_id });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.field, 'user_id');
    assert.doesNotMatch(JSON.stringify(r.body), /member@example|Synthetic member/);
  }
  assert.equal(rows().length, before);
});

test('an email links the one verified account that holds it, and no other', async () => {
  for (const [email, owner] of [['Member@example.test', MEMBER], ['unverified@example.test', null], ['nobody@example.test', null], [undefined, null]]) {
    const r = await add({ name: 'Synthetic LP', email, commitment_amount: 100 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const row = rows().at(-1);
    assert.equal(row.user_id, owner, String(email));
    assert.equal(row.fund_id, 901);
    assert.equal(row.commitment_amount, 100);
  }
});

test('the record takes its named fields; anything else in the body is not written', async () => {
  const r = await add({ name: 'Named LP', email: 'named@example.test', commitment_amount: 200, invested_amount: 50, returns: 5, status: 'active', fund_id: 902, lpa_signed: 1, user_id: null });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const { name, email, commitment_amount, invested_amount, returns, status, fund_id, lpa_signed, user_id } = rows().at(-1);
  assert.deepEqual({ name, email, commitment_amount, invested_amount, returns, status, fund_id, lpa_signed, user_id },
    { name: 'Named LP', email: 'named@example.test', commitment_amount: 200, invested_amount: 50, returns: 5, status: 'active', fund_id: 901, lpa_signed: 0, user_id: null });
});

test('a field of the wrong type is a 400 that names it', async () => {
  const before = rows().length;
  for (const [field, value] of [['name', 7], ['email', ['a@example.test']], ['commitment_amount', '100'], ['invested_amount', {}], ['returns', 'x'], ['status', 1], ['first_call_cents', '5']] as const) {
    const r = await add({ [field]: value });
    assert.equal(r.status, 400, field);
    assert.equal(r.body.field, field);
  }
  assert.equal(rows().length, before);
});

test('LPs.create never writes an account link', async () => {
  const lp: any = await LPs.create({ DB: d1Over(db) } as any, { fund_id: 901, name: 'Direct', user_id: MEMBER } as any);
  assert.equal(lp.user_id, null);
});
