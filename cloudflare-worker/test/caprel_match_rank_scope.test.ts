/**
 * D10481 part 2 (#10481): what Match's Rank by fit ranks.
 * POST /api/cycles/raise/capital-relationships/match/rank takes the member's
 * shortlist (`uids`) or ranks the page, `dry_run` answers the count and starts
 * no run, and each fund's text carries its cheque range and a warm-path count.
 *
 * Real SQLite through the real route and the real directory read; the models
 * are the `MATCH_DEPS` seam. Every fund, person and wording is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/caprel_match_rank_scope.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import raise from '../src/routes/cycle_raise.ts';
import { MATCH_DEPS, defaultMatchDeps, type MatchDeps } from '../src/services/ai/matchRows.ts';
import { SHORTLIST_MAX, chequeRangeText } from '../src/services/matchRankScope.ts';
import { observationStatements, type ObservationInput } from '../src/services/researchFundObservations.ts';
import { tableFromBaseline } from './_baseline.mjs';
import { d1Over } from './_d1_sqlite.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const read = (p: string) => readFileSync(resolve(process.cwd(), 'cloudflare-worker/sql', p), 'utf8');
const BASELINE = read('schema_baseline.sql');
const mig = (n: string) => read(`migrations/${n}`);
const ddl = (n: string) => mig(n).split(/;\s*\n/).map((s) => s.replace(/^\s*--.*$/gm, '').trim())
  .filter((s) => /^CREATE\s+(TABLE|INDEX)/i.test(s)).map((s) => `${s};`).join('\n');
const CITE = 'Fixture Fund Index';

// Thirty funds by name; with 25 to a page, `f29` and `f30` are on page two. `gone` is not served.
const FUNDS = Array.from({ length: 30 }, (_, i) => ({ uid: `f${String(i + 1).padStart(2, '0')}`, name: `Fund ${String(i + 1).padStart(2, '0')}` }));
const S = (fund_uid: string, wording: string): ObservationInput =>
  ({ fund_uid, fact: 'initial_cheque', wording, source_name: CITE, source_record_ref: `${fund_uid}-cheque`, imported_on: '2026-11-19', method: 'rule', source_url: 'https://list.example/row' }) as ObservationInput;

async function fixture() {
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
  db.exec(ddl('465_ai_rail_preferences.sql'));
  db.exec(`CREATE TABLE IF NOT EXISTS user_company_links(user_id INTEGER, company_id INTEGER);
           CREATE TABLE IF NOT EXISTS company_profiles(id INTEGER PRIMARY KEY, archived_at TEXT);
    INSERT INTO users (id, role, founder_id, name, email, is_active, kyc_status) VALUES (1, 'founder', 11, 'Fixture Founder', 'founder@example.test', 1, 'approved');
    INSERT INTO projects (id, uid, name, founder_id, company_id, sector) VALUES (101, 'p-101', 'Fixture Co', 11, 10, 'Fintech');
    INSERT INTO user_company_links VALUES (1, 10);
    INSERT INTO network_connections (user_id, name, title, company) VALUES (1, 'Wilhelmina Quill', 'Partner', 'Fund 30'), (2, 'Someone Else', NULL, 'Fund 29');
    INSERT INTO research_fund_sources (source_name,title,publisher,published_url,terms_status,terms_quote,evidence_url,evidence,verdict,verdict_reason,reviewed_on)
      VALUES ('${CITE}','Fixture index','A publisher','https://list.example/fx','not found',NULL,NULL,'e','cite only','r','2026-11-01');`);
  const ins = db.prepare(`INSERT INTO research_fund_directory (uid, name, hq, sector_focus, eif_flag, eifo_flag, source_name, source_url, as_of, record_kind)
    VALUES (?, ?, 'Lisbon', ?, 0, 0, ?, 'https://repo.example/fx.csv', '2026-11-01', 'vehicle')`);
  for (const f of FUNDS) ins.run(f.uid, f.name, f.uid === 'f30' ? 'Fintech' : 'Agriculture', CITE);
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development', APP_URL: 'https://app.example.test' };
  await env.DB.batch(observationStatements(env.DB, [S('f30', 'EUR 250k - 1m'), S('f29', 'Flexible, depending on the round')]).statements);
  return { db, env };
}

const app = new Hono<any>();
app.route('/api/cycles/raise', raise);
app.onError((e, c) => c.json({ error: e.message }, 500));

async function rank(env: any, body: unknown, qs = '&limit=25&offset=0') {
  const token = await new SignJWT({ user_id: 1, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const r = await app.request(`/api/cycles/raise/capital-relationships/match/rank?project=101${qs}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-Company-Id': '10', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }, env);
  return { status: r.status, body: await r.json() as any };
}

/** Counts every call a press would be charged for. */
async function withModels(fn: (seen: { runs: number; texts: string[] }) => Promise<void>) {
  const seen = { runs: 0, texts: [] as string[] };
  MATCH_DEPS.make = (): MatchDeps => ({
    async embed() { seen.runs += 1; return [1, 1]; },
    async rerank(_q, ctx) { seen.runs += 1; seen.texts = ctx; return ctx.map((_, i) => ({ index: i, score: 1 - i / 100 })); },
    async write(prompt, rows) { seen.runs += 1; seen.texts = [...seen.texts, prompt]; return Array.from({ length: rows }, (_, i) => `${i + 1}. Line ${i + 1}.`).join('\n'); },
  });
  try { await fn(seen); } finally { MATCH_DEPS.make = defaultMatchDeps; }
}

test('a shortlist ranks a fund from page two, whatever page and filters the member is on; the page alone never reaches it', async () => {
  const { env } = await fixture();
  await withModels(async () => {
    const page = await rank(env, {});
    assert.equal(page.status, 200, JSON.stringify(page.body));
    assert.ok(!page.body.rows.some((r: any) => r.uid === 'f30'));
    assert.deepEqual([page.body.scope, page.body.candidates, page.body.top], ['page', 25, 10]);
    // The filters on screen would exclude f30; its tick still counts.
    const short = await rank(env, { uids: ['f30'] }, '&fit=outside&q=Fund%2001&limit=25&offset=0');
    assert.equal(short.status, 200, JSON.stringify(short.body));
    assert.deepEqual(short.body.rows, [{ uid: 'f30', position: 1, line: 'Line 1.' }]);
    assert.deepEqual([short.body.scope, short.body.candidates, short.body.top], ['shortlist', 1, 1]);
  });
});

test('dry_run answers the scope and count of the same funds and starts no run', async () => {
  const { env } = await fixture();
  await withModels(async (seen) => {
    const page = await rank(env, { dry_run: true });
    assert.deepEqual([page.status, page.body], [200, { scope: 'page', candidates: 25, top: 10 }]);
    const two = await rank(env, { dry_run: true }, '&limit=25&offset=25');
    assert.deepEqual(two.body, { scope: 'page', candidates: 5, top: 5 });
    const short = await rank(env, { dry_run: true, uids: ['f01', 'f30', 'f01'] });
    assert.deepEqual(short.body, { scope: 'shortlist', candidates: 2, top: 2 }, 'a repeated id counts once');
    const bad = await rank(env, { dry_run: 'false', uids: ['f01'] });
    assert.deepEqual([bad.status, bad.body.field], [400, 'dry_run'], 'an unclear flag is never read as a run');
    assert.equal(seen.runs, 0);
  });
});

test('an unknown or unserved fund is a 400 naming uids and the fund, and nothing runs', async () => {
  const { db, env } = await fixture();
  db.exec("INSERT INTO research_fund_directory (uid, name, sector_focus, eif_flag, eifo_flag, source_name, source_url, as_of) VALUES ('hidden', 'Hidden Fund', 'Fintech', 0, 0, 'Unreviewed list', 'https://x.example', '2026-11-01')");
  await withModels(async (seen) => {
    for (const dry_run of [true, false]) {
      const r = await rank(env, { uids: ['f01', 'nobody', 'hidden'], dry_run });
      assert.deepEqual([r.status, r.body.field, r.body.uids], [400, 'uids', ['nobody', 'hidden']]);
      assert.match(r.body.detail, /nothing was charged/);
    }
    assert.equal(seen.runs, 0);
  });
});

test('the list is bounded, and an empty or malformed one is a 400, never a run over the page', async () => {
  const { env } = await fixture();
  await withModels(async (seen) => {
    const over = await rank(env, { uids: FUNDS.slice(0, SHORTLIST_MAX + 1).map((f) => f.uid) });
    assert.deepEqual([over.status, over.body.field], [400, 'uids']);
    assert.match(over.body.detail, /up to 25 funds/);
    for (const uids of [[], 'f01', [1], [''], {}]) {
      const r = await rank(env, { uids });
      assert.deepEqual([r.status, r.body.field], [400, 'uids'], JSON.stringify(uids));
    }
    assert.equal(seen.runs, 0);
    // Repeats are dropped before the cap is applied.
    const full = await rank(env, { dry_run: true, uids: [...FUNDS.slice(0, SHORTLIST_MAX).map((f) => f.uid), 'f01'] });
    assert.deepEqual(full.body, { scope: 'shortlist', candidates: 25, top: 10 });
  });
});

test('each fund is ranked on its cheque range with its currency and a warm-path count, never a contact\'s name', async () => {
  const { env } = await fixture();
  await withModels(async (seen) => {
    assert.equal((await rank(env, { uids: ['f01', 'f29', 'f30'] })).status, 200);
    const of = (name: string) => seen.texts.find((t) => t.startsWith(name))!;
    assert.match(of('Fund 30'), /Based in Lisbon.*Cheque range EUR 250,000 to EUR 1,000,000.*Warm paths: 1/);
    assert.match(of('Fund 29'), /Cheque range not recorded.*in words only.*Warm paths: 0/, 'another member\'s contact is not the caller\'s warm path');
    assert.match(of('Fund 01'), /Cheque range not recorded\. Warm paths: 0/);
    assert.doesNotMatch(seen.texts.join('\n'), /Wilhelmina|Quill|Partner|Someone Else/);
  });
  assert.match(chequeRangeText({ status: 'unavailable' }), /^Cheque range unavailable/, 'an unreadable store is not "not recorded"');
  const one = (s: object) => chequeRangeText({ status: 'ok', cheque: { statements: [{ comparable: true, currency: 'USD', min_cents: null, max_cents: null, ...s }] } });
  assert.equal(one({ min_cents: 10_000_00 }), 'Cheque range from USD 10,000');
  assert.equal(one({ max_cents: 10_000_00 }), 'Cheque range up to USD 10,000');
});

test('Eadwyn switched off on the page: the count is refused in the switch\'s words', async () => {
  const { db, env } = await fixture();
  db.exec("INSERT INTO ai_rail_preferences (uid, user_id, section, task, mode) VALUES ('pref-1', 1, 'founder · raise · capital relationships', '', 'manual')");
  await withModels(async (seen) => {
    const r = await rank(env, { dry_run: true, uids: ['f01'] });
    assert.deepEqual([r.status, r.body.error], [403, 'assist_off']);
    assert.equal(seen.runs, 0);
  });
});
