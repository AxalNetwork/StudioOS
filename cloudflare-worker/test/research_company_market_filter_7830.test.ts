/**
 * #7830, the acceptance test ahead of the build: the Companies list filtered by tracked market and mapping state, the
 * profile, and the stored summary (#7829) answer alike for every record. Each case is `todo` while `parseCompanyQuery`
 * does not read `tracked_market`, and binds by itself once it does. Synthetic companies on the migrated schema; every
 * mapping is written by the recompute of #7821.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_company_market_filter_7830.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { CompanyQueryError, getCompany, listCompanies, parseCompanyQuery } from '../src/services/researchCompanyDirectory.ts';
import { readCompanySummary } from '../src/services/researchCompanySummary.ts';
import { readCompanyClassification, recomputeCompanyClassifications, writeCompanySectorOverride } from '../src/services/researchCompanyClassification.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { REGISTER_COMPANIES, REGISTER_MARKET, seedRegisterFixtures } from './_research_register_fixture.ts';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

after(removeMigratedDatabases);
const BUILT = 'tracked_market' in parseCompanyQuery(() => undefined);
const todo = BUILT ? false : '#7830 is not built: the list takes no tracked_market or mapping_state';
const STATES = ['mapped', 'outside_tracked_markets', 'not_yet_considered', 'no_label', 'pinned_unmapped_by_hand', 'needs_recompute'] as const;
const EMPTY_MARKET = 'synthetic-empty-market';

/** Four register companies, one held; one whose label holds the letters "ai" and one with neither a label nor a code. */
function fixture() {
  const db = migratedDatabase();
  db.exec('PRAGMA foreign_keys=ON');
  seedRegisterFixtures(db);
  const market = db.prepare(`INSERT OR IGNORE INTO research_market_directory (slug, name, company_count, source_name, source_boundary, as_of)
    VALUES (?, ?, 0, 'Synthetic', 'Synthetic only', '2026-12-03')`);
  market.run(EMPTY_MARKET, 'Synthetic empty market'); market.run('ai', 'Artificial intelligence');
  market.run('synthetic-register', 'Synthetic register, whose slug is the start of another');
  const company = db.prepare(`INSERT INTO research_company_directory (uid, name, website, country, sector, as_of, source_name, source_url)
    VALUES (?, ?, '', 'Norway', ?, '2026-12-01', 'Synthetic register', 'https://example.invalid/r')`);
  db.exec("INSERT INTO users (id, role, name, email, is_active) VALUES (1, 'admin', 'Synthetic Admin', 'admin@example.test', 1)");
  company.run('reg-fx-retail', 'Synthetic Retail AS', 'synthetic retail trade');
  company.run('reg-fx-bare', 'Synthetic Bare AS', null);
  return { db, env: { DB: d1Over(db) } as any };
}
const recompute = async (env: any) => assert.equal((await recomputeCompanyClassifications(env, '', 100)).done, true);
const list = (env: any, q: Record<string, string> = {}): Promise<any> => listCompanies(env, parseCompanyQuery((k) => q[k]));
const uids = (r: any) => r.items.map((i: any) => i.uid).sort();
const EVERY = [...REGISTER_COMPANIES.map((c) => c.uid), 'reg-fx-retail', 'reg-fx-bare'];
const LISTED = EVERY.filter((u) => u !== 'reg-fx-held').sort();
const refused = (q: Record<string, string>, field: string) => assert.throws(() => parseCompanyQuery((k) => q[k]),
  (e: any) => e instanceof CompanyQueryError && e.field === field, JSON.stringify(q));

/** The list, each filter's total, the summary's count, the read function and the profile say the same for every record. */
async function agree(env: any) {
  const all = await list(env);
  assert.deepEqual(uids(all), LISTED, 'without a mapping filter every counted record is listed');
  const states = ((await readCompanySummary(env)) as any).mapping.states;
  const seen: string[] = [];
  for (const state of STATES) {
    const page = await list(env, { mapping_state: state });
    assert.equal(page.total, page.items.length, state);
    const counted = state === 'needs_recompute' ? (states.needs_recompute ?? 0) + (states.no_mapping_row ?? 0) : states[state] ?? 0;
    assert.equal(counted, page.total, `the summary counts what mapping_state=${state} lists`);
    for (const i of page.items) assert.equal(i.mapping_state, state, i.uid);
    seen.push(...uids(page));
  }
  assert.deepEqual(seen.sort(), LISTED, 'the states split the list: nobody twice, nobody missing');
  for (const item of all.items) {
    const read: any = await readCompanyClassification(env, item.uid);
    const sector: any = (await getCompany(env, item.uid))!.tracked_sector;
    assert.deepEqual([item.mapping_state, item.tracked_market], [read.state, read.market_slug ?? null], item.uid);
    assert.equal(sector.state, read.state, `${item.uid}: the profile names the same state`);
    assert.equal(sector.status, read.state === 'mapped' ? 'ok' : 'not_recorded');
    assert.equal(sector.slug, read.market_slug ?? null);
    if (sector.status !== 'ok') assert.match(sector.reason, /^Not recorded: /);
    else assert.ok(sector.proof && sector.method && sector.name, 'state, method, proof and name');
  }
}

test('7830 · each filter, the summary, the read function and the profile agree on every record', { todo }, async () => {
  const { env } = fixture();
  await recompute(env);
  await agree(env);
  assert.deepEqual(uids(await list(env, { tracked_market: REGISTER_MARKET.slug })), ['reg-fx-mapped'], 'the held company in that market is not listed');
  const held: any = await getCompany(env, 'reg-fx-held');
  assert.equal(held.tracked_sector.slug, REGISTER_MARKET.slug, 'a held record keeps its own mapping on its profile');
});

test('7830 · over an empty mapping every record is listed as needing recompute, and none reads as outside', { todo }, async () => {
  const { env } = fixture();
  await agree(env);
  assert.equal((await list(env, { mapping_state: 'needs_recompute' })).total, LISTED.length);
  assert.equal((await list(env, { tracked_market: REGISTER_MARKET.slug })).total, 0);
  assert.equal((await list(env, { mapping_state: 'outside_tracked_markets' })).total, 0);
});

test('7830 · an import after the recompute needs recompute until the next one', { todo }, async () => {
  const { db, env } = fixture();
  db.prepare("DELETE FROM research_company_classifications WHERE company_uid = 'reg-fx-outside'").run();
  db.prepare("DELETE FROM research_company_directory WHERE uid = 'reg-fx-outside'").run();
  await recompute(env);
  db.prepare(`INSERT INTO research_company_directory (uid, name, website, country, as_of, source_name, source_url)
    VALUES ('reg-fx-outside', 'Synthetic Outside Register AS', '', 'Norway', '2026-12-01', 'Synthetic register', 'https://example.invalid/r')`).run();
  assert.deepEqual(uids(await list(env, { mapping_state: 'needs_recompute' })), ['reg-fx-outside']);
});

test('7830 · after a label override moves the rules, rows stored under the older rules need recompute everywhere', { todo }, async () => {
  const { env } = fixture();
  await recompute(env);
  await readCompanySummary(env); // stored before the override
  assert.equal(await writeCompanySectorOverride(env, 1, 'synthetic retail trade', EMPTY_MARKET, 'Synthetic reason'), true);
  assert.equal((await list(env, { mapping_state: 'needs_recompute' })).total, LISTED.length);
  await agree(env);
  await recompute(env);
  await agree(env);
  assert.deepEqual(uids(await list(env, { tracked_market: EMPTY_MARKET })), ['reg-fx-retail']);
});

test('7830 · an unknown market, state or old sector value is refused, and "ai" matches no label holding those letters', { todo }, async () => {
  const { env } = fixture();
  await recompute(env);
  refused({ mapping_state: 'unmapped' }, 'mapping_state');
  for (const field of ['tracked_market', 'sector']) {
    await assert.rejects(async () => list(env, { [field]: 'no-such-market' }), (e: any) => e instanceof CompanyQueryError && e.field === field);
    assert.deepEqual(uids(await list(env, { [field]: 'ai' })), [], `${field}=ai: "synthetic retail trade" is not AI`);
    assert.deepEqual(uids(await list(env, { [field]: REGISTER_MARKET.slug })), ['reg-fx-mapped']);
  }
  assert.deepEqual(uids(await list(env, { tracked_market: 'synthetic-register' })), [], 'a slug matches whole, never as part of another');
  const empty = await list(env, { tracked_market: EMPTY_MARKET });
  assert.deepEqual([empty.total, empty.items], [0, []], 'a tracked market with no company is an empty answer, not a refusal');
  assert.deepEqual(uids(await list(env, { tracked_market: REGISTER_MARKET.slug, mapping_state: 'outside_tracked_markets' })), []);
});

test('7830 · filtered pages read each record once, in every sort, with the total and the rows from one state', { todo }, async () => {
  const { db, env } = fixture();
  const add = db.prepare(`INSERT INTO research_company_directory (uid, name, website, country, sector, as_of, source_name, source_url)
    VALUES (?, 'Synthetic Same Name AS', '', 'Norway', 'synthetic retail trade', '2026-12-01', 'Synthetic register', 'https://example.invalid/r')`);
  for (let i = 0; i < 7; i += 1) add.run(`reg-fx-tie-${i}`);
  await writeCompanySectorOverride(env, 1, 'synthetic retail trade', EMPTY_MARKET, 'Synthetic reason');
  await recompute(env);
  for (const sort of ['name', '-name', 'founded', '-founded', 'funding', '-funding']) {
    const got: string[] = [];
    for (let offset = 0; offset < 8; offset += 3) {
      const page = await list(env, { tracked_market: EMPTY_MARKET, sort, limit: '3', offset: String(offset) });
      assert.deepEqual([page.total, page.snapshot], [8, true], sort);
      got.push(...page.items.map((i: any) => i.uid));
    }
    assert.equal(new Set(got).size, 8, sort); assert.equal(got.length, 8, sort);
  }
});
