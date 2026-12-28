/**
 * D8755 (#8755) — the sign-in start waits on fewer round trips, and keeps
 * every guarantee it had: the schema still heals, both limits still refuse
 * before anything is written or read, the send log row and the ledger row are
 * written, and a failed name read still sends the link.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/magic_link_round_trips_8755.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import auth from '../src/routes/auth.ts';
import { ensureAuthBlockersSchema, EXPECTED_OBJECTS } from '../src/services/authBlockersSchema.ts';
import { send } from '../src/services/email/send.ts';
import { recordQueued } from '../src/services/email/deliveryContract.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';

const DDL = /^\s*(CREATE|ALTER)\s/i;
const ADDRESS = 'rhea@example.invalid';

/** The canonical schema, with every statement that runs recorded, and `hold(re)` to keep one from answering. */
function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const ran: string[] = [];
  const holds: Array<{ re: RegExp; gate: Promise<void> }> = [];
  const fails: RegExp[] = [];
  const d1: any = d1Over(db);
  const before = async (sql: string) => {
    ran.push(sql.trim());
    if (fails.some((re) => re.test(sql))) throw new Error('synthetic D1 failure');
    for (const h of holds) if (h.re.test(sql)) await h.gate;
  };
  const wrap = (sql: string, st: any): any => ({
    bind: (...a: unknown[]) => wrap(sql, st.bind(...a)), runSync: () => st.runSync(), sql,
    run: async () => { await before(sql); return st.run(); },
    all: async () => { await before(sql); return st.all(); },
    first: async (c?: string) => { await before(sql); return st.first(c); },
  });
  const queued: any[] = [];
  const env = {
    DB: {
      ...d1, prepare: (sql: string) => wrap(sql, d1.prepare(sql)),
      batch: async (list: any[]) => { await before(`BATCH ${list.map((s) => s.sql).join(' ; ')}`); return d1.batch(list); },
    },
    RATE_LIMITS: memKV(), USE_CF_QUEUE: 'true', APP_URL: 'https://axal.vc', ENVIRONMENT: 'development',
    JWT_SECRET: 'unit-test-jwt-secret-d8755-0123456789', JOB_QUEUE: { send: async (m: any) => { queued.push(m); } },
  } as any;
  return {
    db, env, ran, queued, fails,
    hold(re: RegExp) { let release!: () => void; holds.push({ re, gate: new Promise((r) => { release = r; }) }); return release; },
    count: (sql: string) => Number((db.prepare(sql).get() as any).n),
  };
}
type F = ReturnType<typeof fixture>;
const app = new Hono().route('/api/auth', auth);
const start = (f: F, email = ADDRESS, ip = '192.0.2.1') => app.request('/api/auth/magic/start', {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': ip }, body: JSON.stringify({ email }),
}, f.env);
const turns = async () => { for (let i = 0; i < 25; i += 1) await new Promise((r) => setImmediate(r)); };
/** Turns until `seen()` holds. The wait ends on what the start did, not on how fast the machine is; 500,000 turns is a failure. */
const until = async (seen: () => boolean) => { for (let i = 0; i < 500_000 && !seen(); i += 1) await new Promise((r) => setImmediate(r)); };

test('the probe asks for exactly the objects the bootstrap creates', () => {
  const src = readFileSync(new URL('../src/services/authBlockersSchema.ts', import.meta.url), 'utf8');
  const made = [
    ...[...src.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]),
    ...[...src.matchAll(/CREATE INDEX IF NOT EXISTS (\w+)/g)].map((m) => m[1]),
    ...[...src.matchAll(/ALTER TABLE user_sessions ADD COLUMN (\w+)/g)].map((m) => m[1]),
  ];
  const probe = src.slice(src.indexOf('const PRESENT_SQL'), src.indexOf('AS present`'));
  const asked = [...probe.matchAll(/'(\w+)'/g)].map((m) => m[1]).filter((n) => !['table', 'index', 'user_sessions'].includes(n));
  assert.deepEqual([...asked].sort(), [...made].sort());
  assert.equal(made.length, EXPECTED_OBJECTS);
});

test('a migrated database answers one read and runs no DDL, once per binding', async () => {
  const f = fixture();
  await ensureAuthBlockersSchema(f.env);
  await ensureAuthBlockersSchema(f.env);
  assert.equal(f.ran.length, 1);
  assert.doesNotMatch(f.ran[0], DDL);
});

for (const [what, drop] of [
  ['a missing table', 'DROP TABLE webauthn_challenges'],
  ['a missing index', 'DROP INDEX idx_magic_link_email'],
  ['a missing column', 'ALTER TABLE user_sessions DROP COLUMN assurance_level'],
] as const) {
  test(`${what} still heals`, async () => {
    const f = fixture();
    f.db.exec(drop);
    await ensureAuthBlockersSchema(f.env);
    assert.ok(f.ran.some((q) => DDL.test(q)), 'the bootstrap ran');
    const g = { ...f.env, DB: { ...f.env.DB } };
    f.ran.length = 0;
    await ensureAuthBlockersSchema(g);
    assert.equal(f.ran.length, 1, 'a fresh isolate now finds everything there');
  });
}

test('a probe that fails runs the bootstrap rather than trusting it', async () => {
  const f = fixture();
  f.fails.push(/sqlite_master/);
  await ensureAuthBlockersSchema(f.env);
  assert.equal(f.ran.filter((q) => DDL.test(q)).length, EXPECTED_OBJECTS);
});

test('a cold start runs no DDL, writes its token, ledger and send-log rows, and queues one message', async () => {
  const f = fixture();
  assert.equal((await start(f)).status, 202);
  assert.deepEqual(f.ran.filter((q) => DDL.test(q)), []);
  assert.equal(f.count("SELECT COUNT(*) n FROM magic_link_tokens WHERE used_at IS NULL"), 1);
  assert.equal(f.count("SELECT COUNT(*) n FROM email_send_refs WHERE state = 'queued'"), 1);
  assert.equal(f.count("SELECT COUNT(*) n FROM email_send_log WHERE status = 'queued'"), 1);
  assert.equal(f.queued.length, 1);
  assert.equal(f.queued[0].payload.log_id, (f.db.prepare('SELECT id FROM email_send_log').get() as any).id);
});

test('the name is read beside the token insert, and used; a failed name read still sends', async () => {
  const f = fixture();
  f.db.exec(`INSERT INTO users (uid,email,name,role) VALUES ('u-1','${ADDRESS}','Rhea Falk','advisor')`);
  const release = f.hold(/INSERT INTO magic_link_tokens/);
  const pending = start(f);
  const nameRead = () => f.ran.some((q) => /SELECT name FROM users/.test(q));
  await until(nameRead);
  assert.ok(nameRead(), 'the name read did not wait for the insert');
  assert.equal(f.queued.length, 0, 'nothing is sent before the token exists');
  release();
  assert.equal((await pending).status, 202);
  assert.match(f.queued[0].payload.text, /Hi Rhea Falk/);

  const g = fixture();
  g.fails.push(/SELECT name FROM users/);
  assert.equal((await start(g)).status, 202);
  assert.match(g.queued[0].payload.text, /Hi rhea,/);
});

test('the IP limit overlaps the schema check; no token is written before the check answers', async () => {
  const f = fixture();
  const release = f.hold(/sqlite_master/);
  const pending = start(f);
  await turns();
  assert.ok([...(await f.env.RATE_LIMITS.list()).keys].some((k: any) => /magic-start-ip/.test(k.name)), 'the IP limit was not waiting');
  assert.ok(!f.ran.some((q) => /magic_link_tokens \(/.test(q) && /INSERT/.test(q)));
  release();
  assert.equal((await pending).status, 202);
});

test('a refused start reads no account and writes nothing', async () => {
  const f = fixture();
  for (let i = 0; i < 3; i += 1) assert.equal((await start(f, ADDRESS, `192.0.2.${10 + i}`)).status, 202);
  f.ran.length = 0;
  assert.equal((await start(f, ADDRESS, '192.0.2.40')).status, 429, 'the address limit');
  assert.ok(!f.ran.some((q) => /FROM users|INSERT/.test(q)));
  for (let i = 0; i < 5; i += 1) await start(f, `other${i}@example.invalid`, '192.0.2.99');
  f.ran.length = 0;
  assert.equal((await start(f, 'sixth@example.invalid', '192.0.2.99')).status, 429, 'the IP limit');
  assert.ok(!f.ran.some((q) => /FROM users|INSERT/.test(q)));
});

test('the send log is created when it is missing, and only then', async () => {
  const f = fixture();
  await send(f.env, 'auth_magic_link', ADDRESS, { name: 'A', magic_url: 'https://axal.vc/x' });
  assert.ok(!f.ran.some((q) => DDL.test(q)));
  const g = fixture();
  g.db.exec('DROP TABLE email_send_log');
  const r = await send(g.env, 'auth_magic_link', ADDRESS, { name: 'A', magic_url: 'https://axal.vc/x' });
  assert.equal(r.ok, true);
  assert.ok(r.log_id, 'the row was written after the table was made');
  const h = fixture();
  h.fails.push(/INSERT INTO email_send_log/);
  const lost = await send(h.env, 'auth_magic_link', ADDRESS, { name: 'A', magic_url: 'https://axal.vc/x' });
  assert.deepEqual([lost.ok, lost.log_id], [true, null], 'another failure is not a missing table');
  assert.ok(!h.ran.some((q) => DDL.test(q)));
});

test('the ledger write and its read are one call, and an earlier settled state is answered, not overwritten', async () => {
  const f = fixture();
  const ref = { flow: 'sign_in' as const, subject: { kind: 'magic_link_token' as const, id: 77 }, attempt: 1 };
  assert.equal(await recordQueued(f.env, ref), 'queued');
  assert.equal(f.ran.length, 1);
  f.db.exec("UPDATE email_send_refs SET state = 'accepted'");
  assert.equal(await recordQueued(f.env, ref), 'accepted');
  f.fails.push(/email_send_refs/);
  assert.equal(await recordQueued(f.env, ref), null);
});
