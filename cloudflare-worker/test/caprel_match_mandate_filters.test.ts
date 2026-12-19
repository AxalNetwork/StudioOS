/**
 * D10475 (#10475): Raise › Match's mandate filters through the Match route
 * (GET /api/cycles/raise/capital-relationships/match). The directory's
 * stage, invests_in and cheque filters (D7749) pass through; a fund's
 * headquarters never answers for where it invests; a cheque amount needs a
 * currency; worded and missing cheques are counted apart, never matched; and
 * a mandate filter over fund statements that cannot be read is a 503 with its
 * own code, while the same read without those filters still answers.
 *
 * Real SQLite through the real route: the directory (365 with 7744's
 * columns), 406's sources, 376's crosswalk, 229's markets and, when the store
 * is readable, 7166, 7167 and 7743, run whole. Statements are written with
 * D7743's own writer. Every fund, person and wording is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/caprel_match_mandate_filters.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import raise from '../src/routes/cycle_raise.ts';
import { MANDATE_UNAVAILABLE } from '../src/services/researchFundMandate.ts';
import { observationStatements, type ObservationInput } from '../src/services/researchFundObservations.ts';
import { tableFromBaseline } from './_baseline.mjs';
import { d1Over } from './_d1_sqlite.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const BASELINE = readFileSync(resolve(process.cwd(), 'cloudflare-worker/sql/schema_baseline.sql'), 'utf8');
const mig = (n: string) => readFileSync(resolve(process.cwd(), `cloudflare-worker/sql/migrations/${n}`), 'utf8');
const ddl = (n: string) => mig(n).split(/;\s*\n/).map((s) => s.replace(/^\s*--.*$/gm, '').trim())
  .filter((s) => /^CREATE\s+(TABLE|INDEX)/i.test(s)).map((s) => `${s};`).join('\n');

const P = 101;
const FOUNDER = 1;
const CITE = 'Fixture Fund Index';

// Three funds headquartered in Germany, and one in France that invests in Germany.
const ROWS = [
  { uid: 'elsewhere', name: 'Elsewhere Partners', hq: 'Paris' }, // HQ France; invests in Germany, seed, USD 250k–1m
  { uid: 'homebody', name: 'Homebody Capital', hq: 'Berlin' }, // HQ Germany; invests in France, seed, USD 250k–1m
  { uid: 'worded', name: 'Worded Ventures', hq: 'Berlin' }, // invests in Germany, seed, a cheque in words
  { uid: 'silent', name: 'Silent Fund', hq: 'Berlin' }, // invests in Germany, seed, no cheque statement
  { uid: 'euro', name: 'Euro Cheque Fund', hq: 'Munich' }, // invests in Germany, seed, EUR 250k–1m
];

const S = (fund_uid: string, fact: ObservationInput['fact'], wording: string): Partial<ObservationInput> =>
  ({ fund_uid, fact, wording, source_name: CITE, source_record_ref: `${fund_uid}-${fact}` });

const STATEMENTS: Partial<ObservationInput>[] = [
  S('elsewhere', 'investment_stage', 'Seed'), S('elsewhere', 'investment_geography', 'Germany'), S('elsewhere', 'initial_cheque', 'USD 250k - 1m'),
  S('homebody', 'investment_stage', 'Seed'), S('homebody', 'investment_geography', 'France'), S('homebody', 'initial_cheque', 'USD 250k - 1m'),
  S('worded', 'investment_stage', 'Seed'), S('worded', 'investment_geography', 'Germany'), S('worded', 'initial_cheque', 'Flexible, depending on the round'),
  S('silent', 'investment_stage', 'Seed'), S('silent', 'investment_geography', 'Germany'),
  S('euro', 'investment_stage', 'Seed'), S('euro', 'investment_geography', 'Germany'), S('euro', 'initial_cheque', 'EUR 250k - 1m'),
];

async function fixture({ store = true } = {}) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  for (const t of ['users', 'projects', 'activity_logs', 'raise_prospects', 'raise_rounds', 'investor_profiles', 'network_connections', 'pitch_deck_share_tokens', 'data_room_files', 'dd_requests']) db.exec(tableFromBaseline(BASELINE, t));
  db.exec(mig('463_raise_record_stores.sql'));
  db.exec(ddl('365_research_eurotech_fund_directory.sql'));
  db.exec(mig('202611270508_7744_research_fund_size_currency_and_kind.sql'));
  db.exec(mig('406_research_fund_sources.sql'));
  db.exec(mig('376_research_taxonomy.sql'));
  db.exec(ddl('229_research_market_directory.sql'));
  if (store) {
    db.exec(mig('202611180052_7166_research_fund_directory_vehicles.sql').match(/CREATE TABLE IF NOT EXISTS research_fund_directory_uid_moves \(.*?\);/s)![0]);
    db.exec(mig('202611180053_7167_research_fund_vehicle_facts.sql'));
    db.exec(mig('202611191932_7743_research_fund_observations.sql'));
  }
  db.exec(`CREATE TABLE IF NOT EXISTS user_company_links(user_id INTEGER, company_id INTEGER);
           CREATE TABLE IF NOT EXISTS company_profiles(id INTEGER PRIMARY KEY, archived_at TEXT);
    INSERT INTO users (id, role, founder_id, name, email, is_active, kyc_status) VALUES (1, 'founder', 11, 'Fixture Founder', 'founder@example.test', 1, 'approved');
    INSERT INTO projects (id, uid, name, founder_id, company_id, sector) VALUES (101, 'p-101', 'Fixture Co', 11, 10, 'Fintech');
    INSERT INTO user_company_links VALUES (1, 10);
    INSERT INTO research_fund_sources (source_name,title,publisher,published_url,terms_status,terms_quote,evidence_url,evidence,verdict,verdict_reason,reviewed_on)
      VALUES ('${CITE}','Fixture index','A publisher','https://list.example/fx','not found',NULL,NULL,'e','cite only','r','2026-11-01');`);
  const ins = db.prepare(`INSERT INTO research_fund_directory (uid, name, hq, sector_focus, eif_flag, eifo_flag, source_name, source_url, as_of, record_kind)
    VALUES (?, ?, ?, 'Fintech', 0, 0, ?, 'https://repo.example/fx.csv', '2026-11-01', 'vehicle')`);
  for (const r of ROWS) ins.run(r.uid, r.name, r.hq, CITE);
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development', APP_URL: 'https://app.example.test' };
  if (store) {
    const w = observationStatements(env.DB, STATEMENTS.map((s) => ({ imported_on: '2026-11-19', method: 'rule', source_url: 'https://list.example/row', ...s }) as ObservationInput));
    await env.DB.batch(w.statements);
  }
  return { db, env };
}

const app = (() => {
  const a = new Hono<any>();
  a.route('/api/cycles/raise', raise);
  a.onError((e, c) => c.json({ error: e.message }, 500));
  return a;
})();

async function match(env: any, qs = '') {
  const token = await new SignJWT({ user_id: FOUNDER, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
  const r = await app.request(`/api/cycles/raise/capital-relationships/match?project=${P}${qs}`, { headers: { Authorization: `Bearer ${token}`, 'X-Company-Id': '10' } }, env);
  const text = await r.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, body };
}
const uids = (b: any) => (b.items as any[]).map((f) => f.uid).sort();

test('invests_in, stage and cheque narrow Match; a fund based elsewhere that invests in the country is found with the headquarters filter off', async () => {
  const { env } = await fixture();
  const all = await match(env);
  assert.equal(all.status, 200);
  assert.equal(all.body.mandate_status, 'ok');
  assert.deepEqual(uids(all.body), ['elsewhere', 'euro', 'homebody', 'silent', 'worded']);

  const de = await match(env, '&invests_in=DE');
  assert.equal(de.status, 200);
  // Elsewhere Partners is headquartered in Paris and invests in Germany; Homebody is in Berlin and invests in France.
  assert.ok(uids(de.body).includes('elsewhere'), 'a fund based elsewhere that invests in Germany is a match');
  assert.ok(!uids(de.body).includes('homebody'), 'a German headquarters is not where a fund invests');
  assert.equal(de.body.invests_in, 'DE');

  const all3 = await match(env, '&invests_in=DE&stage=seed&cheque=500000&cheque_currency=USD');
  assert.equal(all3.status, 200);
  assert.deepEqual(uids(all3.body), ['elsewhere']);
  const row = all3.body.items[0];
  assert.equal(row.hq, 'Paris', 'the headquarters stays the headquarters');
  assert.deepEqual(row.mandate.geography.terms.countries, ['DE']);
  assert.deepEqual(row.mandate.stage.terms, ['seed']);
  assert.equal(row.mandate.cheque.status, 'comparable');
  assert.equal(all3.body.stage, 'seed');
  assert.equal(all3.body.cheque, 500000);
  assert.equal(all3.body.cheque_currency, 'USD');
  // A stage nobody states narrows to nothing; it is not ignored.
  assert.deepEqual(uids((await match(env, '&stage=series_b')).body), []);
});

test('worded and missing cheques are counted apart and are never in the matches', async () => {
  const { env } = await fixture();
  const r = await match(env, '&invests_in=DE&cheque=500000&cheque_currency=USD');
  assert.equal(r.status, 200);
  assert.deepEqual(uids(r.body), ['elsewhere']);
  const cheque = r.body.facets.cheque;
  assert.equal(cheque.worded, 1, 'Worded Ventures states its cheque in words');
  assert.equal(cheque.none, 1, 'Silent Fund states no cheque');
  // Not comparable in USD: the worded row and the EUR-only row (a row with no cheque at all is `none`).
  assert.equal(r.body.facets.cheque_not_comparable, 2);
  // They can be listed on their own.
  assert.deepEqual(uids((await match(env, '&invests_in=DE&cheque=worded')).body), ['worded']);
  assert.deepEqual(uids((await match(env, '&invests_in=DE&cheque=none')).body), ['silent']);
  // Amounts are never compared across currencies.
  assert.deepEqual(uids((await match(env, '&invests_in=DE&cheque=500000&cheque_currency=EUR')).body), ['euro']);
});

test('a cheque without a currency is a 400 naming the field; malformed mandate values are refused', async () => {
  const { env } = await fixture();
  const r = await match(env, '&cheque=500000');
  assert.equal(r.status, 400);
  assert.equal(r.body.field, 'cheque_currency');
  assert.match(r.body.detail, /cheque_currency/);
  for (const [qs, field] of [['&stage=round_z', 'stage'], ['&invests_in=Atlantis', 'invests_in'], ['&cheque=lots', 'cheque'],
    ['&cheque=500000&cheque_currency=US', 'cheque_currency'], ['&cheque_currency=USD', 'cheque_currency']] as const) {
    const bad = await match(env, qs);
    assert.equal(bad.status, 400, qs);
    assert.equal(bad.body.field, field, qs);
  }
});

test('with the statements unreadable, a mandate filter is a 503 mandate_unavailable, and the read without them still answers', async () => {
  const { env } = await fixture({ store: false });
  const plain = await match(env, '&hq_country=DE');
  assert.equal(plain.status, 200);
  assert.equal(plain.body.mandate_status, 'unavailable');
  assert.ok(plain.body.items.every((i: any) => i.mandate.status === 'unavailable'));
  for (const qs of ['&stage=seed', '&invests_in=DE', '&cheque=500000&cheque_currency=USD', '&cheque=worded']) {
    const r = await match(env, qs);
    assert.equal(r.status, 503, qs);
    assert.equal(r.body.error, 'mandate_unavailable', qs);
    assert.equal(r.body.message, MANDATE_UNAVAILABLE, qs);
    assert.equal(r.body.detail, MANDATE_UNAVAILABLE, qs);
  }
  // A malformed value is still the field's 400, not the 503.
  assert.equal((await match(env, '&cheque=500000')).status, 400);
});
