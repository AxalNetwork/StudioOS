/** D7822 part 2 (#7822): the shared register fixture places each of its four code-only companies as it says, on main's
 * schema and through main's own recompute; refuses missing and invalid input; does not depend on insertion order; and
 * reads nothing outside the test database. Everything here is synthetic.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { buildRegisterCrosswalk, isReviewed } from '../../scripts/build-classification-crosswalk.mjs';
import { classifyCompany, recomputeCompanyClassifications } from '../src/services/researchCompanyClassification.ts';
import type { ClassificationCrosswalk } from '../src/services/researchCompanyClassification.ts';
import { COUNTED_COMPANIES, REACHABLE_COMPANIES } from '../src/services/researchCompanyRead.ts';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';
import {
  REGISTER_COMPANIES, REGISTER_CROSSWALK_FILE, REGISTER_MARKET, REGISTER_PARENT, REGISTER_SCHEME, UNLINED_VERSION,
  seedRegisterFixtures,
} from './_research_register_fixture.ts';
after(removeMigratedDatabases);

type Db = ReturnType<typeof migratedDatabase>;
const seeded = (companies = REGISTER_COMPANIES) => {
  const db = migratedDatabase();
  db.exec('PRAGMA foreign_keys=ON'); // D1 enforces foreign keys; the test database does so only when asked.
  seedRegisterFixtures(db, companies);
  return db;
};
const recompute = async (db: Db) => {
  const result = await recomputeCompanyClassifications({ DB: d1Over(db) } as any, '', 100);
  assert.equal(result.done, true);
  return result;
};
const stored = (db: Db) => Object.fromEntries((db.prepare('SELECT company_uid, state, market_slug, method, proof FROM research_company_mapping ORDER BY company_uid').all() as any[])
  .map((r) => [r.company_uid, { state: r.state, market_slug: r.market_slug, method: r.method, industry_code: JSON.parse(r.proof).crosswalk?.industry_code ?? null }]));
const file = (over: Record<string, unknown> = {}) => ({ ...structuredClone(REGISTER_CROSSWALK_FILE), ...over });
const firstLine = (over: Record<string, unknown>) => file({ lines: [{ ...structuredClone(REGISTER_CROSSWALK_FILE.lines[0]), ...over }] });

test('the four shapes: the recompute stores each as the fixture says, and the served directory counts only the unheld', async () => {
  const db = seeded();
  const result = await recompute(db);
  assert.deepEqual(result.counts.state, { mapped: 2, outside_tracked_markets: 1, not_yet_considered: 1 });
  assert.deepEqual(result.counts.method, { code: 3, none: 1 });
  const got = stored(db);
  for (const c of REGISTER_COMPANIES) {
    const { counted: _counted, ...expected } = c.expected;
    assert.deepEqual(got[c.uid], expected, c.shape);
  }
  const counted = (db.prepare(`SELECT uid FROM ${COUNTED_COMPANIES} ORDER BY uid`).all() as any[]).map((r) => r.uid);
  assert.deepEqual(counted, REGISTER_COMPANIES.filter((c) => c.expected.counted).map((c) => c.uid).sort());
  const reachable = (db.prepare(`SELECT uid FROM ${REACHABLE_COMPANIES} ORDER BY uid`).all() as any[]).map((r) => r.uid);
  assert.ok(reachable.includes('reg-fx-held'), 'the held company stays reachable by uid');
  assert.deepEqual(REGISTER_COMPANIES.map((c) => c.shape), ['mapped_by_code', 'outside_by_code', 'unlined_version', 'held_mapped_by_code']);
});

test('the crosswalk lines come from the repository generator and name nace_rev21 as their parent', () => {
  const db = seeded();
  const lines = db.prepare('SELECT * FROM research_classification_crosswalk ORDER BY code').all() as unknown as ClassificationCrosswalk[];
  assert.deepEqual(lines.map((l) => [l.scheme, l.scheme_version, l.code, l.normalized_scheme, l.normalized_version, l.industry_code, l.state, l.market_slug]), [
    [REGISTER_SCHEME.scheme, '2025', '01.110', REGISTER_PARENT.scheme, REGISTER_PARENT.scheme_version, '01.11', 'outside_tracked_markets', null],
    [REGISTER_SCHEME.scheme, '2025', '73.110', REGISTER_PARENT.scheme, REGISTER_PARENT.scheme_version, '73.11', 'mapped', REGISTER_MARKET.slug],
  ]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM research_classification_crosswalk WHERE scheme_version = ?').get(UNLINED_VERSION)!.n, 0);
});

test('missing fields: a company with no code or label reads no_label; a classification with neither is refused; a line missing a field writes no seed', async () => {
  const db = seeded();
  db.prepare(`INSERT INTO research_company_directory (uid, name, website, country, as_of, source_name, source_url)
    VALUES ('reg-fx-bare', 'Synthetic Bare AS', '', 'Norway', '2026-12-01', 'Synthetic register', 'https://example.invalid/r')`).run();
  assert.throws(() => db.prepare(`INSERT INTO research_company_classifications (company_uid, scheme, scheme_version, code, native_label, language, source, position)
    VALUES ('reg-fx-bare', ?, '2025', NULL, NULL, NULL, 'Synthetic register', 0)`).run(REGISTER_SCHEME.scheme), /CHECK constraint failed/);
  await recompute(db);
  assert.equal(stored(db)['reg-fx-bare'].state, 'no_label');
  const cases: [Record<string, unknown>, RegExp][] = [
    [firstLine({ reason: undefined }), /one-line reason/],
    [firstLine({ title: undefined }), /code as published, its title/],
    [firstLine({ market_slug: null }), /a mapped line names a market/],
    [firstLine({ parent: { ...REGISTER_PARENT, code: '73.11' } }), /a parent names its scheme, version, code and title/],
    [file({ schemes: [REGISTER_CROSSWALK_FILE.schemes[1]] }), /names a scheme the file does not list/],
    [file({ reviewer: undefined }), /no review date and reviewer/],
  ];
  for (const [bad, message] of cases) assert.throws(() => buildRegisterCrosswalk(bad, 'fixture'), message);
});

test('invalid date or code: a malformed review day, an empty code or a market the catalogue lacks writes nothing', () => {
  for (const reviewed_on of ['2026-12-3', '03/12/2026', '', '2026-12-03T00:00'])
    assert.throws(() => buildRegisterCrosswalk(file({ reviewed_on }), 'fixture'), /no review date and reviewer/, reviewed_on);
  assert.throws(() => buildRegisterCrosswalk(firstLine({ code: '' }), 'fixture'), /code as published/);
  assert.throws(() => buildRegisterCrosswalk(firstLine({ code: '73.110\n' }), 'fixture'), /code as published/);
  assert.throws(() => buildRegisterCrosswalk(firstLine({ market_slug: 'Not A Slug' }), 'fixture'), /a mapped line names a market/);
  const db = migratedDatabase();
  db.exec('PRAGMA foreign_keys=ON');
  assert.throws(() => db.exec(buildRegisterCrosswalk(REGISTER_CROSSWALK_FILE, 'fixture')), /FOREIGN KEY/, 'no market row, no line');
});

// Accepted by the generator on main today; reported to S04 on #7822 rather than changed here (S04 holds the script).
test('a day that is not on the calendar is refused, as the review day and as a retrieval day', () => {
  for (const day of ['2026-02-30', '2026-13-01', '2026-00-10', '2025-02-29', '2026-2-3', ' 2026-10-01', '', null, 20261001]) {
    const unreviewed = file({ reviewed_on: day });
    assert.equal(isReviewed(unreviewed), false, String(day));
    assert.throws(() => buildRegisterCrosswalk(unreviewed, 'fixture'), /no review date/, String(day));
    const schemes = structuredClone(REGISTER_CROSSWALK_FILE.schemes).map((s) => ({ ...s, retrieved_on: day }));
    assert.throws(() => buildRegisterCrosswalk(file({ schemes }), 'fixture'), /retrieval day/, String(day));
  }
  assert.match(buildRegisterCrosswalk(file({ reviewed_on: '2024-02-29' }), 'fixture'), /'2024-02-29'/);
});

test('a code, scheme or version with a space around it is refused, since it can never equal the register’s own', () => {
  const pad = (v: string) => [` ${v}`, `${v} `, `\u00a0${v}`, `${v}\t`];
  const [first, ...rest] = structuredClone(REGISTER_CROSSWALK_FILE.lines) as Array<Record<string, any>>;
  for (const code of pad(first.code)) assert.throws(() => buildRegisterCrosswalk(file({ lines: [{ ...first, code }, ...rest] }), 'fixture'), /the code as published/, JSON.stringify(code));
  for (const field of ['scheme', 'scheme_version'] as const) {
    for (const value of pad(first[field])) {
      const schemes = structuredClone(REGISTER_CROSSWALK_FILE.schemes).map((s: any) => (s[field] === first[field] ? { ...s, [field]: value } : s));
      const lines = [first, ...rest].map((l) => (l[field] === first[field] ? { ...l, [field]: value } : l));
      assert.throws(() => buildRegisterCrosswalk(file({ schemes, lines }), 'fixture'), /each scheme names/, `${field} ${JSON.stringify(value)}`);
    }
  }
  const child = [first, ...rest].find((l) => l.parent)!;
  assert.ok(child, 'the fixture has a line with a parent');
  for (const field of ['scheme', 'scheme_version', 'code']) {
    for (const value of pad(child.parent[field])) {
      assert.throws(() => buildRegisterCrosswalk(file({ lines: [{ ...child, parent: { ...child.parent, [field]: value } }] }), 'fixture'), /a parent names/, `parent ${field} ${JSON.stringify(value)}`);
    }
  }
});

test('order: the same companies inserted in reverse store the same mappings, and reordered lines write the same seed', async () => {
  const forward = seeded();
  await recompute(forward);
  const reverse = seeded([...REGISTER_COMPANIES].reverse());
  await recompute(reverse);
  assert.deepEqual(stored(reverse), stored(forward));
  const reordered = file({ lines: [...structuredClone(REGISTER_CROSSWALK_FILE.lines)].reverse() });
  assert.equal(buildRegisterCrosswalk(reordered, 'fixture'), buildRegisterCrosswalk(REGISTER_CROSSWALK_FILE, 'fixture'));
  // The classifier itself reads the same lines the same way whatever order the table returns them in.
  const rules = forward.prepare('SELECT * FROM research_classification_crosswalk').all() as unknown as ClassificationCrosswalk[];
  const native = { scheme: REGISTER_SCHEME.scheme, scheme_version: '2025', code: '73.110', native_label: null, language: null, source: 'x', position: 0 };
  assert.deepEqual(classifyCompany(null, [native], [...rules].reverse()), classifyCompany(null, [native], rules));
});

test('independence: seeding and recomputing read no network, and every name and address in the fixture is synthetic', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls += 1; throw new Error('the register fixture must not fetch'); }) as typeof fetch;
  try {
    const db = seeded();
    await recompute(db);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(calls, 0);
  const text = JSON.stringify({ REGISTER_CROSSWALK_FILE, REGISTER_COMPANIES, REGISTER_MARKET });
  for (const url of text.match(/https?:\/\/[^"]+/g) ?? []) assert.match(url, /^https:\/\/example\.invalid\//, url);
  // No real register edition or publisher is named (the reviewed lists are S04's, from the publishers, after review).
  for (const real of ['SN2025', 'TOL 2025', 'EMTAK', 'Statistics Norway', 'Statistics Finland', 'stat.fi', 'ssb.no', 'ariregister'])
    assert.ok(!text.includes(real), real);
  for (const c of REGISTER_COMPANIES) assert.match(c.name, /^Synthetic /);
});
