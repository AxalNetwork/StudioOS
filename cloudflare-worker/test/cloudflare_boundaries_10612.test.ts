/**
 * D10612 (#10612): the boundary matrix's first executable slice, the shortlist, across two ventures.
 * A founder who names another founder's venture gets no fund, no count, no file link and no billable work:
 * nothing is written to D1 and no KV, R2, vector, queue, AI or network call is made. The owner's own request is
 * the control that shows those calls would have been seen. Then the live model table: no task may fall back to a
 * model outside Workers AI unless the matrix names that path.
 *
 * Real SQLite through the real routes; every person, fund and venture is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/cloudflare_boundaries_10612.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import raise from '../src/routes/cycle_raise.ts';
import { MATCH_DEPS } from '../src/services/ai/matchRows.ts';
import { ROUTE } from '../src/services/aiRouter.ts';
import { MATRIX, modelProblems } from '../../scripts/lib/cloudflareBoundaries.mjs';
import { tableFromBaseline } from './_baseline.mjs';
import { d1Over } from './_d1_sqlite.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const at = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const BASELINE = at('cloudflare-worker/sql/schema_baseline.sql');
const mig = (n: string) => at(`cloudflare-worker/sql/migrations/${n}`);
const ddl = (n: string) => mig(n).split(/;\s*\n/).map((s) => s.replace(/^\s*--.*$/gm, '').trim())
  .filter((s) => /^CREATE\s+(TABLE|INDEX)/i.test(s)).map((s) => `${s};`).join('\n');

const A = { user: 1, project: 101 };
const B = { user: 2, project: 202 };
const FUND = 'Lanternfield Capital';

function fixture() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  for (const t of ['users', 'projects', 'activity_logs', 'raise_prospects', 'raise_rounds', 'investor_profiles', 'network_connections', 'pitch_deck_share_tokens', 'data_room_files', 'dd_requests']) db.exec(tableFromBaseline(BASELINE, t));
  db.exec(mig('463_raise_record_stores.sql'));
  db.exec(ddl('365_research_eurotech_fund_directory.sql'));
  db.exec(mig('202611270508_7744_research_fund_size_currency_and_kind.sql'));
  db.exec(mig('406_research_fund_sources.sql'));
  db.exec(mig('376_research_taxonomy.sql'));
  db.exec(ddl('229_research_market_directory.sql'));
  db.exec(mig('202611180052_7166_research_fund_directory_vehicles.sql').match(/CREATE TABLE IF NOT EXISTS research_fund_directory_uid_moves \(.*?\);/s)![0]);
  db.exec(mig('202611180053_7167_research_fund_vehicle_facts.sql'));
  db.exec(mig('202611191932_7743_research_fund_observations.sql'));
  db.exec(`CREATE TABLE IF NOT EXISTS user_company_links(user_id INTEGER, company_id INTEGER);
           CREATE TABLE IF NOT EXISTS company_profiles(id INTEGER PRIMARY KEY, archived_at TEXT);
    INSERT INTO users (id, role, founder_id, name, email, is_active, kyc_status) VALUES
      (1, 'founder', 11, 'Fixture Founder A', 'a@example.test', 1, 'approved'), (2, 'founder', 22, 'Fixture Founder B', 'b@example.test', 1, 'approved');
    INSERT INTO projects (id, uid, name, founder_id, company_id, sector) VALUES
      (101, 'p-101', 'Fixture Venture A', 11, 10, 'Fintech'), (202, 'p-202', 'Fixture Venture B', 22, 20, 'Fintech');
    INSERT INTO user_company_links VALUES (1, 10), (2, 20);
    INSERT INTO research_fund_sources (source_name,title,publisher,published_url,terms_status,evidence,verdict,verdict_reason,reviewed_on)
      VALUES ('Fixture Index','Fixture index','A publisher','https://list.example/fx','not found','e','cite only','r','2026-11-01');
    INSERT INTO research_fund_directory (uid, name, hq, sector_focus, eif_flag, eifo_flag, source_name, source_url, as_of, record_kind)
      VALUES ('lantern', '${FUND}', 'Lisbon', 'Fintech', 0, 0, 'Fixture Index', 'https://repo.example/fx.csv', '2026-11-01', 'vehicle');`);
  const calls: string[] = [];
  // Any use of a binding is recorded; the property read alone (a presence check) is not.
  const spy = (name: string) => new Proxy({}, { get: (_t, op) => (typeof op === 'symbol' || op === 'then' ? undefined : async () => { calls.push(`${name}.${String(op)}`); return null; }) });
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development', APP_URL: 'https://app.example.test' };
  for (const b of ['TOKENS', 'RATE_LIMITS', 'FILES', 'PUBLICATIONS', 'VECTORIZE', 'DECK_QUOTES', 'JOB_QUEUE', 'AGENT_QUEUE', 'AI']) env[b] = spy(b);
  const writes = () => Number((db.prepare('SELECT total_changes() AS n').get() as { n: number }).n);
  return { db, env, calls, writes };
}

const app = new Hono<any>();
app.route('/api/cycles/raise', raise);
app.onError((e, c) => (e instanceof Response ? e : c.json({ error: e.message }, 500)) as Response);

async function call(env: any, who: { user: number } | null, project: number, method: 'GET' | 'POST', path: string, body?: unknown) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (who) headers.Authorization = `Bearer ${await new SignJWT({ user_id: who.user, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
  const r = await app.request(`/api/cycles/raise/capital-relationships/${path}?project=${project}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env);
  return { status: r.status, text: await r.text() };
}

/** Runs `fn` with the network and the ranker's model calls recorded instead of made. */
async function watched<T>(calls: string[], fn: () => Promise<T>): Promise<T> {
  const [make, realFetch] = [MATCH_DEPS.make, globalThis.fetch];
  MATCH_DEPS.make = () => { calls.push('ranker'); return { embed: async () => [1, 0], rerank: async () => null, write: async () => null } as any; };
  globalThis.fetch = (async () => { calls.push('fetch'); throw new Error('no network in this test'); }) as typeof fetch;
  try { return await fn(); } finally { MATCH_DEPS.make = make; globalThis.fetch = realFetch; }
}

const REQUESTS: Array<['GET' | 'POST', string, unknown?]> = [['GET', 'match'], ['POST', 'match/rank', {}], ['POST', 'match/rank', { query: 'seed fintech' }]];

test('a request for another venture yields no fund, no count, no link, no write and no billable work', async () => {
  const { env, calls, writes } = fixture();
  const before = writes();
  await watched(calls, async () => {
    for (const [method, path, body] of REQUESTS) {
      const other = await call(env, B, A.project, method, path, body);
      assert.equal(other.status, 403, `${method} ${path}`);
      assert.ok(!other.text.includes(FUND), 'no fund is named');
      assert.ok(!/"(?:items|rows|total|count|candidates|url|steps)"/.test(other.text), `no list, count or link: ${other.text}`);
      assert.ok(!other.text.includes('Fixture Venture A'), 'the venture is not named');
      assert.equal((await call(env, B, 999, method, path, body)).status, 404, 'a venture that does not exist');
      assert.equal((await call(env, null, A.project, method, path, body)).status, 401, 'signed out');
    }
  });
  assert.deepEqual(calls, [], 'no binding, model or network call was made');
  assert.equal(writes(), before, 'nothing was written to D1');
});

test('the control: each founder reads and ranks on their own venture, and the same watch sees it', async () => {
  const { env, calls } = fixture();
  await watched(calls, async () => {
    for (const who of [A, B]) {
      const read = await call(env, who, who.project, 'GET', 'match');
      assert.equal(read.status, 200);
      assert.ok(read.text.includes(FUND), 'the directory is shared; the venture is what is private');
      assert.equal((await call(env, who, who.project, 'POST', 'match/rank', {})).status, 200);
    }
  });
  assert.equal(calls.filter((c) => c === 'ranker').length, 2);
});

test('no task falls back to a model outside Workers AI unless the matrix names the path', () => {
  const paths = JSON.parse(at(MATRIX)).ai.external_paths;
  assert.ok(Object.keys(ROUTE).length > 20, 'the live table was read');
  assert.deepEqual(modelProblems(ROUTE as any, paths), []);
  const [task] = Object.keys(ROUTE);
  const added = { ...ROUTE, [task]: { ...(ROUTE as any)[task], fallbackChain: ['openai/gpt-invented'] } };
  assert.equal(modelProblems(added as any, paths).length, 1, 'an external fallback nobody declared is refused');
});
