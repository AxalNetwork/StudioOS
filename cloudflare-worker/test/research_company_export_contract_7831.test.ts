/**
 * D7831 (#7831): the served-row contract the Companies export stands on, pinned against the directory list and profile
 * (#7824), and the selection export itself (`routes/research_company_export.ts`, the `export:` tests at the end). Every
 * match waits for #7830's criteria builder; its assertions are the `todo` lines, each with the acceptance #7831 states.
 *
 * One synthetic directory (no real company): 41 listed records with deliberate ties (names that differ only in case,
 * equal names, no founded year, funding in two currencies and none), and seven records under review (three held, two
 * withdrawn, two excluded). What is pinned:
 *
 *   visible only      every page of every sort serves exactly the listed records; no held, withdrawn or excluded uid
 *                     appears, and `total` counts the listed matches only (D7823's COUNTED rows).
 *   stable paging     a walk at any page size gives every match once, in one order, equal to one large page and to a
 *                     second walk; ties end on `uid`.
 *   all matches       under a filter, `total` is the walked count and every row satisfies the filter, so "every match
 *                     of the current criteria" is the list's own rows, not the page the browser loaded.
 *   selection         a selected uid read one by one: listed opens, held opens and says it is held (the export writes
 *                     its status), withdrawn and excluded serve no values (the export counts them as left out).
 *   scope             an account the Companies rule refuses gets the same 403 for the list and for every uid,
 *                     existing or not, before any record is read.
 *   row cap           a page is capped at 100 and a larger `limit` is refused, never clamped; `total` does not
 *                     depend on `limit`. Every match counts its own rows for its cap (see the todo below: from #7829 an
 *                     unfiltered `total` is a stored count).
 *
 *   selected ids      each named selection of `SELECTIONS` opens exactly what its partition writes, in order and once.
 *   changed           a review placed between two pages makes an offset walk skip a listed row (or, lifted, read one
 *     visibility      twice and miss the lifted one) while `total` moves; one read after the change is exact. A row
 *                     inserted with no marker moved is served at once (on #7829 the unfiltered `total` does not see it).
 *   cap edge          directories of 99, 100 and 101 rows walk to exactly that many.
 *   selection policy  a selected uid outside the current filter still opens; one removed after the table loaded is
 *                     counted missing; uids from different pages open by uid, written in the order picked.
 *   projection        rows carry review status and reason, never the review's internal fields; the list serves every
 *                     column but Legal name (identity store), Website state and Review status (profile) and Tracked
 *                     market (stored mapping).
 *
 * The world, the selections, the filter cases and the walks are the fixture pack `_company_export_fixture_7831.ts`,
 * which imports no router; this file brings the research router and the export's.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_company_export_contract_7831.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import research from '../src/routes/research.ts';
import companyExport, { COMPANY_EXPORT_ROW_CAP, mount } from '../src/routes/research_company_export.ts';
import { SORTS } from '../src/services/researchCompanyDirectory.ts';
import { readCompanyClassification } from '../src/services/researchCompanyClassification.ts';
import { identityOf } from '../src/services/researchRecordIdentity.ts';
import {
  ACCOUNTS, DIRECTORY, EXPORT, EXPORT_COLUMNS, EXPORT_HEADERS, FILTER_CASES, INTERNAL_REVIEW_FIELDS, LISTED, LISTED_UIDS,
  MAPPINGS, MARKET, MISSING, NOT_RECORDED, REVIEWED, SELECTIONS, caller, capCases, expectedMatches, exportProblems, exportWorld,
  exporter, parseCsv, partitionSelection, referenceExport, servedRows, sizedWorld, walk as walkPages, walkWithChange,
} from './_company_export_fixture_7831.ts';

// The test brings the router; the fixture pack (`_company_export_fixture_7831.ts`) imports none.
// The research router is mounted first on purpose: the export's path is one it cannot capture.
const app = new Hono<any>().route('/api/research', research).route(mount.path, companyExport);
app.onError((error, c) => c.json({ detail: error.message }, error.message === 'Unauthorized' ? 401 : 500));
const call = caller(app);
const post = exporter(app);
// One world for the tests that only read it; a test that changes one builds its own.
let standing: ReturnType<typeof exportWorld> | undefined;
const fixture = () => (standing ??= exportWorld()).env;
const walk = (env: any, query: string, limit: number, who = 'Founder') => walkPages(call, env, query, limit, who);

const SORT_KEYS = Object.keys(SORTS);

test('visible only: every sort serves exactly the listed records; held, withdrawn and excluded never appear', async () => {
  const env = fixture();
  for (const sort of SORT_KEYS) {
    const { uids, total } = await walk(env, `sort=${encodeURIComponent(sort)}`, 7);
    assert.equal(total, LISTED.length, `${sort}: total counts listed records only`);
    assert.deepEqual(new Set(uids), LISTED_UIDS, `${sort}: the walked rows are the listed records`);
    for (const u of Object.keys(REVIEWED)) assert.ok(!uids.includes(u), `${sort}: ${u} (${REVIEWED[u]}) is not served`);
  }
});

test('stable paging: each walk serves every match once, in the order of one large page, and ties end on uid', async () => {
  const env = fixture();
  for (const sort of SORT_KEYS) {
    const one = await call(env, `${DIRECTORY}?sort=${encodeURIComponent(sort)}&limit=100`, 'Founder');
    const whole = one.body.items.map((i: any) => i.uid);
    for (const size of [1, 7, 40]) {
      const { uids } = await walk(env, `sort=${encodeURIComponent(sort)}`, size);
      assert.equal(new Set(uids).size, uids.length, `${sort} at ${size}: no row twice`);
      assert.deepEqual(uids, whole, `${sort} at ${size}: the same order as one page`);
    }
    // Rows the sort cannot tell apart keep uid order (the last key of every SORTS entry).
    assert.ok(whole.indexOf('exp-l39') < whole.indexOf('exp-l40'), `${sort}: equal rows Zeta/Zeta end on uid`);
  }
});

test('all matches: under a filter the walked rows are every match and only matches', async () => {
  const env = fixture();
  for (const { query, keep } of FILTER_CASES) {
    const want = expectedMatches(keep);
    const { uids, total } = await walk(env, query, 3);
    assert.equal(total, want.size, `${query}: total`);
    assert.deepEqual(new Set(uids), want, `${query}: rows`);
  }
});

test('selection: a selected uid reads its own state; held says so, withdrawn and excluded serve nothing', async () => {
  const env = fixture();
  const listed = await call(env, `${DIRECTORY}/exp-l05`, 'Founder');
  assert.equal(listed.status, 200);
  assert.equal(listed.body.item.review_status, 'not_recorded');
  for (const u of ['exp-h0', 'exp-h1', 'exp-h2']) {
    const r = await call(env, `${DIRECTORY}/${u}`, 'Founder');
    assert.equal(r.status, 200, `${u} opens`);
    assert.equal(r.body.item.review_status, 'held', `${u} carries its status`);
    assert.ok(r.body.item.review_reason, `${u} carries its reason`);
  }
  for (const u of ['exp-w0', 'exp-w1', 'exp-x0', 'exp-x1', 'exp-missing']) {
    const r = await call(env, `${DIRECTORY}/${u}`, 'Founder');
    assert.equal(r.status, 404, `${u}: no values`);
    assert.equal(r.body.item, undefined, `${u}: no record`);
  }
});

test('scope: a refused account gets one 403 for the list and for every uid, whatever the record', async () => {
  const env = fixture();
  const list = await call(env, DIRECTORY, 'no licence');
  assert.equal(list.status, 403);
  const bodies = new Set<string>([JSON.stringify(list.body)]);
  for (const u of ['exp-l00', 'exp-h0', 'exp-w0', 'exp-x0', 'exp-missing']) {
    const r = await call(env, `${DIRECTORY}/${u}`, 'no licence');
    assert.equal(r.status, 403, `${u}`);
    bodies.add(JSON.stringify(r.body));
  }
  assert.equal(bodies.size, 1, 'one refusal body, so no record is confirmed or denied');
  for (const who of ['admin', 'Founder']) {
    assert.equal((await call(env, DIRECTORY, who)).status, 200, `${who} is admitted`);
  }
});

test('row cap: a page holds at most 100 and a larger limit is refused, never clamped; total ignores limit', async () => {
  const env = fixture();
  const over = await call(env, `${DIRECTORY}?limit=101`, 'Founder');
  assert.equal(over.status, 400);
  assert.equal(over.body.field, 'limit');
  const totals = new Set<number>();
  for (const limit of [1, 25, 100]) {
    const r = await call(env, `${DIRECTORY}?limit=${limit}`, 'Founder');
    assert.equal(r.body.items.length, Math.min(limit, LISTED.length));
    totals.add(r.body.total);
  }
  assert.deepEqual([...totals], [LISTED.length], 'the count a cap is checked against is total, not a page');
});

test('selected ids: each named selection reads as its partition says (written in order and once; the rest left out)', async () => {
  const env = fixture();
  for (const [name, uids] of Object.entries(SELECTIONS)) {
    const p = partitionSelection(uids);
    const read: string[] = [];
    const held: string[] = [];
    const seen = new Set<string>();
    for (const u of uids) {
      if (seen.has(u)) continue; // a repeated uid is read once
      seen.add(u);
      const r = await call(env, `${DIRECTORY}/${u}`, 'Founder');
      if (r.status === 404) continue;
      assert.equal(r.status, 200, `${name}: ${u}`);
      read.push(u);
      if (r.body.item.review_status === 'held') held.push(u);
    }
    assert.deepEqual(read, p.written, `${name}: what opens is what is written`);
    assert.deepEqual(held, p.held, `${name}: held ones`);
    const left = p.leftOut;
    assert.equal(p.written.length + left.withdrawn.length + left.missing.length + left.repeated.length,
      uids.length, `${name}: every selected uid is written or counted`);
  }
  assert.deepEqual(partitionSelection(SELECTIONS['every kind']).leftOut,
    { withdrawn: ['exp-w0', 'exp-x1'], missing: [MISSING], repeated: ['exp-l10'] });
});

test('all matches vs selection: a selection of every listed uid writes the all-matches rows, and nothing else', async () => {
  const env = fixture();
  const { uids } = await walk(env, 'sort=name', 100);
  const everything = [...uids, ...Object.keys(REVIEWED), MISSING];
  const p = partitionSelection(everything);
  assert.deepEqual(new Set(p.written.filter((u) => !p.held.includes(u))), new Set(uids), 'listed rows agree');
  assert.deepEqual(p.held, ['exp-h0', 'exp-h1', 'exp-h2'], 'selection writes held ones; all matches leaves them out');
});

test('changed visibility: an offset walk under a review skips or repeats a listed row; one read does not', async () => {
  // A review placed between two pages shifts every later offset by one. The export must therefore read its rows in
  // one statement (as the list's single SELECT does), never by walking `offset`.
  const hidden = exportWorld();
  const skip = await walkWithChange(call, hidden.env, 'sort=name', 10, 0, (seen) => hidden.review(seen[0], 'withdrawn'));
  const nowListed = hidden.listed();
  const missed = [...nowListed].filter((u) => !skip.uids.includes(u));
  assert.equal(missed.length, 1, `withdrawing a row already read makes the walk skip one still listed: ${missed}`);
  assert.notEqual(skip.totals[0], skip.totals.at(-1), 'and the total moves between pages, which walk() refuses');
  const one = await call(hidden.env, `${DIRECTORY}?sort=name&limit=100`, 'Founder');
  assert.deepEqual(new Set(one.body.items.map((i: any) => i.uid)), nowListed, 'one read after the change is exact');
  assert.equal(one.body.total, nowListed.size);

  const shown = exportWorld();
  shown.review('exp-l00', 'held');
  const dup = await walkWithChange(call, shown.env, 'sort=name', 10, 0, () => shown.unreview('exp-l00'));
  // exp-l00 sorts into the page already read, so every later offset moves back by one.
  assert.ok(!dup.uids.includes('exp-l00'), 'the lifted row, listed again, is never read');
  assert.equal(dup.uids.length - new Set(dup.uids).size, 1, 'and one row on the page boundary is read twice');
  assert.equal(dup.totals[0] + 1, dup.totals.at(-1), 'while the total moves by one');
});

test('changed visibility: a review placed before the read decides the row, for the list and for a selection', async () => {
  const world = exportWorld();
  world.review('exp-l05', 'held');
  world.review('exp-l06', 'excluded');
  const { uids, total } = await walk(world.env, 'sort=name', 100);
  assert.deepEqual(new Set(uids), world.listed());
  assert.equal(total, LISTED.length - 2);
  const reviewed = { ...REVIEWED, 'exp-l05': 'held', 'exp-l06': 'excluded' } as const;
  const p = partitionSelection(['exp-l05', 'exp-l06', 'exp-l07'], reviewed);
  assert.deepEqual(p.written, ['exp-l05', 'exp-l07']);
  assert.deepEqual(p.leftOut.withdrawn, ['exp-l06']);
  assert.equal((await call(world.env, `${DIRECTORY}/exp-l05`, 'Founder')).body.item.review_status, 'held');
  assert.equal((await call(world.env, `${DIRECTORY}/exp-l06`, 'Founder')).status, 404);
});

test('changed visibility: a row inserted directly (no marker moved) is served by the next read of the rows', async () => {
  const world = exportWorld();
  const before = await walk(world.env, 'sort=name', 100);
  world.insertBehindSummary({ uid: 'exp-l99', name: 'Sample Co Late', country: 'Germany', founded: 2020, funding: null, currency: null });
  const after = await call(world.env, `${DIRECTORY}?sort=name&limit=100`, 'Founder');
  const rows = after.body.items.map((i: any) => i.uid);
  assert.ok(rows.includes('exp-l99'), 'the rows see it at once');
  assert.equal(rows.length, before.uids.length + 1);
  // `total` is not asserted: on #7829 an unfiltered total is the stored summary's count, which this insert does not
  // move until the admin recompute. The export counts the rows it writes.
});

test('cap edge: a directory of cap - 1, cap and cap + 1 rows walks to exactly that many, in order, once each', async () => {
  // 100 is the list's page cap; the export's own cap is a constant of #7831's route, tested with the same cases.
  for (const { rows } of capCases(100)) {
    const world = sizedWorld(rows);
    const { uids, total } = await walk(world.env, 'sort=name', 100);
    assert.equal(uids.length, rows, `${rows}: every row`);
    assert.equal(new Set(uids).size, rows, `${rows}: once each`);
    assert.equal(total, rows, `${rows}: total`);
    assert.deepEqual(new Set(uids), world.listed(), `${rows}: the listed rows, reviewed ones left out`);
  }
});

test('selection vs filter: a selected company outside the current filter is still read by its uid', async () => {
  // #7831 names two scopes: "a selection of uids, or every match of the current criteria". A selection is read by
  // uid (RCT-04 re-checks it against the directory, not the filter), so a filter applied later does not drop it.
  const env = fixture();
  const { uids } = await walk(env, 'q=twin', 10);
  assert.ok(!uids.includes('exp-l05'), 'exp-l05 does not match q=twin');
  const r = await call(env, `${DIRECTORY}/exp-l05`, 'Founder');
  assert.equal(r.status, 200, 'but it opens by uid');
  assert.deepEqual(partitionSelection(['exp-l35', 'exp-l05']).written, ['exp-l35', 'exp-l05'], 'and the selection writes both');
});

test('selection: a uid removed from the directory after the table loaded is counted as missing, never written', async () => {
  const world = exportWorld();
  const picked = ['exp-l01', 'exp-l02', 'exp-l03'];
  for (const u of picked) assert.equal((await call(world.env, `${DIRECTORY}/${u}`, 'Founder')).status, 200, `${u} at load`);
  world.remove('exp-l02');
  const read: string[] = [];
  for (const u of picked) if ((await call(world.env, `${DIRECTORY}/${u}`, 'Founder')).status === 200) read.push(u);
  const p = partitionSelection(picked, REVIEWED, (u) => world.listed().has(u));
  assert.deepEqual(read, p.written);
  assert.deepEqual(p.written, ['exp-l01', 'exp-l03']);
  assert.deepEqual(p.leftOut.missing, ['exp-l02']);
});

test('selection: uids picked on different pages are read by uid, with no page of the list involved', async () => {
  // The browser holds one page; a selection kept across pages names uids on pages it no longer holds.
  const env = fixture();
  const p1 = (await call(env, `${DIRECTORY}?sort=name&limit=10&offset=0`, 'Founder')).body.items.map((i: any) => i.uid);
  const p4 = (await call(env, `${DIRECTORY}?sort=name&limit=10&offset=30`, 'Founder')).body.items.map((i: any) => i.uid);
  const picked = [p4[0], p1[0], p4.at(-1)];
  for (const u of picked) assert.equal((await call(env, `${DIRECTORY}/${u}`, 'Founder')).status, 200, u);
  assert.deepEqual(partitionSelection(picked).written, picked, 'written in the order picked, not in list order');
});

test('ordering: all matches follow the sort with ties on uid; a selection follows the order picked', async () => {
  const env = fixture();
  const { uids } = await walk(env, 'sort=name', 100);
  const twins = uids.filter((u) => ['exp-l35', 'exp-l36', 'exp-l37'].includes(u));
  assert.deepEqual(twins, ['exp-l35', 'exp-l36', 'exp-l37'], 'names equal but for case end on uid');
  const reversed = ['exp-l37', 'exp-l36', 'exp-l35'];
  assert.deepEqual(partitionSelection(reversed).written, reversed);
});

test('projection: rows carry the review status and reason, never the review\'s internal fields', async () => {
  const env = fixture();
  for (const who of ['Founder', 'admin']) {
    const held = (await call(env, `${DIRECTORY}/exp-h0`, who)).body.item;
    assert.equal(held.review_status, 'held', who);
    for (const f of INTERNAL_REVIEW_FIELDS) assert.equal(held[f], undefined, `${who}: ${f} is not served`);
    const list = (await call(env, `${DIRECTORY}?limit=100`, who)).body.items;
    for (const f of INTERNAL_REVIEW_FIELDS) assert.ok(list.every((i: any) => i[f] === undefined), `${who}: ${f} not on the list`);
  }
});

test('columns: every column served by the list is on each list item; its review status never says held', async () => {
  const env = fixture();
  const items = (await call(env, `${DIRECTORY}?limit=100`, 'Founder')).body.items;
  for (const c of EXPORT_COLUMNS.filter((c) => c.served === 'list')) {
    assert.ok(items.every((i: any) => Object.hasOwn(i, c.field)), `${c.heading} (${c.field})`);
  }
  // D7830: the list says a row's review status. A held record is in no row, so its status still comes from the profile.
  assert.deepEqual([...new Set(items.map((i: any) => i.review_status))].filter((s) => s !== 'not_recorded' && s !== 'admitted'), []);
  assert.ok(items.every((i: any) => i.as_of === '' || /^\d{4}-\d{2}-\d{2}$/.test(i.as_of)), 'source date is a calendar day');
});

// ---------------------------------------------------------------------------------------------------------------------
// The export route, scope=selection. The expected file is worked by `referenceExport` from what the fixture wrote, never
// from the route, and `exportProblems` names each way a reply departs from it.

const selection = (uids: unknown) => ({ scope: 'selection', uids });
/** The reference for one reply, on the day its date header states (the day itself is pinned in the file-name test). */
function wanted(reply: { header: (n: string) => string | null }, uids: string[], cap = COMPANY_EXPORT_ROW_CAP, rows = servedRows()) {
  const day = reply.header(EXPORT_HEADERS.date) ?? '';
  return referenceExport(rows, { scope: 'selection', uids, day }, cap);
}
const noFile = (r: { fileName: string | null; text: string; header: (n: string) => string | null }, label: string) => {
  assert.equal(r.header('Content-Disposition'), null, `${label}: names no file`);
  assert.match(r.header('Content-Type') ?? '', /application\/json/, `${label}: JSON, not a CSV`);
  assert.doesNotMatch(r.text, /Record uid/, `${label}: no header row`);
};

test('export: each selection writes its listed and held records in the order picked, and counts the rest', async () => {
  const env = fixture();
  for (const name of ['listed only', 'with held', 'every kind']) {
    const uids = SELECTIONS[name];
    const r = await post(env, selection(uids));
    assert.equal(r.status, 200, `${name}: ${r.text}`);
    const want = wanted(r, uids);
    assert.ok(!('refused' in want), name);
    assert.deepEqual(exportProblems(r, want), [], name);
    assert.deepEqual(r.text, (want as any).csv, `${name}: byte for byte`);
  }
  const every = await post(env, selection(SELECTIONS['every kind']));
  const rows = parseCsv(every.text).slice(1);
  assert.deepEqual(rows.map((x) => x[0]), ['exp-l10', 'exp-h1', 'exp-l39']);
  assert.equal(rows[1][9], 'held', 'the held record carries its status');
  assert.deepEqual(JSON.parse(every.header('X-Export-Omitted')!), { withdrawn: 2, missing: 1, repeated: 1 });
  assert.equal(every.header('X-Export-Total'), '7', 'total = the uids named = written + left out');
});

test('export: selecting every record writes every state a cell can take, and no blank', async () => {
  const env = fixture();
  const uids = [...LISTED.map((r) => r.uid), 'exp-h0', 'exp-h1', 'exp-h2'];
  const r = await post(env, selection(uids));
  assert.deepEqual(exportProblems(r, wanted(r, uids)), []);
  const rows = parseCsv(r.text);
  assert.deepEqual(rows[0], EXPORT_COLUMNS.map((c) => c.heading), 'the header row is line 1');
  assert.ok(rows.slice(1).every((x) => x.length === 14 && x.every((cell) => cell.trim() !== '')), 'no blank cell');
  const col = (h: string) => new Set(rows.slice(1).map((x) => x[rows[0].indexOf(h)]));
  assert.deepEqual([...col('Website state')].sort(), ['Not recorded', 'Not verified', 'Verified']);
  assert.deepEqual([...col('Review status')].sort(), ['Not recorded', 'admitted', 'held']);
  assert.deepEqual(col('Tracked market'), new Set(MAPPINGS.map((m) => m.words)), 'every stored mapping state, in words');
  for (const h of ['Legal name', 'Country', 'Founded', 'Website', 'Sector label', 'Source link', 'Licence', 'As of']) {
    assert.ok(col(h).has(NOT_RECORDED) && col(h).size > 1, `${h}: both a value and Not recorded`);
  }
  assert.ok(!r.text.includes('not-https'), 'a link that is not https is not written');
  for (const f of INTERNAL_REVIEW_FIELDS) assert.ok(!r.text.includes(f), f);
});

test('export: Legal name is the identity store\'s own answer, and Tracked market follows the mapping read', async () => {
  const world = exportWorld();
  const uids = LISTED.map((r) => r.uid);
  const rows = parseCsv((await post(world.env, selection(uids))).text).slice(1);
  let legal = 0;
  for (const row of rows) {
    const id = await identityOf(world.env, { state: 'ok', kind: 'company', uid: row[0], website: null, website_verified_at: null, moved_from: null }, 'member');
    assert.equal(row[2].replace(/^'/, ''), id.legal_name_label, `${row[0]}: the first legal row, else Not recorded`);
    if (id.legal_name) legal++; else assert.notEqual(row[2], row[1], `${row[0]}: never the display name`);
    const m = await readCompanyClassification(world.env, row[0]);
    assert.equal(row[8] === 'Mapping not computed yet', m.state === 'needs_recompute', `${row[0]}: ${m.state}`);
    assert.equal(row[8].startsWith(MARKET.name), m.state === 'mapped', `${row[0]}: a market only when mapped`);
  }
  assert.ok(legal > 0 && legal < rows.length, 'the world has both');
  // A mapping stored before the rules moved on is no longer the record's mapping.
  world.db.exec('INSERT INTO research_company_mapping_revision (id, revision) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET revision = revision + 1');
  const after = parseCsv((await post(world.env, selection(uids))).text).slice(1);
  assert.deepEqual(new Set(after.map((x) => x[8])), new Set(['Mapping not computed yet']));
});

test('export: the file name and the headers state scope, count and date', async (t) => {
  // The day is the UTC one, a minute before it turns.
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-23T23:59:00Z') });
  const r = await post(fixture(), selection(['exp-l00', 'exp-w0', 'exp-l01']));
  assert.equal(r.fileName, 'companies-selection-2-companies-2026-12-23.csv');
  assert.equal(r.header('Content-Type'), 'text/csv; charset=utf-8');
  assert.deepEqual(r.headers, {
    'X-Export-Scope': 'selection', 'X-Export-Criteria': 'record uids: 3 named', 'X-Export-Total': '3', 'X-Export-Rows': '2',
    'X-Export-Omitted': '{"withdrawn":1}', 'X-Export-Date': '2026-12-23',
  });
  const whole = await post(fixture(), selection(['exp-l00']));
  assert.equal(whole.header('X-Export-Omitted'), '{}', 'nothing left out');
});

test('export: over the cap it refuses with the cap and the count and no file; at the cap it writes every row', async () => {
  assert.equal(COMPANY_EXPORT_ROW_CAP, 1000);
  for (const { rows, allowed } of capCases(COMPANY_EXPORT_ROW_CAP)) {
    const world = sizedWorld(rows);
    const uids = [...world.listed()];
    const r = await post(world.env, selection(uids));
    if (allowed) {
      assert.equal(r.status, 200, `${rows}: ${r.text.slice(0, 200)}`);
      assert.deepEqual(parseCsv(r.text).slice(1).map((x) => x[0]), uids, `${rows}: every row, in the order picked`);
      // A repeated uid is not a second row, so it does not push a selection over the cap.
      if (rows === COMPANY_EXPORT_ROW_CAP) assert.equal((await post(world.env, selection([...uids, uids[0]]))).header('X-Export-Rows'), String(rows));
      continue;
    }
    assert.deepEqual(exportProblems(r, wanted(r, uids)), []);
    assert.equal(r.status, 413);
    assert.equal(r.body.error, 'too_many_rows');
    assert.equal(r.body.message, '1,001 companies are selected and one export holds at most 1,000. Select fewer; nothing was exported.');
    assert.deepEqual([r.body.cap, r.body.matches], [1000, 1001]);
    noFile(r, 'over the cap');
  }
});

test('export: nothing selected, nothing left, a malformed request and an unreadable store each refuse with a code and no file', async () => {
  const world = exportWorld();
  const cases: Array<[string, unknown, number, string]> = [
    ['empty selection', selection([]), 400, 'selection_empty'],
    ['nothing writable', selection(SELECTIONS['nothing writable']), 409, 'nothing_to_export'],
    ['not a list', selection('exp-l00'), 400, 'invalid_selection'],
    ['no uids', { scope: 'selection' }, 400, 'invalid_selection'],
    ['a uid that is no text', selection(['exp-l00', 7]), 400, 'invalid_selection'],
    ['a uid inside a list', selection(['exp-l01', ['exp-l00']]), 400, 'invalid_selection'],
    ['an empty uid', selection(['exp-l00', '']), 400, 'invalid_selection'],
    ['a uid too long', selection(['u'.repeat(65)]), 400, 'invalid_selection'],
    ['no scope', { uids: ['exp-l00'] }, 400, 'invalid_export_scope'],
    ['an unknown scope', { scope: 'page', uids: ['exp-l00'] }, 400, 'invalid_export_scope'],
    ['not JSON', 'scope=selection', 400, 'invalid_json'],
    ['JSON null', 'null', 400, 'body_not_object'],
    ['every match, part 2', { scope: 'all', uids: ['exp-l00'] }, 400, 'export_scope_not_available'],
  ];
  for (const [label, body, status, code] of cases) {
    const r = await post(world.env, body);
    assert.equal(r.status, status, `${label}: ${r.text}`);
    assert.equal(r.body.error, code, label);
    assert.match(r.body.message, /^[A-Z].*\.$/, `${label}: a sentence`);
    noFile(r, label);
  }
  const gone = await post(world.env, selection(SELECTIONS['nothing writable']));
  assert.deepEqual(gone.body.omitted, { withdrawn: 2, missing: 1 });
  assert.equal((await post(world.env, selection(['u'.repeat(64), 'exp-l00']))).status, 200, '64 characters is a uid');
  // A read that fails says so; it is never an empty file or a list of missing companies.
  world.db.exec('DROP TABLE research_record_names');
  const failed = await post(world.env, selection(['exp-l00']));
  assert.equal(failed.status, 503);
  assert.equal(failed.body.error, 'company_export_unreadable');
  assert.doesNotMatch(failed.text, /research_record_names|SQLITE|no such table/i, 'no database text reaches the page');
  noFile(failed, 'unreadable');
});

test('export: a refused account gets the list\'s own 403 whatever it sends, before anything is read', async () => {
  const env = fixture();
  const list = await call(env, DIRECTORY, 'no licence');
  assert.equal(list.status, 403);
  // With the directory's tables out of reach the answer is the same, so nothing is read first.
  const blind = { ...env, DB: { prepare: (sql: string) => { assert.doesNotMatch(sql, /research_/, sql); return env.DB.prepare(sql); }, batch: () => assert.fail('no read') } };
  for (const body of [selection(['exp-l00']), selection([MISSING]), selection([]), { scope: 'all' }, 'not json']) {
    const r = await post(blind, body, 'no licence');
    assert.equal(r.status, 403, JSON.stringify(body));
    assert.deepEqual(r.body, list.body, JSON.stringify(body));
    noFile(r, JSON.stringify(body));
  }
  for (const who of Object.keys(ACCOUNTS).filter((w) => w !== 'no licence')) {
    assert.equal((await post(env, selection(['exp-l00']), who)).status, 200, who);
  }
  const unsigned = await app.fetch(new Request(`http://t${EXPORT}`, { method: 'POST', body: JSON.stringify(selection(['exp-l00'])) }), env, { waitUntil() {}, passThroughOnException() {} } as any);
  assert.equal(unsigned.status, 401, 'signed out');
});

test('export: a review placed after the picking decides the row, and a uid is bound, never SQL', async () => {
  const world = exportWorld();
  world.review('exp-l05', 'held');
  world.review('exp-l06', 'withdrawn');
  world.remove('exp-l07');
  const r = await post(world.env, selection(['exp-l05', 'exp-l06', 'exp-l07', 'exp-l08']));
  assert.deepEqual(parseCsv(r.text).slice(1).map((x) => [x[0], x[9]]), [['exp-l05', 'held'], ['exp-l08', NOT_RECORDED]]);
  assert.deepEqual(JSON.parse(r.header('X-Export-Omitted')!), { withdrawn: 1, missing: 1 });
  const quoted = await post(world.env, selection(["') OR 1=1 --", 'exp-l08']));
  assert.deepEqual([quoted.header('X-Export-Rows'), quoted.header('X-Export-Omitted')], ['1', '{"missing":1}']);
});

test('export: a full selection is two statements with one bound value each, inside D1\'s limits', async () => {
  const world = sizedWorld(COMPANY_EXPORT_ROW_CAP);
  const binds: number[] = [];
  const DB = {
    prepare(sql: string) {
      const st = world.env.DB.prepare(sql);
      if (!/research_/.test(sql)) return st;
      return { bind: (...v: unknown[]) => { binds.push(v.length); return st.bind(...v); } };
    },
    batch: (all: unknown[]) => world.env.DB.batch(all),
  };
  const r = await post({ ...world.env, DB }, selection([...world.listed()]));
  assert.equal(r.status, 200, r.text.slice(0, 200));
  assert.deepEqual(binds, [1, 1]);
});

// Every match (part 2). Each waits on #7830's criteria builder; the expected file, headers, file name and refusals are
// already worked in research_company_export_reference_7831.test.ts.
test.todo('export: scope=all writes every match of the list criteria (the walks above), held records left out by default and counted in a response header (#7830)');
test.todo('export: scope=all over the row cap refuses with the cap and the match count and writes no file (#7830)');
// From #7829 (D7829 "The markers"): an unfiltered list's `total` is the stored summary's count, which a direct batch import
// does not move until the admin recompute, and a read during a recompute answers from the stored one. So every match
// counts the rows it would write, in the same read; it never checks its cap against the list's `total`.
test.todo('export: scope=all with no filter counts its own rows for the cap and the total header; a row inserted after the stored summary (no marker moved) is counted and written (#7830)');
test.todo('export: scope=all carries its own criteria, echoed in the response headers, so a filter changed while the file is prepared does not change what it holds (#7830)');
