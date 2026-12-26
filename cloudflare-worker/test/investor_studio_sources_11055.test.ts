/**
 * D11055 (#11055): `GET /api/investor-studio/sources` answers what each single route answers, for the same caller.
 *
 * Asked through the real Worker on the migrated schema, with synthetic accounts: a paid and a Free investor, a founder
 * with no plan, an account inside its recovery cool-off, an admin, a disabled account and no session. Every line's
 * status and body equal the single read's, so the combined read opens nothing that read refuses. The lines are written
 * as they settle, and one source failing leaves the others.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/investor_studio_sources_11055.test.ts
 */
import test, { after, before, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import worker from '../src/index.ts';
import { SOURCES } from '../src/routes/investor_studio_sources.ts';
import { PASS_REASONS } from '../src/services/dealFlow.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = 'd11055-fixture-only-'.repeat(4); // A fixture signing key; never a service credential.
const PAID = 3, FREE = 4, FOUNDER = 5, RECOVERED = 6, ADMIN = 9, DISABLED = 14;
const PATH = '/api/investor-studio/sources';
const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
const sessions: Record<number, string> = {};
let db: any, env: any;

const ask = (path: string, who?: number, over: Record<string, unknown> = {}) => worker.fetch(new Request(`https://unit.test${path}`, {
  headers: who ? { authorization: `Bearer ${sessions[who]}` } : {},
}), { ...env, RATE_LIMITS: memKV(), ...over }, ctx);
const lines = async (res: Response) => (await res.text()).trim().split('\n').map((l) => JSON.parse(l) as { source: string; status: number; body: any });
/** Trust stamps its rows with SQLite's clock on each read, so the two answers' stamps may be a second apart. */
const still = (body: unknown) => JSON.parse(JSON.stringify(body, (k, v) => (k === 'updated_at' && typeof v === 'string' ? 'stamped' : v)));
const single = async (path: string, who: number) => { const res = await ask(path, who); return { status: res.status, body: await res.json() as any }; };

before(async () => {
  // One moment for every read, so two answers are compared whole, their read times included.
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T12:00:00Z') });
  db = migratedDatabase();
  db.exec(`INSERT INTO users (id, uid, name, email, role, founder_id, is_active, kyc_status, subscription_tier, subscription_status, investor_tier, investor_subscription_status) VALUES
    (${PAID},'u-paid','Synthetic Paid','paid@example.test','investor',NULL,1,'approved','free','free','professional','active'),
    (${FREE},'u-free','Synthetic Free','free@example.test','investor',NULL,1,'approved','free','free','free','free'),
    (${FOUNDER},'u-fdr','Synthetic Founder','founder@example.test','founder',102,1,'not_started','free','free','free','free'),
    (${RECOVERED},'u-rec','Synthetic Recovered','recovered@example.test','investor',NULL,1,'approved','free','free','professional','active'),
    (${ADMIN},'u-adm','Synthetic Admin','admin@example.test','admin',NULL,1,'not_started','free','free','free','free'),
    (${DISABLED},'u-dis','Synthetic Disabled','disabled@example.test','investor',NULL,0,'approved','free','free','professional','active');
    INSERT INTO user_recovery_state (user_id, cooling_off_until) VALUES (${RECOVERED}, '2099-01-01 00:00:00');
    INSERT INTO projects (id, uid, name, sector, founder_id) VALUES (20,'p-syn','Synthetic venture','Synthetic sector',102);`);
  const deal = db.prepare(`INSERT INTO deals (id, uid, project_id, status, currency) VALUES (?, ?, 20, 'active', 'USD')`);
  const invite = db.prepare(`INSERT INTO deal_invitations (deal_id, investor_user_id, status) VALUES (?, ?, 'interested')`);
  for (let id = 201; id <= 208; id += 1) { deal.run(id, `deal-${id}`); invite.run(id, PAID); }
  env = { DB: d1Over(db), JWT_SECRET: SECRET, SCORING_HMAC_SECRET: `${SECRET}score`, ENVIRONMENT: 'development', TOKENS: memKV() };
  for (const id of [PAID, FREE, FOUNDER, RECOVERED, ADMIN, DISABLED]) {
    const row = db.prepare('SELECT email, role FROM users WHERE id = ?').get(id) as any;
    sessions[id] = await new SignJWT({ user_id: id, email: row.email, role: row.role })
      .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('30m').sign(new TextEncoder().encode(SECRET));
  }
  for (let id = 201; id <= 208; id += 1) {
    const added = await worker.fetch(new Request('https://unit.test/api/deals/flow', { method: 'POST',
      headers: { authorization: `Bearer ${sessions[PAID]}`, 'content-type': 'application/json' }, body: JSON.stringify({ deal_id: id }) }), { ...env, RATE_LIMITS: memKV() }, ctx);
    assert.equal(added.status, 201, await added.text());
  }
  const passed = await worker.fetch(new Request('https://unit.test/api/deals/flow/208/pass', { method: 'POST',
    headers: { authorization: `Bearer ${sessions[PAID]}`, 'content-type': 'application/json' }, body: JSON.stringify({ reason: PASS_REASONS[0] }) }), { ...env, RATE_LIMITS: memKV() }, ctx);
  assert.ok(passed.ok, await passed.text());
});
after(async () => { mock.timers.reset(); while (pending.length) await Promise.all(pending.splice(0)); db.close(); removeMigratedDatabases(); });

for (const [name, who] of [['a paid investor', PAID], ['a Free investor', FREE], ['a founder with no plan', FOUNDER], ['an account in its recovery cool-off', RECOVERED], ['an admin', ADMIN]] as const) {
  test(`${name}: every line is the single read's own answer`, async () => {
    const res = await ask(PATH, who);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /^application\/x-ndjson/);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    const got = await lines(res);
    assert.deepEqual(got.map((l) => l.source).sort(), Object.keys(SOURCES).sort());
    for (const { source, status, body } of got) {
      const own = await single(SOURCES[source], who);
      assert.equal(status, own.status, `${source}: ${JSON.stringify(own.body).slice(0, 200)}`);
      if (source !== 'deals' || status !== 200) { assert.deepEqual(still(body), still(own.body), source); continue; }
      assert.deepEqual(body.flow, own.body);
      const ids = own.body.items.filter((i: any) => i.stage !== 'passed').slice(0, 6).map((i: any) => i.deal_id);
      if (ids.length) assert.deepEqual(body.fit, (await single(`/api/deals/fit?ids=${ids.join(',')}`, who)).body);
      else assert.deepEqual(body.fit, { items: [] });
    }
  });
}

test('the fixture reaches each gate: the plan, the founder plan and the cool-off', async () => {
  const of = async (who: number) => Object.fromEntries((await lines(await ask(PATH, who))).map((l) => [l.source, l]));
  const paid = await of(PAID), free = await of(FREE), founder = await of(FOUNDER), recovered = await of(RECOVERED);
  assert.equal(paid.deals.status, 200);
  assert.equal(paid.deals.body.flow.items.length, 8);
  assert.equal(paid.deals.body.fit.items.length, 6, 'the first six live deals only');
  assert.equal(paid.deals.body.fit.items.some((i: any) => i.deal_id === 208), false, 'a passed deal is not read');
  assert.equal(free.deals.status, 402);
  assert.deepEqual([founder.portfolio.status, founder.fund.status], [402, 402]);
  assert.deepEqual([recovered.notices.status, recovered.booklet.status], [423, 423]);
  assert.equal(recovered.inbox.status, 200);
});

test('no session and a disabled account get the shared 401, and no line', async () => {
  for (const who of [undefined, DISABLED]) {
    const res = await ask(PATH, who);
    assert.equal(res.status, 401);
    assert.equal('source' in (await res.json() as any), false);
  }
});

/** The database, with statements that name `table` held until `gate` settles. */
const holding = (table: string, gate: Promise<unknown>) => {
  const wrap = (st: any): any => new Proxy(st, { get(t, k) {
    if (k === 'bind') return (...a: unknown[]) => wrap(t.bind(...a));
    if (k === 'all' || k === 'first' || k === 'raw' || k === 'run') return async (...a: unknown[]) => { await gate; return t[k](...a); };
    return typeof t[k] === 'function' ? t[k].bind(t) : t[k];
  } });
  return new Proxy(env.DB, { get(t, k) {
    if (k === 'prepare') return (sql: string) => { const st = t.prepare(sql); return new RegExp(`\\b${table}\\b`).test(sql) ? wrap(st) : st; };
    return typeof t[k] === 'function' ? t[k].bind(t) : t[k];
  } });
};

test('a slow source holds nobody: the others are written first', async () => {
  let release!: () => void;
  const gate = new Promise<void>((done) => { release = done; });
  const res = await ask(PATH, PAID, { DB: holding('deal_flow_entries', gate) });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let seen = '';
  while (seen.split('\n').length - 1 < 8) { const { value } = await reader.read(); seen += decoder.decode(value, { stream: true }); }
  assert.equal(/"source":"deals"/.test(seen), false, 'the deals are still waiting');
  release();
  for (;;) { const { value, done } = await reader.read(); if (done) break; seen += decoder.decode(value, { stream: true }); }
  assert.match(seen, /"source":"deals","status":200/);
});

test('one source failing is its own line, without the reason; the others answer', async () => {
  const failing = Promise.reject(new Error('synthetic private failure'));
  failing.catch(() => {}); // Refused before anything waits on it.
  const res = await ask(PATH, PAID, { DB: holding('deal_flow_entries', failing) });
  const got = await lines(res);
  const deals = got.find((l) => l.source === 'deals')!;
  assert.ok(deals.status >= 500, String(deals.status));
  assert.equal(JSON.stringify(got).includes('synthetic private failure'), false);
  assert.equal(got.find((l) => l.source === 'inbox')!.status, 200);
  assert.equal(got.length, 9);
});

test('a source whose store is down answers as its own route does then, whether that route catches or throws', async () => {
  const down = new Set<string>();
  for (const table of ['legal_obligations', 'notifications_inbox', 'portfolio_positions', 'fund_notices']) {
    const failing = Promise.reject(new Error('synthetic private failure'));
    failing.catch(() => {});
    const over = { DB: holding(table, failing) };
    for (const { source, status, body } of await lines(await ask(PATH, PAID, over))) {
      if (source === 'deals') continue;
      const own = await ask(SOURCES[source], PAID, over);
      assert.equal(status, own.status, `${source} with ${table} down`);
      assert.deepEqual(still(body), still(await own.json()), `${source} with ${table} down`);
      if (status >= 500) down.add(source);
    }
  }
  assert.deepEqual([...down].sort(), ['inbox', 'trust'], 'each table was really down');
});

test('the page and the Worker name the same calendar kinds and the same six deals', () => {
  const read = (p: string) => readFileSync(new URL(`../../frontend/src/pages/${p}`, import.meta.url), 'utf8');
  assert.equal(SOURCES.fund, '/api/funds/lp-portal?view=studio', 'the Studio view of the fund read, as api.js asks it');
  const kinds = decodeURIComponent(SOURCES.events.split('kinds=')[1]).split(',');
  const agenda = read('studio/studioAgenda.js');
  for (const kind of kinds) assert.ok(agenda.includes(`'${kind}'`), kind);
  assert.match(read('investor/investorHomeModel.js'), /export const FIT_SHOWN = 6;/);
});
