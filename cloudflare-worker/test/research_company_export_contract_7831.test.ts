/**
 * D7831 (#7831), fixtures ahead of the route: the served-row contract the Companies export will stand on, pinned
 * against the directory list and profile as #7824 (PR #10100) leaves them. The export route itself waits for #7830's
 * criteria builder; its own assertions are listed below as `todo`, each with the acceptance #7831 states.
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
 *                     depend on `limit`. The export counts its own rows for its cap (see the todo below: from #7829 an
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
 *                     column but Review status (profile only) and Tracked market (#7830).
 *
 * The world, the selections, the filter cases and the walks are the fixture pack `_company_export_fixture_7831.ts`,
 * which imports no router; this file brings the research router, as the export route's own test will.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_company_export_contract_7831.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import research from '../src/routes/research.ts';
import { SORTS } from '../src/services/researchCompanyDirectory.ts';
import {
  DIRECTORY, EXPORT_COLUMNS, FILTER_CASES, INTERNAL_REVIEW_FIELDS, LISTED, LISTED_UIDS, MISSING, REVIEWED, SELECTIONS,
  caller, capCases, expectedMatches, exportWorld, partitionSelection, sizedWorld, walk as walkPages, walkWithChange,
} from './_company_export_fixture_7831.ts';

// The test brings the router; the fixture pack (`_company_export_fixture_7831.ts`) imports none.
const app = new Hono<any>().route('/api/research', research);
app.onError((error, c) => c.json({ detail: error.message }, error.message === 'Unauthorized' ? 401 : 500));
const call = caller(app);
const fixture = () => exportWorld().env;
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
    assert.equal(p.written.length + left.withdrawn.length + left.excluded.length + left.missing.length + left.repeated.length,
      uids.length, `${name}: every selected uid is written or counted`);
  }
  assert.deepEqual(partitionSelection(SELECTIONS['every kind']).leftOut,
    { withdrawn: ['exp-w0'], excluded: ['exp-x1'], missing: [MISSING], repeated: ['exp-l10'] });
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
  assert.deepEqual(p.leftOut.excluded, ['exp-l06']);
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

test('columns: every column served by the list is on each list item; review status is on the profile only', async () => {
  const env = fixture();
  const items = (await call(env, `${DIRECTORY}?limit=100`, 'Founder')).body.items;
  for (const c of EXPORT_COLUMNS.filter((c) => c.served === 'list')) {
    assert.ok(items.every((i: any) => Object.hasOwn(i, c.field!)), `${c.heading} (${c.field})`);
  }
  // So an all-matches export cannot write Review status from the list rows alone; a listed record can still be
  // 'admitted' (or have no review). Raised with S16 (#7830) and S13.
  assert.ok(items.every((i: any) => !Object.hasOwn(i, 'review_status')), 'the list does not serve review_status');
  assert.ok(items.every((i: any) => i.as_of === null || /^\d{4}-\d{2}-\d{2}$/.test(i.as_of)), 'source date is a calendar day');
});

// The export route (#7831), once #7830 exports the criteria builder. Each todo is #7831's acceptance, word for word
// where the issue gives the words. Each becomes `assert.deepEqual(exportProblems(reply, referenceExport(...)), [])`:
// the expected file, headers, file name and refusals are already worked and checked in
// research_company_export_reference_7831.test.ts, so the route test only supplies the reply.
test.todo('export: scope=selection writes the selected uids only; a held one carries its status; withdrawn, excluded and missing ones are counted in a response header, never written');
test.todo('export: scope=all writes every match of the list criteria (the walks above), held records left out by default and counted in a response header');
test.todo('export: over the row cap (one named constant) the route refuses with its code and a sentence that states the cap and the match count, and writes no file');
// From #7829 (branch 99225d5224, D7829 "The markers"): an unfiltered list's `total` is the stored summary's count, which a
// direct batch import does not move until the admin recompute, and a read during a recompute answers from the stored one.
// So the export counts the rows it would write, in the same read; it never checks its cap against the list's `total`.
test.todo('export: scope=all with no filter counts its own rows for the cap and the total header; a row inserted after the stored summary (no marker moved) is counted and written');
test.todo('export: the header row is line 1; scope, row count and date are in the file name; scope, criteria and total are in response headers');
test.todo('export: "=Formula Start" (exp-l38) is written formula-safe by #7811\'s helper; no cell is blank (Not recorded or the named state)');
test.todo('export: an empty selection (no uids) is refused with its code and writes no file; RCT-03 does not draw it (asked of S09, #7848)');
test.todo('export: the request carries its own criteria and scope, echoed in the response headers, so a filter changed while the file is prepared does not change what it holds');
test.todo('export: a selection longer than the row cap is refused as scope=all is, stating the cap and the count');
test.todo('export: the refused account gets the same 403 as the list, and the route has its decision in #7824\'s enumeration test and its row in the access matrix');
