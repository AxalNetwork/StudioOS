/**
 * D7859 (#7859): capability search over sourced company facts — GET /api/research/company-facts/search.
 *
 * Every company, publisher, page and person here is invented (`.invalid` addresses, `synthetic.example`
 * pages, fictional names). The directory, review and facts tables are emptied first so the counts are the
 * fixture's alone.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_company_capability_search_7859.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import router, { mount } from '../src/routes/research_company_facts.ts';
import research from '../src/routes/research.ts';

const SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const FOUNDER = 785901;
const INVESTOR = 785902;

// Served companies, in the order name (case-insensitive) then uid puts them.
const ALDER_A = 'synthetic-7859-alder-a';
const ALDER_B = 'synthetic-7859-alder-b';
const ASPEN = 'synthetic-7859-aspen';
const BIRCH = 'synthetic-7859-birch';
const COBALT = 'synthetic-7859-cobalt';
const DUNMORE = 'synthetic-7859-dunmore';
const ESKER = 'synthetic-7859-esker';
const SERVED = 7;
// Not served by the directory rows: never returned, never counted.
const HELD = 'synthetic-7859-held';
const WITHDRAWN = 'synthetic-7859-withdrawn';

function company(db: DatabaseSync, uid: string, name: string) {
  db.prepare(
    `INSERT INTO research_company_directory(uid,name,website,country,source_url,source_name,source_license,as_of)
     VALUES (?,?,'https://synthetic.example','Portugal','https://synthetic.example/source','Synthetic directory','Synthetic terms','2026-10-01')`,
  ).run(uid, name);
}

let seq = 0;
function fact(db: DatabaseSync, uid: string, over: Record<string, string | null> = {}) {
  const row = {
    attribute: 'capability',
    state: 'found',
    value: 'Synthetic value',
    passage: 'A synthetic passage.',
    replaced_by_key: null,
    conflicts_with_key: null,
    fact_key: `k-${++seq}`,
    ...over,
  };
  db.prepare(
    `INSERT INTO research_company_facts(company_uid,fact_key,attribute,value,statement_type,source_url,publisher,passage,
       retrieved_at,reviewed_at,reviewed_by,state,conflicts_with_key,replaced_by_key,manifest_name)
     VALUES (?,?,?,?,'company_statement','https://synthetic.example/page',?,?,'2026-11-02','2026-11-20','Synthetic reviewer',?,?,?,'fixture-7859')`,
  ).run(uid, row.fact_key, row.attribute, row.value, 'Synthetic site', row.passage, row.state, row.conflicts_with_key, row.replaced_by_key);
}
const absence = (state: string) => ({ state, value: null, passage: null });

function fixture({ facts = true } = {}) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec('DELETE FROM research_company_facts; DELETE FROM research_company_reviews; DELETE FROM research_company_directory;');
  db.exec(`INSERT INTO users(id,email,name,role,is_active) VALUES
    (${FOUNDER},'7859-founder@example.invalid','Synthetic founder','founder',1),
    (${INVESTOR},'7859-investor@example.invalid','Synthetic investor','investor',1)`);
  // Inserted out of order, so an order by id or insertion would show.
  company(db, ESKER, 'Eskerfield Synthetic Freight');
  company(db, ALDER_B, 'Alder Synthetic Logistics');
  company(db, BIRCH, 'Birchwick Synthetic Commerce');
  company(db, ASPEN, 'aspen synthetic routing');
  company(db, ALDER_A, 'Alder Synthetic Logistics');
  company(db, COBALT, 'Cobalt Synthetic Labs');
  company(db, DUNMORE, 'Dunmore Synthetic Works');
  company(db, HELD, 'Aardvark Held Synthetic');
  company(db, WITHDRAWN, 'Abbey Withdrawn Synthetic');
  db.exec(`INSERT INTO research_company_reviews(uid,status,reason_code,reviewer,reviewed_on) VALUES
    ('${HELD}','held','quality_hold',1,'2026-11-01'),
    ('${WITHDRAWN}','withdrawn','source_withdrawn',1,'2026-11-01')`);
  if (facts) {
    fact(db, ESKER, { state: 'outdated', value: 'Route planning for freight', replaced_by_key: null });
    fact(db, ALDER_B, { value: 'Route planning for courier fleets' });
    fact(db, ALDER_B, { attribute: 'product', value: 'Route planning suite' });
    fact(db, BIRCH, { value: 'Rerouted deliveries and shipping' });
    fact(db, ASPEN, { value: 'Route-planning, for city couriers', fact_key: 'aspen-cap' });
    fact(db, ASPEN, { attribute: 'use_case', value: 'Night deliveries', fact_key: 'aspen-use', conflicts_with_key: 'aspen-cap' });
    fact(db, ALDER_A, { value: 'Fleet ROUTE PLANNING' });
    fact(db, COBALT, absence('not_found'));
    fact(db, DUNMORE, { attribute: 'product', value: 'Route planning kits' });
    fact(db, HELD, { value: 'Route planning held' });
    fact(db, WITHDRAWN, { value: 'Route planning withdrawn' });
  }
  const app = new Hono().route(mount.path, router).route('/api/research', research);
  app.onError((e, c) => c.json({ detail: e.message === 'Unauthorized' ? 'Unauthorized' : 'Unavailable' }, e.message === 'Unauthorized' ? 401 : 500));
  return { db, app, env: { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any };
}
type F = ReturnType<typeof fixture>;
async function call(f: F, who: number | null, path: string) {
  const headers: Record<string, string> = {};
  if (who)
    headers.Authorization = `Bearer ${await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET))}`;
  return f.app.request(`/api/research${path}`, { headers }, f.env);
}
async function search(f: F, qs: string) {
  const res = await call(f, FOUNDER, `/company-facts/search?${qs}`);
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()) as any;
}
const uids = (body: any) => body.items.map((i: any) => i.uid);

test('only found facts support: an absence and an outdated fact are recorded, not matches', async () => {
  const f = fixture();
  try {
    const body = await search(f, 'attribute=capability');
    assert.deepEqual(uids(body), [ALDER_A, ALDER_B, ASPEN, BIRCH]);
    assert.deepEqual(body.counts, { served: SERVED, matches: 4, recorded_not_supporting: 2, needs_research: 1 });
    for (const item of body.items) for (const x of item.facts) assert.equal(x.state, 'found');
  } finally {
    f.db.close();
  }
});

test('a term matches whole terms of the normalised value, never a substring', async () => {
  const f = fixture();
  try {
    const body = await search(f, `attribute=capability&term=${encodeURIComponent('  ROUTE   planning ')}`);
    assert.deepEqual(uids(body), [ALDER_A, ALDER_B, ASPEN]);
    assert.equal(body.normalized_term, 'route planning');
    assert.deepEqual(body.counts, { served: SERVED, matches: 3, recorded_not_supporting: 3, needs_research: 1 });
    // "route" is a whole term of "Route planning" but only part of "Rerouted".
    assert.deepEqual(uids(await search(f, 'attribute=capability&term=route')), [ALDER_A, ALDER_B, ASPEN]);
    // "rout" is part of "route" and nothing else.
    const part = await search(f, 'attribute=capability&term=rout');
    assert.deepEqual(part.items, []);
    assert.deepEqual(part.counts, { served: SERVED, matches: 0, recorded_not_supporting: 6, needs_research: 1 });
    assert.deepEqual(uids(await search(f, 'attribute=capability&term=deliveries')), [BIRCH]);
  } finally {
    f.db.close();
  }
});

test('each result carries its supporting fact and source, conflicts marked, and never who reviewed', async () => {
  const f = fixture();
  try {
    const body = await search(f, 'attribute=capability&term=route');
    const aspen = body.items.find((i: any) => i.uid === ASPEN);
    assert.equal(aspen.name, 'aspen synthetic routing');
    assert.equal(aspen.facts.length, 1);
    const [x] = aspen.facts;
    assert.equal(x.value, 'Route-planning, for city couriers');
    assert.equal(x.attribute, 'capability');
    assert.equal(x.source.url, 'https://synthetic.example/page');
    assert.equal(x.source.publisher, 'Synthetic site');
    assert.equal(x.source.passage, 'A synthetic passage.');
    assert.deepEqual(x.conflicts_with, ['aspen-use']);
    assert.doesNotMatch(JSON.stringify(body), /Synthetic reviewer|reviewed_by|manifest_name/);
    // No fit, rank or score on a result: a company, its name and its supporting facts.
    for (const item of body.items) assert.deepEqual(Object.keys(item), ['uid', 'name', 'facts']);
    // A product fact is not a capability fact.
    assert.ok(!uids(body).includes(DUNMORE));
  } finally {
    f.db.close();
  }
});

test('with no facts stored: no companies, and every served company needs research', async () => {
  const f = fixture({ facts: false });
  try {
    const body = await search(f, 'attribute=capability&term=route');
    assert.deepEqual(body.items, []);
    assert.deepEqual(body.counts, { served: SERVED, matches: 0, recorded_not_supporting: 0, needs_research: SERVED });
  } finally {
    f.db.close();
  }
});

test('ordered by name then uid, paged, with the default page and the cap', async () => {
  const f = fixture();
  try {
    assert.deepEqual(uids(await search(f, 'attribute=capability&limit=2')), [ALDER_A, ALDER_B]);
    const second = await search(f, 'attribute=capability&limit=2&offset=2');
    assert.deepEqual(uids(second), [ASPEN, BIRCH]);
    assert.equal(second.counts.matches, 4);
    assert.deepEqual([second.limit, second.offset], [2, 2]);
    for (const bad of ['limit=101', 'limit=0', 'offset=-1', 'limit=ten']) {
      const res = await call(f, FOUNDER, `/company-facts/search?attribute=capability&${bad}`);
      assert.equal(res.status, 400, bad);
      assert.equal(((await res.json()) as any).error, 'capability_search_query_invalid', bad);
    }
    assert.equal((await search(f, 'attribute=capability&limit=100')).limit, 100);
    for (let i = 0; i < 30; i++) {
      const uid = `synthetic-7859-many-${String(i).padStart(2, '0')}`;
      company(f.db, uid, `Zeta Synthetic ${String(i).padStart(2, '0')}`);
      fact(f.db, uid, { value: 'Route planning' });
    }
    const first = await search(f, 'attribute=capability&term=route');
    assert.equal(first.items.length, 25);
    assert.equal(first.limit, 25);
    assert.equal(first.counts.matches, 33);
    const all = await search(f, 'attribute=capability&term=route&limit=100');
    assert.equal(all.items.length, 33);
    assert.deepEqual(uids(all).slice(0, 4), [ALDER_A, ALDER_B, ASPEN, 'synthetic-7859-many-00']);
  } finally {
    f.db.close();
  }
});

test("an account the Companies rule refuses gets the profile's refusal; an unserved record is never returned", async () => {
  const f = fixture();
  try {
    const profile = await call(f, INVESTOR, `/company-directory/${ALDER_A}`);
    assert.equal(profile.status, 403);
    const refusal = await profile.json();
    for (const qs of ['attribute=capability', 'attribute=sector']) {
      assert.equal((await call(f, null, `/company-facts/search?${qs}`)).status, 401);
      const res = await call(f, INVESTOR, `/company-facts/search?${qs}`);
      assert.equal(res.status, 403, qs);
      assert.deepEqual(await res.json(), refusal);
    }
    const body = await search(f, 'attribute=capability&term=route');
    assert.doesNotMatch(JSON.stringify(body), /synthetic-7859-held|synthetic-7859-withdrawn|held|withdrawn/i);
  } finally {
    f.db.close();
  }
});

test('a failed read is a 503, never an empty list or a zero count', async () => {
  for (const table of ['research_company_facts', 'research_company_reviews']) {
    const f = fixture();
    try {
      f.db.exec(`DROP TABLE ${table}`);
      const res = await call(f, FOUNDER, '/company-facts/search?attribute=capability');
      assert.equal(res.status, 503, table);
      const body: any = await res.json();
      assert.equal(body.error, 'capability_search_unreadable');
      assert.equal(body.items, undefined);
      assert.equal(body.counts, undefined);
    } finally {
      f.db.close();
    }
  }
});

test('an attribute outside the closed list, or none, is a 400 with its code', async () => {
  const f = fixture();
  try {
    for (const qs of ['attribute=sector', '', 'attribute=Capability', 'term=route']) {
      const res = await call(f, FOUNDER, `/company-facts/search?${qs}`);
      assert.equal(res.status, 400, qs);
      const body: any = await res.json();
      assert.equal(body.error, 'capability_search_attribute_unknown', qs);
      assert.equal(body.field, 'attribute');
      assert.equal(body.items, undefined);
    }
    const blank = await call(f, FOUNDER, `/company-facts/search?attribute=capability&term=${encodeURIComponent('--!')}`);
    assert.equal(blank.status, 400);
    assert.equal(((await blank.json()) as any).error, 'capability_search_query_invalid');
    assert.equal((await search(f, 'attribute=use_case')).counts.matches, 1);
  } finally {
    f.db.close();
  }
});

test('one company with two supporting facts is one result, counted once, with only the facts that hold the term', async () => {
  const f = fixture();
  try {
    fact(f.db, ALDER_A, { value: 'Route planning for vans', fact_key: 'alder-a-2' });
    fact(f.db, ALDER_A, { value: 'Warehouse slotting', fact_key: 'alder-a-3' });
    const body = await search(f, 'attribute=capability&term=route');
    assert.deepEqual(uids(body), [ALDER_A, ALDER_B, ASPEN], 'the company appears once');
    const alder = body.items.find((i: any) => i.uid === ALDER_A);
    assert.deepEqual(alder.facts.map((x: any) => x.value), ['Fleet ROUTE PLANNING', 'Route planning for vans']);
    assert.deepEqual(body.counts, { served: SERVED, matches: 3, recorded_not_supporting: 3, needs_research: 1 });
    const all = await search(f, 'attribute=capability');
    assert.equal(all.items.find((i: any) => i.uid === ALDER_A).facts.length, 3, 'with no term every found fact supports');
    assert.equal(all.counts.matches, 4);
  } finally {
    f.db.close();
  }
});

test('a source unavailable or not offered when checked is recorded, never a match; the counts add up to the served companies', async () => {
  const f = fixture();
  try {
    fact(f.db, COBALT, { ...absence('source_unavailable') });
    fact(f.db, DUNMORE, { ...absence('not_offered') });
    for (const qs of ['attribute=capability', 'attribute=capability&term=route', 'attribute=capability&term=rout']) {
      const body = await search(f, qs);
      assert.ok(!uids(body).includes(COBALT) && !uids(body).includes(DUNMORE), qs);
      const c = body.counts;
      assert.equal(c.matches + c.recorded_not_supporting + c.needs_research, c.served, qs);
      assert.equal(c.needs_research, 0, `${qs}: every served company now has a capability row`);
    }
  } finally {
    f.db.close();
  }
});

test('when the served count disagrees with the facts read, the answer is a 503, never a wrong count', async () => {
  const f = fixture();
  const real = f.env.DB;
  f.env.DB = {
    ...real,
    prepare(sql: string) {
      const stmt = real.prepare(sql);
      if (!/^SELECT COUNT\(\*\) AS n FROM/.test(sql)) return stmt;
      return { ...stmt, first: async () => ({ n: 1 }), bind: () => stmt };
    },
  };
  try {
    const res = await call(f, FOUNDER, '/company-facts/search?attribute=capability');
    assert.equal(res.status, 503);
    const body: any = await res.json();
    assert.equal(body.error, 'capability_search_unreadable');
    assert.equal(body.counts, undefined);
  } finally {
    f.db.close();
  }
});

test('D7824: the access register names every route this file mounts, the search included', async () => {
  const { COMPANY_PROJECTIONS } = await import('../src/services/researchCompanyReadAccess.ts');
  const { default: facts, mount } = await import('../src/routes/research_company_facts.ts');
  const mounted = [...new Set(facts.routes.filter((r: any) => r.method !== 'ALL').map((r: any) => `${r.method} ${mount.path}${r.path}`))].sort();
  const registered = COMPANY_PROJECTIONS.filter((p) => p.file === 'routes/research_company_facts.ts');
  assert.ok(mounted.includes('GET /api/research/company-facts/search'));
  assert.deepEqual(registered.flatMap((p) => p.routes).sort(), mounted);
  assert.deepEqual([...new Set(registered.map((p) => p.rule))], ['companies']);
});
