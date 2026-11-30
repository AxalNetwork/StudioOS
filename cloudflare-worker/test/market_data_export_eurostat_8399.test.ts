/**
 * D8399 (#8399): Eurostat structural business statistics leave in GET /api/research/market-data/export.csv for the
 * same signed-in readers as the page, with the Eurostat source and licence line and each row's limitations, and no
 * confidential cell. Over every migration and real SQLite, on the recorded D7717 fixtures, with no network.
 */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import marketData from '../src/routes/research_market_data.ts';
import { ingestEurostatSbs, SOURCE_ID } from '../src/services/marketObservations/eurostatSbs.ts';
import { EXPORT_COLUMNS } from '../src/services/researchObservations.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { refuse } from '../src/util/refusal.ts';

const NOW = Date.parse('2026-11-29T12:00:00Z');
const TEST_AUTH = 'test-only'.repeat(4);
const DIR = new URL('./fixtures/eurostat_sbs_7717/', import.meta.url);
const fixture = (name: string) => readFileSync(new URL(name, DIR), 'utf8');
/** Two recorded batches (fixtures/README.md) whose replies hold confidential cells: 4 in C12, 3 in TOTAL. */
const C12 = { from: 2022, to: 2022, indicators: ['ENT_NR', 'EMP_NR', 'NETTUR_MEUR'], activities: ['C12'], size_classes: ['50-249', 'GE250'], geographies: ['DK', 'EE', 'CY', 'LU', 'MT'] };
const TOTAL = { from: 2021, to: 2021, indicators: ['ENT_NR', 'NETTUR_MEUR'], activities: ['J62'], size_classes: ['TOTAL'], geographies: ['FR', 'PT', 'LU', 'AL', 'ME', 'RS', 'CH'] };
const RECORDED: Record<string, string> = {
  'https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/sbs_sc_ovw?format=JSON&lang=EN&indic_sbs=ENT_NR&indic_sbs=EMP_NR&indic_sbs=NETTUR_MEUR&nace_r2=C12&size_emp=50-249&size_emp=GE250&geo=DK&geo=EE&geo=CY&geo=LU&geo=MT&time=2022': 'c12_medium_large_2022.json',
  'https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/sbs_sc_ovw?format=JSON&lang=EN&indic_sbs=ENT_NR&indic_sbs=NETTUR_MEUR&nace_r2=J62&size_emp=TOTAL&geo=FR&geo=PT&geo=LU&geo=AL&geo=ME&geo=RS&geo=CH&time=2021': 'j62_total_2021.json',
};
/** Every role a signed-in reader of the Markets page can hold; the page's reads and the export both use requireAuth. */
const READERS = [[7, 'founder'], [8, 'investor'], [9, 'partner'], [10, 'advisor']] as const;

function world(t: TestContext) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS); loadSchema(db); t.after(() => db.close());
  db.exec('PRAGMA foreign_keys=ON');
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  for (const [id, role] of READERS) {
    db.prepare('INSERT INTO users(id,uid,role,name,email,is_active,email_verified) VALUES(?,?,?,?,?,1,1)')
      .run(id, 'fixture-' + id, role, 'Synthetic reader', `fixture-${id}@example.test`);
    db.prepare("INSERT INTO user_sessions(user_id,jti,factor,assurance_level,created_at,last_step_up_at) VALUES(?,?,'password','password',?,?)")
      .run(id, 'fixture-' + id, new Date(NOW).toISOString(), new Date(NOW).toISOString());
  }
  const env = { JWT_SECRET: TEST_AUTH, ENVIRONMENT: 'development', DB: d1Over(db) } as any;
  t.mock.method(globalThis, 'fetch', async (input: any) => {
    const file = RECORDED[String(input)];
    if (!file) throw new Error('unrecorded request ' + String(input));
    return new Response(fixture(file), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const app = new Hono<any>().route('/api/research', marketData);
  app.onError((error, c) => refuse(c, AUTH_ERROR_STATUSES[error.message] ?? 500, {
    code: 'auth_required', message: 'Sign in to read market data.', raw: error,
  }));
  const token = (id: number, role: string) => new SignJWT({ user_id: id, role, jti: 'fixture-' + id })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(TEST_AUTH));
  const get = async (path: string, reader: readonly [number, string] | null = READERS[0]) => {
    const res = await app.request(path, { headers: reader ? { Authorization: 'Bearer ' + await token(...reader) } : {} }, env);
    return { status: res.status, headers: res.headers, text: await res.text() };
  };
  const stored = () => db.prepare('SELECT * FROM research_market_observations WHERE source_id = ? ORDER BY id').all(SOURCE_ID) as any[];
  return { db, env, get, stored };
}

/** RFC 4180 rows: quoted cells may hold commas, doubled quotes and line breaks. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; }
    else cell += ch;
  }
  row.push(cell); rows.push(row);
  return rows;
}
const records = (text: string) => {
  const [header, ...rows] = parseCsv(text);
  return { header, rows: rows.map(r => Object.fromEntries(header.map((k, i) => [k, r[i]]))) };
};

/** The series and period of every cell a recorded reply marks confidential (`|C`, `|N`, `|P`), read from the JSON-stat. */
function confidentialCells(file: string): string[] {
  const j = JSON.parse(fixture(file));
  const codes = (j.id as string[]).map(d => {
    const index = j.dimension[d].category.index;
    return Array.isArray(index) ? index : Object.entries(index as Record<string, number>).sort((a, b) => a[1] - b[1]).map(e => e[0]);
  });
  return Object.entries(j.status as Record<string, string>).filter(([, s]) => /\|[CNP]$/.test(s)).map(([k]) => {
    let rest = Number(k); const at: string[] = [];
    for (let d = j.size.length - 1; d >= 0; d--) { at[d] = codes[d][rest % j.size[d]]; rest = Math.floor(rest / j.size[d]); }
    const [freq, indic, nace, size, geo, time] = at;
    return `SBS_SC_OVW.${freq}.${indic}.${nace}.${size}.${geo} ${time}`;
  });
}

test('the migration marks eurostat-sbs exportable and leaves the generic eurostat row unset', t => {
  const w = world(t);
  assert.equal((w.db.prepare("SELECT export_allowed FROM research_market_sources WHERE id='eurostat-sbs'").get() as any).export_allowed, 1);
  assert.equal((w.db.prepare("SELECT export_allowed FROM research_market_sources WHERE id='eurostat'").get() as any).export_allowed, null);
});

test('the export carries every stored Eurostat row with its source and licence line and its own limitations, for every signed-in reader', async t => {
  const w = world(t);
  await ingestEurostatSbs(w.env, C12); await ingestEurostatSbs(w.env, TOTAL);
  const stored = w.stored(); assert.equal(stored.length, 35);
  const source = w.db.prepare("SELECT name, source_url, dataset_or_edition, license_or_usage_note FROM research_market_sources WHERE id='eurostat-sbs'").get() as any;
  assert.match(source.license_or_usage_note, /^Source: Eurostat, .*https:\/\/doi\.org\/10\.2908\/SBS_SC_OVW.*copyright-notice/);
  for (const reader of READERS) {
    // The page's own read answers this reader, and so does the export.
    assert.equal((await w.get('/api/research/market-data/countries/LUX', reader)).status, 200, reader[1] + ' page read');
    const csv = await w.get('/api/research/market-data/export.csv', reader);
    assert.equal(csv.status, 200, reader[1]);
    assert.equal(csv.headers.get('X-Export-Rows'), String(stored.length), reader[1]);
    assert.deepEqual(JSON.parse(csv.headers.get('X-Export-Omitted')!), {}, reader[1] + ' nothing omitted');
    const { header, rows } = records(csv.text);
    assert.deepEqual(header, [...EXPORT_COLUMNS], reader[1] + ' header');
    assert.equal(rows.length, stored.length, reader[1] + ' every stored row');
    for (const r of rows) {
      assert.deepEqual([r.source_id, r.source_name, r.source_url, r.source_dataset_or_edition, r.license_or_usage_note],
        [SOURCE_ID, source.name, source.source_url, source.dataset_or_edition, source.license_or_usage_note], 'source and licence line');
    }
    const byKey = new Map(rows.map(r => [`${r.series_id} ${r.period}`, r]));
    for (const s of stored) {
      const r = byKey.get(`${s.series_id} ${s.period}`);
      assert.ok(r, s.series_id + ' exported');
      assert.equal(r.limitations, s.limitations, s.series_id + ' limitations');
      assert.equal(Number(r.value), s.value, s.series_id + ' value');
    }
    // A flag that moved the limitations survives the export (France, 2021, break in series).
    assert.match(byKey.get('SBS_SC_OVW.A.ENT_NR.J62.TOTAL.FR 2021')!.limitations, /Eurostat flag: break in time series\.$/);
  }
  const country = records((await w.get('/api/research/market-data/export.csv?country=LUX')).text).rows;
  assert.ok(country.length > 0 && country.every(r => r.geography_code === 'LUX' && r.source_id === SOURCE_ID), 'the country filter keeps Eurostat rows');
});

test('no confidential cell is ever in the export, and no row is exported without a value', async t => {
  const w = world(t);
  await ingestEurostatSbs(w.env, C12); await ingestEurostatSbs(w.env, TOTAL);
  const confidential = [...confidentialCells('c12_medium_large_2022.json'), ...confidentialCells('j62_total_2021.json')];
  assert.equal(confidential.length, 7);
  for (const path of ['/api/research/market-data/export.csv', '/api/research/market-data/export.csv?country=LUX']) {
    const { rows } = records((await w.get(path)).text);
    const keys = new Set(rows.map(r => `${r.series_id} ${r.period}`));
    for (const c of confidential) assert.equal(keys.has(c), false, path + ' leaves out ' + c);
    assert.ok(rows.every(r => r.value !== ''), path + ' every row has a value');
  }
});

test('a request with no sign-in is refused on the export as on the page', async t => {
  const w = world(t);
  await ingestEurostatSbs(w.env, TOTAL);
  for (const path of ['/api/research/market-data/countries/LUX', '/api/research/market-data/export.csv']) {
    const r = await w.get(path, null);
    assert.equal(r.status, 401, path);
    assert.doesNotMatch(r.text, /Eurostat/, path);
  }
});
