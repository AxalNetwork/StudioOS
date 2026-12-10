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
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_company_export_contract_7831.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import research from '../src/routes/research.ts';
import { SORTS } from '../src/services/researchCompanyDirectory.ts';

const SECRET = 'unit-company-export-contract-7831-0123';

const ACCOUNTS: Record<string, { id: number; role: string; extra: string[] }> = {
  admin: { id: 931, role: 'admin', extra: [] },
  Founder: { id: 932, role: 'founder', extra: [] },
  'no licence': { id: 933, role: 'exploring', extra: [] },
};

type Rec = { uid: string; name: string; country: string | null; founded: number | null; funding: number | null; currency: string | null };

/** 41 listed records. Ties on purpose: case-only name twins, equal names, missing founded years, two currencies. */
function listedRecords(): Rec[] {
  const out: Rec[] = [];
  for (let i = 0; i < 35; i++) {
    const n = String(i).padStart(2, '0');
    out.push({
      uid: `exp-l${n}`,
      name: `Sample Co ${String.fromCharCode(65 + (i % 9))}`, // nine names shared four times over
      country: i % 3 === 0 ? 'Germany' : i % 3 === 1 ? 'France' : null,
      founded: i % 4 === 0 ? null : 2000 + (i % 5),
      funding: i % 5 === 0 ? null : (i % 6) * 1_000_000,
      currency: i % 5 === 0 ? null : i % 2 ? 'USD' : 'EUR',
    });
  }
  out.push({ uid: 'exp-l35', name: 'alpha twin', country: 'Germany', founded: 2010, funding: null, currency: null });
  out.push({ uid: 'exp-l36', name: 'Alpha Twin', country: 'Germany', founded: 2010, funding: null, currency: null });
  out.push({ uid: 'exp-l37', name: 'ALPHA TWIN', country: 'Germany', founded: 2010, funding: null, currency: null });
  out.push({ uid: 'exp-l38', name: '=Formula Start', country: null, founded: null, funding: null, currency: null });
  out.push({ uid: 'exp-l39', name: 'Zeta', country: 'France', founded: 1999, funding: 5, currency: 'USD' });
  out.push({ uid: 'exp-l40', name: 'Zeta', country: 'France', founded: 1999, funding: 5, currency: 'USD' });
  return out;
}

const REVIEWED: Record<string, 'held' | 'withdrawn' | 'excluded'> = {
  'exp-h0': 'held', 'exp-h1': 'held', 'exp-h2': 'held',
  'exp-w0': 'withdrawn', 'exp-w1': 'withdrawn',
  'exp-x0': 'excluded', 'exp-x1': 'excluded',
};
const REASON = { held: 'quality_hold', withdrawn: 'source_withdrawn', excluded: 'out_of_scope' } as const;
const LISTED = listedRecords();
const LISTED_UIDS = new Set(LISTED.map((r) => r.uid));

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec('DELETE FROM research_company_directory');
  const user = db.prepare('INSERT INTO users (id, email, name, role, spinout_lab_active) VALUES (?, ?, ?, ?, 0)');
  for (const [who, a] of Object.entries(ACCOUNTS)) user.run(a.id, `a${a.id}@example.test`, `Sample ${who}`, a.role);
  const add = db.prepare(`INSERT INTO research_company_directory
      (uid, name, website, country, founded_year, sector, funding_total, funding_currency, source_name, source_url, as_of)
      VALUES (?, ?, ?, ?, ?, 'robotics', ?, ?, 'Synthetic Registry A', 'https://example.test/source', '2026-09-30')`);
  for (const r of LISTED) add.run(r.uid, r.name, `https://${r.uid}.example`, r.country, r.founded, r.funding, r.currency);
  // Records under review share a name with listed ones, so a filter on the name would find them if the list leaked.
  for (const u of Object.keys(REVIEWED)) add.run(u, 'Sample Co A', `https://${u}.example`, 'Germany', 2001, 1_000_000, 'USD');
  const put = db.prepare(`INSERT INTO research_company_reviews (uid, status, reason_code, reviewer, reviewed_on) VALUES (?, ?, ?, 931, '2026-11-20')`);
  for (const [u, s] of Object.entries(REVIEWED)) put.run(u, s, REASON[s]);
  return { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
}

const app = new Hono<any>().route('/api/research', research);
app.onError((error, c) => c.json({ detail: error.message }, error.message === 'Unauthorized' ? 401 : 500));

async function call(env: any, path: string, who: string) {
  const a = ACCOUNTS[who];
  const token = await new SignJWT({ user_id: a.id, role: a.role }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const res = await app.fetch(new Request(`http://t${path}`, { headers: { Authorization: `Bearer ${token}` } }), env,
    { waitUntil() {}, passThroughOnException() {} } as any);
  return { status: res.status, body: await res.json() as any };
}

/** Every page of one query at `limit`, as the export would read every match. */
async function walk(env: any, query: string, limit: number, who = 'Founder') {
  const uids: string[] = [];
  let total = -1;
  for (let offset = 0; ; offset += limit) {
    const r = await call(env, `/api/research/company-directory?${query}&limit=${limit}&offset=${offset}`, who);
    assert.equal(r.status, 200, `page at ${offset}: ${JSON.stringify(r.body)}`);
    if (total < 0) total = r.body.total;
    assert.equal(r.body.total, total, 'total does not change between pages');
    uids.push(...r.body.items.map((i: any) => i.uid));
    if (r.body.items.length < limit) break;
  }
  return { uids, total };
}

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
    const one = await call(env, `/api/research/company-directory?sort=${encodeURIComponent(sort)}&limit=100`, 'Founder');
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
  const cases: Array<[string, (r: Rec) => boolean]> = [
    ['country=Germany', (r) => r.country === 'Germany'],
    ['q=twin', (r) => r.name.toLowerCase().includes('twin')],
    ['founded_from=2002&founded_to=2003', (r) => r.founded != null && r.founded >= 2002 && r.founded <= 2003],
    ['has=funding', (r) => r.funding != null],
    ['q=sample%20co%20a', (r) => r.name === 'Sample Co A'],
  ];
  for (const [query, keep] of cases) {
    const want = new Set(LISTED.filter(keep).map((r) => r.uid));
    const { uids, total } = await walk(env, query, 3);
    assert.equal(total, want.size, `${query}: total`);
    assert.deepEqual(new Set(uids), want, `${query}: rows`);
  }
});

test('selection: a selected uid reads its own state; held says so, withdrawn and excluded serve nothing', async () => {
  const env = fixture();
  const listed = await call(env, '/api/research/company-directory/exp-l05', 'Founder');
  assert.equal(listed.status, 200);
  assert.equal(listed.body.item.review_status, 'not_recorded');
  for (const u of ['exp-h0', 'exp-h1', 'exp-h2']) {
    const r = await call(env, `/api/research/company-directory/${u}`, 'Founder');
    assert.equal(r.status, 200, `${u} opens`);
    assert.equal(r.body.item.review_status, 'held', `${u} carries its status`);
    assert.ok(r.body.item.review_reason, `${u} carries its reason`);
  }
  for (const u of ['exp-w0', 'exp-w1', 'exp-x0', 'exp-x1', 'exp-missing']) {
    const r = await call(env, `/api/research/company-directory/${u}`, 'Founder');
    assert.equal(r.status, 404, `${u}: no values`);
    assert.equal(r.body.item, undefined, `${u}: no record`);
  }
});

test('scope: a refused account gets one 403 for the list and for every uid, whatever the record', async () => {
  const env = fixture();
  const list = await call(env, '/api/research/company-directory', 'no licence');
  assert.equal(list.status, 403);
  const bodies = new Set<string>([JSON.stringify(list.body)]);
  for (const u of ['exp-l00', 'exp-h0', 'exp-w0', 'exp-x0', 'exp-missing']) {
    const r = await call(env, `/api/research/company-directory/${u}`, 'no licence');
    assert.equal(r.status, 403, `${u}`);
    bodies.add(JSON.stringify(r.body));
  }
  assert.equal(bodies.size, 1, 'one refusal body, so no record is confirmed or denied');
  for (const who of ['admin', 'Founder']) {
    assert.equal((await call(env, '/api/research/company-directory', who)).status, 200, `${who} is admitted`);
  }
});

test('row cap: a page holds at most 100 and a larger limit is refused, never clamped; total ignores limit', async () => {
  const env = fixture();
  const over = await call(env, '/api/research/company-directory?limit=101', 'Founder');
  assert.equal(over.status, 400);
  assert.equal(over.body.field, 'limit');
  const totals = new Set<number>();
  for (const limit of [1, 25, 100]) {
    const r = await call(env, `/api/research/company-directory?limit=${limit}`, 'Founder');
    assert.equal(r.body.items.length, Math.min(limit, LISTED.length));
    totals.add(r.body.total);
  }
  assert.deepEqual([...totals], [LISTED.length], 'the count a cap is checked against is total, not a page');
});

// The export route (#7831), once #7830 exports the criteria builder. Each todo is #7831's acceptance, word for word
// where the issue gives the words.
test.todo('export: scope=selection writes the selected uids only; a held one carries its status; withdrawn, excluded and missing ones are counted in a response header, never written');
test.todo('export: scope=all writes every match of the list criteria (the walks above), held records left out by default and counted in a response header');
test.todo('export: over the row cap (one named constant) the route refuses with its code and a sentence that states the cap and the match count, and writes no file');
// From #7829 (branch 99225d5224, D7829 "The markers"): an unfiltered list's `total` is the stored summary's count, which a
// direct batch import does not move until the admin recompute, and a read during a recompute answers from the stored one.
// So the export counts the rows it would write, in the same read; it never checks its cap against the list's `total`.
test.todo('export: scope=all with no filter counts its own rows for the cap and the total header; a row inserted after the stored summary (no marker moved) is counted and written');
test.todo('export: the header row is line 1; scope, row count and date are in the file name; scope, criteria and total are in response headers');
test.todo('export: "=Formula Start" (exp-l38) is written formula-safe by #7811\'s helper; no cell is blank (Not recorded or the named state)');
test.todo('export: the refused account gets the same 403 as the list, and the route has its decision in #7824\'s enumeration test and its row in the access matrix');
