/**
 * D9191 (#9191): the public `GET /api/health` says only that the API is up; the configuration flags are
 * `GET /api/health-detail`, for a Super Admin or the release check's bearer token, through the real Worker entry on the
 * fully migrated schema. Anyone else is refused and reads none of the flags.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/health_detail_9191.test.ts
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import worker from '../src/index.ts';
import { HEALTH_DETAIL_TOKEN_MIN } from '../src/routes/health_detail.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = 'd9191-health-fixture-only-'.repeat(3); // A fixture signing key; never a service credential.
const TOKEN = 'd9191-release-token-fixture-'.repeat(2); // A fixture release token; never a service credential.
const MEMBER = 2, ADMIN = 3, SUPER = 4;
const ctx: any = { waitUntil() {}, passThroughOnException() {} };
const sessions: Record<number, string> = {};
let env: any;

const jwt = (claims: Record<string, unknown>) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('30m').sign(new TextEncoder().encode(SECRET));

async function call(path: string, authorization?: string, extra: Record<string, unknown> = {}) {
  const s = [console.warn, console.error]; console.warn = () => {}; console.error = () => {};
  try {
    const res = await worker.fetch(new Request(`https://unit.test${path}`, { headers: authorization ? { authorization } : {} }),
      { ...env, RATE_LIMITS: memKV(), ...extra }, ctx);
    const text = await res.text();
    let body: any = null; try { body = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, text, body, cache: res.headers.get('cache-control') };
  } finally { [console.warn, console.error] = s; }
}
const FLAGS = ['bindings', 'connectors_oauth', 'github_sync'];
const noFlags = (r: { text: string }) => {
  for (const k of [...FLAGS, 'kv_tokens', 'webhook_secret']) assert.ok(!r.text.includes(k), `no ${k} in ${r.text.slice(0, 120)}`);
};

before(async () => {
  const db = migratedDatabase();
  db.exec(`INSERT INTO users (id, uid, name, email, role, is_active) VALUES
      (${MEMBER},'u-member','Member','member@example.test','founder',1),
      (${ADMIN},'u-admin','Admin','admin@example.test','admin',1),
      (${SUPER},'u-super','Super','super@example.test','admin',1);
    INSERT INTO super_admins (user_id) VALUES (${SUPER});`);
  env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', TOKENS: memKV(), HEALTH_DETAIL_TOKEN: TOKEN,
    GITHUB_ACCESS_TOKEN: 'gh-fixture-token', GITHUB_WEBHOOK_SECRET: 'gh-fixture-webhook' };
  for (const id of [MEMBER, ADMIN, SUPER]) sessions[id] = await jwt({ user_id: id });
});
after(() => removeMigratedDatabases());

test('the public probe answers 200 with status, app and runtime only', async () => {
  const r = await call('/api/health');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { status: 'ok', app: 'StudioOS API', runtime: 'Cloudflare Workers' });
  noFlags(r);
});

test('no credentials, a member, an admin who is not Super Admin, and a wrong or malformed token are refused with no flags', async () => {
  const cases: [string, string | undefined, number][] = [
    ['no credentials', undefined, 401],
    ['a member', `Bearer ${sessions[MEMBER]}`, 403],
    ['an admin', `Bearer ${sessions[ADMIN]}`, 403],
    ['a wrong token of the same length', `Bearer ${'x'.repeat(TOKEN.length)}`, 401],
    ['the token with a suffix', `Bearer ${TOKEN}x`, 401],
    ['the token without Bearer', TOKEN, 401],
    ['the token as Basic', `Basic ${TOKEN}`, 401],
  ];
  for (const [who, auth, status] of cases) {
    const r = await call('/api/health-detail', auth);
    assert.equal(r.status, status, `${who}: ${r.text.slice(0, 160)}`);
    noFlags(r);
  }
});

test('the release token reads the flags, with no-store and no secret value', async () => {
  const r = await call('/api/health-detail', `Bearer ${TOKEN}`);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(Object.keys(r.body).sort(), FLAGS);
  assert.deepEqual(r.body.github_sync, { token: true, repo: false, webhook_secret: true });
  assert.equal(r.body.bindings.db, true);
  assert.equal(r.cache, 'no-store');
  for (const v of ['gh-fixture-token', 'gh-fixture-webhook', TOKEN, SECRET]) assert.ok(!r.text.includes(v), 'no value');
});

test('a Super Admin reads the same flags', async () => {
  const r = await call('/api/health-detail', `Bearer ${sessions[SUPER]}`);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(Object.keys(r.body).sort(), FLAGS);
});

test('an unset or short secret turns the token way off; a Super Admin still reads', async () => {
  const short = TOKEN.slice(0, HEALTH_DETAIL_TOKEN_MIN - 1);
  assert.equal((await call('/api/health-detail', `Bearer ${short}`, { HEALTH_DETAIL_TOKEN: short })).status, 401, 'a short secret is never accepted');
  assert.equal((await call('/api/health-detail', 'Bearer ', { HEALTH_DETAIL_TOKEN: undefined })).status, 401, 'unset: an empty bearer is not a match');
  assert.equal((await call('/api/health-detail', `Bearer ${TOKEN}`, { HEALTH_DETAIL_TOKEN: undefined })).status, 401);
  assert.equal((await call('/api/health-detail', `Bearer ${sessions[SUPER]}`, { HEALTH_DETAIL_TOKEN: undefined })).status, 200);
});
