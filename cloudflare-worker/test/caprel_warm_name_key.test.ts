/**
 * #10426 (D10426) — the warm-path filter keys fund names exactly as the row does.
 *
 * WHAT IS PINNED, on Raise › Capital relationships › Match:
 *   - a fund whose name begins with an accented capital (Écluse Partners) and a
 *     fund whose name has two inner spaces (Harbor  Bridge Fund), each matched
 *     by a contact's recorded company, both stay listed with `warm=1` and both
 *     rows carry the warm path; `total` equals the rows. On main the SQL filter's
 *     `LOWER(TRIM(name))` lost both;
 *   - a fund with no contact is absent under `warm=1`;
 *   - two funds whose names differ only by an accent are not merged (D10426
 *     does not fold accents): a contact at "Evora Capital" is a warm path to
 *     Evora Capital only, not to Évora Capital;
 *   - paging with `warm=1` returns every warm fund once;
 *   - the served sentence is "may work there" and `warm_basis` says "a possible
 *     contact".
 * Synthetic funds and contacts only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/caprel_warm_name_key.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import raise from '../src/routes/cycle_raise.ts';
import { tableFromBaseline } from './_baseline.mjs';
import { d1Over } from './_d1_sqlite.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const BASELINE = readFileSync(resolve(process.cwd(), 'cloudflare-worker/sql/schema_baseline.sql'), 'utf8');
const mig = (n: string) => readFileSync(resolve(process.cwd(), `cloudflare-worker/sql/migrations/${n}`), 'utf8');
const ddl = (n: string) => mig(n).split(/;\s*\n/).map((s) => s.replace(/^\s*--.*$/gm, '').trim())
  .filter((s) => /^CREATE\s+(TABLE|INDEX)/i.test(s)).map((s) => `${s};`).join('\n');

const P = 101; // the venture (202 is another venture, seeded inline)
const FOUNDER = 1;
const OTHER_FOUNDER = 2;
const ADMIN = 30;

function schema(db: DatabaseSync) {
  for (const t of ['users', 'projects', 'activity_logs', 'raise_prospects', 'raise_rounds', 'raise_closes', 'raise_pro_rata', 'deals', 'commitments',
    'investor_profiles', 'network_connections', 'pitch_deck_share_tokens', 'data_room_files', 'dd_requests', 'calendar_events']) {
    db.exec(tableFromBaseline(BASELINE, t));
  }
  db.exec(mig('436_round_calls.sql'));
  db.exec(mig('463_raise_record_stores.sql'));
  db.exec(mig('599_deal_currency.sql'));
  db.exec(mig('311_revenue_entries.sql'));
  const personal = mig('477_mercury_personal.sql');
  const start = personal.indexOf('CREATE TABLE IF NOT EXISTS mercury_personal_matches');
  db.exec(personal.slice(start, personal.indexOf('\n', personal.indexOf('CREATE UNIQUE INDEX IF NOT EXISTS uq_mercury_personal_match_target'))));
  db.exec(mig('490_mercury_raise_receipts.sql'));
  // The fund directory (D535, D597) and the crosswalk (#1080).
  db.exec(ddl('365_research_eurotech_fund_directory.sql'));
  // D7744: each row's own size currency and record kind (migration 202611270508_7744), stamped for the listed lists.
  db.exec(readFileSync(new URL('../sql/migrations/202611270508_7744_research_fund_size_currency_and_kind.sql', import.meta.url), 'utf8'));
  db.exec(mig('406_research_fund_sources.sql'));
  db.exec(mig('376_research_taxonomy.sql'));
  db.exec(ddl('229_research_market_directory.sql'));
  db.exec(`CREATE TABLE IF NOT EXISTS integrations(id INTEGER PRIMARY KEY, uid TEXT, user_id INTEGER, provider_key TEXT, status TEXT DEFAULT 'active', auth_type TEXT, credentials_enc TEXT);
           CREATE TABLE IF NOT EXISTS user_company_links(user_id INTEGER, company_id INTEGER);
           CREATE TABLE IF NOT EXISTS company_profiles(id INTEGER PRIMARY KEY, archived_at TEXT);`);
}

function fixture(o: { before607?: (db: DatabaseSync) => void } = {}) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  schema(db);
  o.before607?.(db);
  db.exec(mig('607_raise_money_cents.sql'));
  db.exec(`
    INSERT INTO users (id, role, founder_id, name, email, is_active, kyc_status) VALUES
      (1, 'founder', 11, 'Fixture Founder', 'founder@example.test', 1, 'approved'),
      (2, 'founder', 22, 'Fixture Other', 'other@example.test', 1, 'approved'),
      (30, 'admin', NULL, 'Fixture Admin', 'admin@example.test', 1, 'approved'),
      (61, 'investor', NULL, 'Fixture Bluefern Partner', 'bluefern@example.test', 1, 'approved'),
      (62, 'investor', NULL, 'Fixture Fund L Partner', 'fundl@example.test', 1, 'approved'),
      (63, 'investor', NULL, 'Fixture Sixty-Three', 'sixty3@example.test', 1, 'approved'),
      (64, 'investor', NULL, 'Fixture Euro', 'euro@example.test', 1, 'approved'),
      (65, 'investor', NULL, 'Fixture Angel A', 'anglea@example.test', 1, 'approved'),
      (71, 'investor', NULL, 'Fixture Fits Privately', 'fits@example.test', 1, 'approved'),
      (72, 'investor', NULL, 'Fixture Unverified', 'pending@example.test', 1, 'pending'),
      (73, 'investor', NULL, 'Fixture Fintech Only', 'fintech@example.test', 1, 'approved'),
      (74, 'investor', NULL, 'Fixture Anti Thesis', 'anti@example.test', 1, 'approved');
    INSERT INTO projects (id, uid, name, founder_id, company_id, sector) VALUES
      (101, 'p-101', 'Fixture AI Co', 11, 10, 'artificial intelligence'), (202, 'p-202', 'Fixture Other Co', 22, 20, 'Fintech');
    INSERT INTO user_company_links VALUES (1, 10), (2, 20);
  `);
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development', APP_URL: 'https://app.example.test' };
  return { db, env };
}

/** The commitments world for venture 101, and one row for venture 202. */

const app = (() => {
  const a = new Hono<any>();
  a.route('/api/cycles/raise', raise);
  a.onError((e, c) => c.json({ error: e.message }, e.message === 'Unauthorized' ? 401 : 500));
  return a;
})();

async function call(env: any, path: string, who: number | null = FOUNDER, company?: string) {
  const headers: Record<string, string> = { 'X-Company-Id': company ?? (who === OTHER_FOUNDER ? '20' : '10') };
  if (who != null) {
    const role = who === ADMIN ? 'admin' : 'founder';
    headers.Authorization = 'Bearer ' + await new SignJWT({ user_id: who, role }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  }
  const r = await app.request(path, { headers }, env);
  const text = await r.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { body = null; }
  return { status: r.status, body, text };
}

import { fundNameKey } from '../src/services/researchFundDirectory.ts';

function seed(db: DatabaseSync) {
  const ins = db.prepare(`INSERT INTO research_fund_directory (uid, name, hq, fund_size_cents, fund_year, sector_focus, notable_lps, eif_flag, eifo_flag, source_name, source_url, as_of)
    VALUES (?, ?, 'Berlin', NULL, NULL, 'Generalist', NULL, 0, 0, 'EuroTech VC Funds (public spreadsheet)', 'https://example.org/sheet', '2026-10-04')`);
  ins.run('ecl', 'Écluse Partners');
  ins.run('hbf', 'Harbor  Bridge Fund');
  ins.run('evo-plain', 'Evora Capital');
  ins.run('evo-acc', 'Évora Capital');
  ins.run('cold', 'Cold Start Ventures');
  ins.run('kite', 'Kite Ventures');
  db.exec(`
    INSERT INTO network_connections (user_id, name, title, company) VALUES
      (1, 'Fixture Ana', 'Partner', 'écluse partners'),
      (1, 'Fixture Ben', NULL, '  harbor bridge   fund '),
      (1, 'Fixture Cy', 'Associate', 'Evora Capital'),
      (1, 'Fixture Dee', 'Principal', 'Kite Ventures'),
      (2, 'Fixture Theirs', 'Partner', 'Cold Start Ventures');
  `);
}
const match = (env: any, qs = '') => call(env, `/api/cycles/raise/capital-relationships/match?project=${P}${qs}`);
const uids = (b: any) => (b.items as any[]).map((f) => f.uid).sort();

test('#10426 an accented capital and a doubled inner space survive the warm filter, with their warm paths', async () => {
  const { db, env } = fixture();
  seed(db);
  const r = await match(env, '&warm=1');
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(uids(r.body), ['ecl', 'evo-plain', 'hbf', 'kite']);
  assert.equal(r.body.total, r.body.items.length, 'total counts exactly the rows the filter returns');
  const f = new Map((r.body.items as any[]).map((x) => [x.uid, x]));
  assert.deepEqual(f.get('ecl').warm_paths, [{ name: 'Fixture Ana', title: 'Partner', sentence: 'Fixture Ana may work there' }]);
  assert.deepEqual(f.get('hbf').warm_paths, [{ name: 'Fixture Ben', title: null, sentence: 'Fixture Ben may work there' }]);
});

test('#10426 no contact, no listing; accents are not folded; another member\'s network is not read', async () => {
  const { db, env } = fixture();
  seed(db);
  const all = await match(env);
  const f = new Map((all.body.items as any[]).map((x) => [x.uid, x]));
  assert.deepEqual(f.get('evo-acc').warm_paths, [], 'Évora Capital is not Evora Capital');
  assert.equal(f.get('evo-plain').warm_paths.length, 1);
  assert.deepEqual(f.get('cold').warm_paths, [], 'another member\'s contact never warms a fund');
  const warm = await match(env, '&warm=1');
  assert.ok(!uids(warm.body).includes('cold'));
  assert.ok(!uids(warm.body).includes('evo-acc'));
});

test('#10426 paging with warm=1 returns every warm fund once', async () => {
  const { db, env } = fixture();
  seed(db);
  const seen: string[] = [];
  let total = -1;
  for (let offset = 0; offset < 8; offset += 2) {
    const r = await match(env, `&warm=1&limit=2&offset=${offset}`);
    assert.equal(r.status, 200, r.text);
    total = r.body.total;
    seen.push(...(r.body.items as any[]).map((x) => x.uid));
  }
  assert.equal(total, 4);
  assert.deepEqual([...seen].sort(), ['ecl', 'evo-plain', 'hbf', 'kite']);
  assert.equal(new Set(seen).size, seen.length, 'no fund twice');
});

test('#10426 the served wording says a possible contact, not a confirmed relationship', async () => {
  const { db, env } = fixture();
  seed(db);
  const r = await match(env, '&warm=1');
  assert.match(r.body.warm_basis, /possible contact/);
  assert.match(r.body.warm_basis, /does not confirm/);
  for (const f of r.body.items) for (const w of f.warm_paths) assert.match(w.sentence, / may work there$/);
});

test('#10426 fundNameKey: case and spacing fold, accents, punctuation and suffixes do not', () => {
  assert.equal(fundNameKey('  ÉCLUSE   Partners '), fundNameKey('écluse partners'));
  assert.equal(fundNameKey('E\u0301cluse Partners'), fundNameKey('Écluse Partners'), 'a combining accent is the same letter (NFC)');
  assert.equal(fundNameKey('Harbor\u00a0Bridge\tFund'), 'harbor bridge fund');
  assert.notEqual(fundNameKey('Évora Capital'), fundNameKey('Evora Capital'));
  assert.notEqual(fundNameKey('Kite Ventures'), fundNameKey('Kite Ventures LLC'));
  assert.notEqual(fundNameKey('Kite-Ventures'), fundNameKey('Kite Ventures'));
  assert.equal(fundNameKey(null), '');
});
