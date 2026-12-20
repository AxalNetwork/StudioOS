/**
 * D10506 (#10506) — the column cipher's keyring, the re-wrap job and its Super-Admin route. Synthetic keys only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/column_cipher_rotation_10506.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { withThrownResponses } from '../src/util/thrownResponse.ts';
import {
  cipherKeyring, decryptColumn, encryptColumn, indexHmac, indexHmacCandidates, parseStored,
} from '../src/services/columnCipher.ts';
import { REWRAP_BATCH, rewrapColumn, rewrapCounts } from '../src/services/columnCipherRewrap.ts';
import { decryptCredentials, encryptCredentials } from '../src/integrations/secrets.ts';
import { mount as columnCipherMount } from '../src/routes/admin_column_cipher.ts';

// Synthetic keys: built here, never a real secret.
const K_OLD = ['synthetic', 'old', 'column', 'key', '10506', 'aaaaaaaa'].join('-');
const K_NEW = ['synthetic', 'new', 'column', 'key', '10506', 'bbbbbbbb'].join('-');
const K_OTHER = ['synthetic', 'unrelated', 'key', '10506', 'cccccccccc'].join('-');
/** A synthetic credential, built at run time so no key-shaped literal sits in source (the gitleaks convention). */
const API_KEY_1 = ['fixture', 'api', 'key', '1'].join('-');

/** The four stages of a rotation, as the runbook sets them. */
const BEFORE = { KEK_PII: K_OLD, ENVIRONMENT: 'production' };
const NAMED = { ...BEFORE, KEK_PII_ID: 'k1' };
const DURING = { KEK_PII: K_NEW, KEK_PII_ID: 'k2', KEK_PII_PREVIOUS: JSON.stringify({ k1: K_OLD, legacy: K_OLD }), KEK_PII_INDEX_ID: 'k1', ENVIRONMENT: 'production' };
const RECOMPUTING = { ...DURING, KEK_PII_INDEX_ID: 'k2' };
const AFTER = { KEK_PII: K_NEW, KEK_PII_ID: 'k2', ENVIRONMENT: 'production' };

test('with no keyring secrets set, values are written and read exactly as before: v1.<payload>, no key id', async () => {
  const v = await encryptColumn(BEFORE as any, 'integrations', 'credentials_enc', 'u1', 'secret-a');
  assert.match(v, /^v1\.[A-Za-z0-9_-]+$/);
  assert.deepEqual(parseStored(v)?.keyId, null);
  assert.equal(await decryptColumn(BEFORE as any, 'integrations', 'credentials_enc', 'u1', v), 'secret-a');
  await assert.rejects(encryptColumn({ ENVIRONMENT: 'production' } as any, 't', 'c', 1, 'x'), /KEK_PII is required in production/,
    'the production rule that a missing key throws stays');
  assert.equal(await decryptColumn({ ENVIRONMENT: 'production' } as any, 'integrations', 'credentials_enc', 'u1', v), null,
    'and a read without a key is unavailable, as before');
});

test('a value written under the old key decrypts after the new key becomes current, and new writes carry the new id', async () => {
  const legacy = await encryptColumn(BEFORE as any, 'integrations', 'credentials_enc', 'u1', 'secret-a');
  const named = await encryptColumn(NAMED as any, 'integrations', 'credentials_enc', 'u2', 'secret-b');
  assert.equal(parseStored(named)?.keyId, 'k1');
  assert.equal(await decryptColumn(NAMED as any, 'integrations', 'credentials_enc', 'u1', legacy), 'secret-a', 'naming the key keeps legacy values readable');
  assert.equal(await decryptColumn(DURING as any, 'integrations', 'credentials_enc', 'u1', legacy), 'secret-a', 'legacy, under the earlier key');
  assert.equal(await decryptColumn(DURING as any, 'integrations', 'credentials_enc', 'u2', named), 'secret-b', 'k1, under the earlier key');
  const fresh = await encryptColumn(DURING as any, 'integrations', 'credentials_enc', 'u3', 'secret-c');
  assert.equal(parseStored(fresh)?.keyId, 'k2');
  assert.equal(await decryptColumn(DURING as any, 'integrations', 'credentials_enc', 'u3', fresh), 'secret-c');
  assert.equal(await decryptColumn(NAMED as any, 'integrations', 'credentials_enc', 'u3', fresh), null, 'a keyring without k2 cannot read it');
});

test('an unknown key id fails closed: no other key is tried, even one that would decrypt', async () => {
  const v = await encryptColumn(DURING as any, 'integrations', 'credentials_enc', 'u1', 'secret-a');
  const relabelled = v.replace(/^v1\.k2\./, 'v1.k9.');
  assert.equal(await decryptColumn(DURING as any, 'integrations', 'credentials_enc', 'u1', relabelled), null,
    'k9 is not in the keyring; the current key (which wrote it) is not tried');
  const asLegacy = v.replace(/^v1\.k2\./, 'v1.');
  assert.equal(await decryptColumn(AFTER as any, 'integrations', 'credentials_enc', 'u1', asLegacy), 'secret-a',
    'control: with no legacy entry the current key reads id-less values, so the refusal above is the id rule');
  for (const bad of ['v1.K2.abc', 'v1.k2.', 'v1..abc', 'v1.a.b.c', 'v2.abc']) {
    assert.equal(await decryptColumn(DURING as any, 'integrations', 'credentials_enc', 'u1', bad), null, bad);
  }
});

test('a malformed keyring is refused, naming ids and never a key', () => {
  const cases: Array<[Record<string, string>, RegExp]> = [
    [{ KEK_PII: K_NEW, KEK_PII_ID: 'K2' }, /KEK_PII_ID must match/],
    [{ KEK_PII: K_NEW, KEK_PII_ID: 'legacy' }, /may not be "legacy"/],
    [{ KEK_PII: K_NEW, KEK_PII_ID: 'k2', KEK_PII_PREVIOUS: 'not json' }, /JSON object/],
    [{ KEK_PII: K_NEW, KEK_PII_ID: 'k2', KEK_PII_PREVIOUS: JSON.stringify({ k1: 'short' }) }, /key "k1" must be at least 32 bytes/],
    [{ KEK_PII: K_NEW, KEK_PII_ID: 'k2', KEK_PII_PREVIOUS: JSON.stringify({ k2: K_OLD }) }, /holds the current key id "k2"/],
    [{ KEK_PII: K_NEW, KEK_PII_PREVIOUS: JSON.stringify({ k1: K_OLD }) }, /needs KEK_PII_ID/],
  ];
  for (const [env, re] of cases) {
    let message = '';
    try { cipherKeyring(env as any); } catch (e) { message = String((e as Error).message); }
    assert.match(message, re);
    assert.ok(!message.includes(K_OLD) && !message.includes(K_NEW), 'no key in the message');
  }
});

test('re-wrap keeps the plaintext and the row binding: another row\'s AAD still fails', async () => {
  const before = await encryptCredentials(NAMED as any, 'u1', { api_key: API_KEY_1 });
  const db = schema();
  db.prepare("INSERT INTO integrations (uid, user_id, provider_key, auth_type, credentials_enc) VALUES ('u1', 1, 'p1', 'api_key', ?)").run(before);
  db.prepare("INSERT INTO integrations (uid, user_id, provider_key, auth_type, credentials_enc) VALUES ('u2', 1, 'p2', 'api_key', NULL)").run();
  const env = { ...DURING, DB: d1Over(db) } as any;
  const r = await rewrapColumn(env, 'integrations.credentials_enc', { apply: true });
  assert.deepEqual({ scanned: r.scanned, rewrapped: r.rewrapped, unreadable: r.unreadable, done: r.done }, { scanned: 1, rewrapped: 1, unreadable: 0, done: true });
  const after = (db.prepare("SELECT credentials_enc AS v FROM integrations WHERE uid = 'u1'").get() as any).v as string;
  assert.equal(parseStored(after)?.keyId, 'k2');
  assert.notEqual(after, before);
  assert.deepEqual(await decryptCredentials(env, 'u1', after), { api_key: API_KEY_1 }, 'same plaintext');
  assert.deepEqual(await decryptCredentials(AFTER as any, 'u1', after), { api_key: API_KEY_1 }, 'readable once k1 is retired');
  assert.equal(await decryptCredentials(env, 'u2', after), null, 'pasted onto another row it does not decrypt');
  assert.equal(await decryptColumn(env, 'integrations', 'webhook_secret_enc', 'u1', after), null, 'nor under another column');
});

test('re-wrap is bounded, resumes after a stop mid-run, and a second run changes nothing', async () => {
  const db = schema();
  const ins = db.prepare("INSERT INTO integrations (uid, user_id, provider_key, auth_type, credentials_enc) VALUES (?, ?, ?, 'api_key', ?)");
  const n = REWRAP_BATCH * 2 + 7;
  for (let i = 1; i <= n; i++) ins.run(`u${i}`, i, `p${i}`, await encryptCredentials(BEFORE as any, `u${i}`, { api_key: `fixture-${i}` }));
  ins.run('u-bad', 99999, 'p-bad', await encryptCredentials({ KEK_PII: K_OTHER } as any, 'u-bad', { api_key: 'x' }));
  const env = { ...DURING, DB: d1Over(db) } as any;
  assert.deepEqual(await rewrapCounts(env, 'integrations.credentials_enc'), { column: 'integrations.credentials_enc', total: n + 1, current: 0, pending: n + 1 });

  const dry = await rewrapColumn(env, 'integrations.credentials_enc', { apply: false, maxBatches: 20 });
  assert.deepEqual({ rewrapped: dry.rewrapped, unreadable: dry.unreadable, done: dry.done }, { rewrapped: n, unreadable: 1, done: true });
  assert.equal((await rewrapCounts(env, 'integrations.credentials_enc')).current, 0, 'a dry run writes nothing');

  const first = await rewrapColumn(env, 'integrations.credentials_enc', { apply: true, maxBatches: 1 });
  assert.equal(first.scanned, REWRAP_BATCH, 'one batch at most');
  assert.equal(first.done, false);
  // A stop here: the operator restarts from 0, not from the cursor. Only rows still off the current key are picked.
  const resumed = await rewrapColumn(env, 'integrations.credentials_enc', { apply: true, maxBatches: 20 });
  assert.deepEqual({ rewrapped: resumed.rewrapped, unreadable: resumed.unreadable, done: resumed.done }, { rewrapped: n - REWRAP_BATCH, unreadable: 1, done: true });
  assert.deepEqual(await rewrapCounts(env, 'integrations.credentials_enc'), { column: 'integrations.credentials_enc', total: n + 1, current: n, pending: 1 });
  const again = await rewrapColumn(env, 'integrations.credentials_enc', { apply: true, maxBatches: 20 });
  assert.deepEqual({ rewrapped: again.rewrapped, conflicts: again.conflicts, unreadable: again.unreadable }, { rewrapped: 0, conflicts: 0, unreadable: 1 },
    'idempotent; the unreadable row is counted and left as it is');
  for (const i of [1, REWRAP_BATCH + 1, n]) {
    const v = (db.prepare('SELECT credentials_enc AS v FROM integrations WHERE uid = ?').get(`u${i}`) as any).v;
    assert.deepEqual(await decryptCredentials(AFTER as any, `u${i}`, v), { api_key: `fixture-${i}` });
  }
});

test('re-wrap writes only the value it read: a concurrent save wins and is counted as a conflict', async () => {
  const db = schema();
  db.prepare("INSERT INTO integrations (uid, user_id, provider_key, auth_type, credentials_enc) VALUES ('u1', 1, 'p1', 'api_key', ?)")
    .run(await encryptCredentials(BEFORE as any, 'u1', { api_key: 'old' }));
  const d1 = d1Over(db);
  const saved = await encryptCredentials(DURING as any, 'u1', { api_key: 'saved-meanwhile' });
  // The save lands between the job's read and its write.
  const racing = { ...d1, prepare(sql: string) {
    const stmt = d1.prepare(sql);
    if (!/^UPDATE integrations SET credentials_enc/.test(sql)) return stmt;
    return { bind: (...a: unknown[]) => ({ run: async () => {
      db.prepare("UPDATE integrations SET credentials_enc = ? WHERE uid = 'u1'").run(saved);
      return stmt.bind(...a).run();
    } }) };
  } };
  const r = await rewrapColumn({ ...DURING, DB: racing } as any, 'integrations.credentials_enc', { apply: true });
  assert.deepEqual({ rewrapped: r.rewrapped, conflicts: r.conflicts }, { rewrapped: 0, conflicts: 1 });
  assert.equal((db.prepare("SELECT credentials_enc AS v FROM integrations WHERE uid = 'u1'").get() as any).v, saved);
});

test('the lookup index finds a row before, during and after the rotation', async () => {
  const lookup = async (env: any, stored: string[]) => (await indexHmacCandidates(env, 'mail_sent', 'recipient', 'Person@Example.test')).some((h) => stored.includes(h));
  const before = await indexHmac(BEFORE as any, 'mail_sent', 'recipient', 'person@example.test');
  assert.equal(await indexHmac(NAMED as any, 'mail_sent', 'recipient', 'person@example.test'), before, 'naming the key changes no index');
  assert.equal(await indexHmac(DURING as any, 'mail_sent', 'recipient', 'person@example.test'), before,
    'during: the index stays pinned to k1, so every existing lookup by indexHmac still matches');
  assert.equal(await lookup(DURING, [before]), true);
  const recomputed = await indexHmac(RECOMPUTING as any, 'mail_sent', 'recipient', 'person@example.test');
  assert.notEqual(recomputed, before, 'recomputing: new index values come from k2');
  assert.equal(await lookup(RECOMPUTING, [before]), true, 'a row not yet recomputed is still found');
  assert.equal(await lookup(RECOMPUTING, [recomputed]), true, 'and so is a recomputed one');
  assert.equal(await indexHmac(AFTER as any, 'mail_sent', 'recipient', 'person@example.test'), recomputed, 'after: k1 retired, same index');
  assert.equal(await lookup(AFTER, [recomputed]), true);
  await assert.rejects(indexHmac({ ...DURING, KEK_PII_INDEX_ID: '' } as any, 't', 'c', 'v'), /KEK_PII_INDEX_ID must name the index key/,
    'while earlier keys are held the index key must be pinned: never silently the new key');
  await assert.rejects(indexHmac({ ...DURING, KEK_PII_INDEX_ID: 'k7' } as any, 't', 'c', 'v'), /"k7" is not in the keyring/);
});

// ── Over the route ──────────────────────────────────────────────────────────

const SECRET = ['d10506', 'column', 'cipher', 'fixture', 'secret'].join('-');
const SUPER = 1, ADMIN = 3, MEMBER = 5;

function schema() {
  const db = new DatabaseSync(':memory:', { ...SCHEMA_OPTIONS });
  loadSchema(db);
  return db;
}

async function routeFixture(keys: Record<string, string>) {
  const db = schema();
  const u = db.prepare('INSERT INTO users (id, role, name, email) VALUES (?, ?, ?, ?)');
  u.run(SUPER, 'admin', 'Person 1', 'user1@example.test');
  u.run(ADMIN, 'admin', 'Person 3', 'user3@example.test');
  u.run(MEMBER, 'founder', 'Person 5', 'user5@example.test');
  db.exec(`INSERT INTO super_admins (user_id) VALUES (${SUPER})`);
  const s = db.prepare("INSERT INTO user_sessions (user_id, jti, factor, created_at) VALUES (?, ?, 'totp', datetime('now'))");
  for (const id of [SUPER, ADMIN, MEMBER]) s.run(id, `totp-${id}`);
  const ins = db.prepare("INSERT INTO integrations (uid, user_id, provider_key, auth_type, credentials_enc, webhook_secret_enc) VALUES (?, ?, ?, 'api_key', ?, ?)");
  for (let i = 1; i <= 3; i++) {
    ins.run(`u${i}`, i, `p${i}`, await encryptCredentials(BEFORE as any, `u${i}`, { api_key: `fixture-secret-${i}` }), null);
  }
  const env = { DB: d1Over(db), JWT_SECRET: SECRET, ...keys } as any;
  const app = new Hono<any>();
  app.route(columnCipherMount.path, columnCipherMount.router);
  app.onError((err: any, c) => {
    const status = ({ Unauthorized: 401, 'Admin required': 403 } as Record<string, 401 | 403>)[String(err?.message || '')];
    if (status) return c.json({ detail: err.message }, status);
    throw err;
  });
  async function call(who: number, method: string, body?: unknown) {
    const token = await new SignJWT({ user_id: who, jti: `totp-${who}` }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
      .sign(new TextEncoder().encode(SECRET));
    const saved = [console.warn, console.error, console.info]; console.warn = () => {}; console.error = () => {}; console.info = () => {};
    try {
      const res = await withThrownResponses(() => app.request('/api/admin/column-cipher/rewrap', {
        method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }, env));
      const text = await res.text();
      let json: any = null; try { json = JSON.parse(text); } catch { json = null; }
      return { status: res.status, body: json, text };
    } finally { [console.warn, console.error, console.info] = saved; }
  }
  const values = () => (db.prepare('SELECT credentials_enc AS v FROM integrations ORDER BY id').all() as any[]).map((r) => r.v);
  return { db, call, values };
}

test('the route refuses every caller but a Super Admin, for the read and the pass', async () => {
  const f = await routeFixture({ ...DURING, ENVIRONMENT: 'development' });
  const before = f.values();
  for (const who of [ADMIN, MEMBER]) {
    assert.ok([401, 403].includes((await f.call(who, 'GET')).status), `GET as ${who}`);
    assert.ok([401, 403].includes((await f.call(who, 'POST', { column: 'integrations.credentials_enc', apply: true })).status), `POST as ${who}`);
  }
  assert.deepEqual(f.values(), before, 'nothing changed');
  assert.equal((await f.call(SUPER, 'GET')).status, 200);
});

test('the route is a dry run unless apply is exactly true, and its answers hold counts only', async () => {
  const f = await routeFixture({ ...DURING, ENVIRONMENT: 'development' });
  const before = f.values();
  const status = await f.call(SUPER, 'GET');
  assert.deepEqual(status.body.columns.find((c: any) => c.column === 'integrations.credentials_enc'), { column: 'integrations.credentials_enc', total: 3, current: 0, pending: 3 });
  for (const apply of [undefined, false, 'true', 1]) {
    const r = await f.call(SUPER, 'POST', { column: 'integrations.credentials_enc', apply });
    assert.equal(r.status, 200);
    assert.equal(r.body.apply, false, `apply: ${JSON.stringify(apply)}`);
    assert.equal(r.body.rewrapped, 3, 'counts what it would re-wrap');
  }
  assert.deepEqual(f.values(), before, 'a dry run writes nothing');
  const applied = await f.call(SUPER, 'POST', { column: 'integrations.credentials_enc', apply: true });
  assert.deepEqual(Object.keys(applied.body).sort(), ['apply', 'column', 'conflicts', 'done', 'next_after_id', 'rewrapped', 'scanned', 'unreadable']);
  assert.equal(applied.body.rewrapped, 3);
  for (const r of [status, applied]) {
    assert.doesNotMatch(r.text, /fixture-secret|v1\.|synthetic|"k1"|"k2"/, 'no value, ciphertext, key or key id in the answer');
  }
  const audit = f.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_log WHERE action = 'column_cipher_rewrap'").get() as any;
  assert.equal(audit?.n, 1, 'the applied pass is recorded; the dry runs are not');
  assert.equal((await f.call(SUPER, 'POST', { column: 'users.email' })).body.error, 'invalid_column');
  assert.equal((await f.call(SUPER, 'POST', { column: 'integrations.credentials_enc', max_batches: 99 })).body.error, 'invalid_range');
});

test('the route refuses a pass while the current key has no id, and a malformed keyring without echoing it', async () => {
  const unnamed = await routeFixture({ ...BEFORE, ENVIRONMENT: 'development' });
  const r = await unnamed.call(SUPER, 'POST', { column: 'integrations.credentials_enc', apply: true });
  assert.deepEqual([r.status, r.body.error], [409, 'no_current_key_id']);
  const broken = await routeFixture({ KEK_PII: K_NEW, KEK_PII_ID: 'k2', KEK_PII_PREVIOUS: JSON.stringify({ k1: 'short' }), ENVIRONMENT: 'development' });
  const b = await broken.call(SUPER, 'GET');
  assert.deepEqual([b.status, b.body.error], [503, 'cipher_key_config']);
  assert.doesNotMatch(b.text, /short|synthetic|k1/);
});
