/**
 * D10112 (#10112) — option A of #7844: the fund-directory routes pass the caller's own access decision
 * (`viewerOf(user)`, D7826) to `listDirectory` and, through `getFund`, to the profile's vehicle history. An admitted
 * account (here a founder) sees a company-linked organisation; an account that is not admitted (an investor) still
 * does not, and nothing derived from the company reaches it. `capRelReads.ts` passes no viewer, so it still reads
 * as not admitted.
 *
 * Through the mounted route with a signed token. Real schema (`loadSchema`). Every fund, organisation, company,
 * source and account here is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/research_fund_directory_viewer_10112.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import research from '../src/routes/research.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';

const SECRET = 'unit-research-fund-viewer-10112-0123456789ab';
const LIST = 'Synthetic Sorrel Fund Index';
const FOUNDER = 811;
const INVESTOR = 812;

// uid, name, kind
const FUNDS: Array<[string, string, string]> = [
  ['sorrel-mgr', 'Sorrel Partners', 'manager'],  // org SM: fund_manager, no company link; manages SV
  ['sorrel-i', 'Sorrel Fund I', 'vehicle'],      // org SV
  ['heron-mgr', 'Heron Capital', 'manager'],     // org HM: fund_manager, confirmed link to a served company; manages HV
  ['heron-i', 'Heron Fund I', 'vehicle'],        // org HV: its own organisation has no company link
];

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  for (const t of ['research_fund_observation_terms', 'research_fund_observations', 'research_fund_vehicle_facts', 'research_fund_directory_uid_moves',
    'research_fund_directory_reports', 'research_fund_directory', 'research_fund_sources', 'research_company_reviews', 'research_company_directory',
    'research_record_names', 'research_organization_relationships', 'research_organization_record_links', 'research_organization_roles',
    'research_organizations', 'account_licences']) {
    db.exec(`DELETE FROM ${t}`);
  }
  db.exec(`INSERT INTO users (id,email,name,role) VALUES (${FOUNDER},'founder@example.test','Founder','founder'),
    (${INVESTOR},'investor@example.test','Investor','investor')`);
  db.exec(`INSERT INTO research_fund_sources (source_name,title,terms_status,evidence,verdict,verdict_reason,reviewed_on)
    VALUES ('${LIST}','Sorrel','not found','x','cite only','x','2026-11-01')`);
  const ins = db.prepare(`INSERT INTO research_fund_directory (uid,name,website,source_name,source_url,as_of,record_kind)
    VALUES (?,?,'https://fund.example.test',?,'https://list.example.test','2026-11-01',?)`);
  for (const [uid, name, kind] of FUNDS) ins.run(uid, name, LIST, kind);
  db.exec(`INSERT INTO research_company_directory(uid,name,website,source_url,source_name,source_license,as_of)
    VALUES ('co-heron','Heron Holdings Ltd','https://co.example.test','https://source.example.test/record','Synthetic publisher','Synthetic terms','2026-01-01')`);
  const org = db.prepare('INSERT INTO research_organizations (id, uid, name) VALUES (?, ?, ?)');
  const role = db.prepare(`INSERT INTO research_organization_roles (organization_id, role, source_name, stated_on) VALUES (?, ?, 'Synthetic register', '2026-01-15')`);
  const link = db.prepare(`INSERT INTO research_organization_record_links (organization_id, record_type, record_uid, origin, state, confirmed_at)
    VALUES (?, ?, ?, 'reviewed', 'confirmed', '2026-11-03 00:00:00')`);
  const orgs: Array<[number, string, string, string, string]> = [
    [1, 'org-sm', 'Sorrel Partners LLP', 'fund_manager', 'sorrel-mgr'], [2, 'org-sv', 'Sorrel Fund I LP', 'fund_vehicle', 'sorrel-i'],
    [3, 'org-hm', 'Heron Capital Management Ltd', 'fund_manager', 'heron-mgr'], [4, 'org-hv', 'Heron Fund I LP', 'fund_vehicle', 'heron-i'],
  ];
  for (const [id, uid, name, r, fund] of orgs) { org.run(id, uid, name); role.run(id, r); link.run(id, 'fund', fund); }
  link.run(3, 'company', 'co-heron');
  const rel = db.prepare(`INSERT INTO research_organization_relationships
    (subject_organization_id, relation, object_organization_id, source_url, source_locator, stated_on, state)
    VALUES (?, 'manages', ?, 'https://register.example.test/filing', 'Section 2', '2026-02-01', 'recorded')`);
  rel.run(1, 2);
  rel.run(3, 4);
  return { db, env: { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any };
}
type F = ReturnType<typeof fixture>;

const app = new Hono<any>().route('/api/research', research);
app.onError((err: any, c) => c.json({ detail: String(err?.message || '') }, err?.message === 'Unauthorized' ? 401 : 500));

async function get(f: F, user: number, role: string, path: string) {
  const token = await new SignJWT({ user_id: user, role }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const res = await app.request(`/api/research${path}`, { headers: { Authorization: `Bearer ${token}` } }, f.env);
  return { status: res.status, body: await res.json() as any };
}
const founder = (f: F, path: string) => get(f, FOUNDER, 'founder', path);
const investor = (f: F, path: string) => get(f, INVESTOR, 'investor', path);
const uids = (body: any) => (body.items as Array<{ uid: string }>).map((r) => r.uid).sort();
const vehicleUids = (body: any) => (body.history.vehicles as Array<{ uid: string }>).map((v) => v.uid).sort();
// Everything that only the company link could reveal: the company's name and uid, and the linked organisation's name.
const COMPANY_DERIVED = /Heron Holdings|co-heron|Heron Capital Management/;

test('the directory route passes the caller: an admitted account sees the company-linked manager, an investor does not', async () => {
  const f = fixture();
  const admitted = await founder(f, '/fund-directory?org_type=fund_manager');
  assert.equal(admitted.status, 200);
  assert.deepEqual(uids(admitted.body), ['heron-mgr', 'sorrel-mgr']);
  assert.equal(admitted.body.total, 2);

  const kept = await investor(f, '/fund-directory?org_type=fund_manager');
  assert.equal(kept.status, 200);
  assert.deepEqual(uids(kept.body), ['sorrel-mgr'], 'the company-linked organisation stays hidden from an account that is not admitted');
  assert.equal(kept.body.total, 1);
  // To the investor the hidden organisation answers as none, as D7844 had it for every caller.
  assert.deepEqual(uids((await investor(f, '/fund-directory?org_type=none')).body), ['heron-mgr']);
  assert.deepEqual(uids((await founder(f, '/fund-directory?org_type=none')).body), []);
});

test('the org_type facet counts follow the caller, and an investor\'s answer carries nothing from the company', async () => {
  const f = fixture();
  const count = (body: any, key: string) => {
    const facet = body.facets.org_type;
    const hit = Array.isArray(facet) ? facet.find((x: any) => x.value === key) : facet?.[key];
    return Array.isArray(facet) ? hit?.count ?? 0 : hit ?? 0;
  };
  const admitted = (await founder(f, '/fund-directory')).body;
  const kept = (await investor(f, '/fund-directory')).body;
  assert.equal(count(admitted, 'fund_manager'), 2);
  assert.equal(count(kept, 'fund_manager'), 1);
  assert.equal(count(kept, 'none'), 1);
  for (const path of ['/fund-directory', '/fund-directory?org_type=fund_manager', '/fund-directory?org_type=none', '/fund-directory?q=heron',
    '/fund-directory/heron-mgr', '/fund-directory/heron-i']) {
    const r = await investor(f, path);
    assert.equal(r.status, 200, path);
    assert.doesNotMatch(JSON.stringify(r.body), COMPANY_DERIVED, `${path} leaks nothing derived from the company`);
  }
});

test('the profile route passes the caller to the vehicle history: the hidden manager lends its list to an admitted account only', async () => {
  const f = fixture();
  assert.deepEqual(vehicleUids((await founder(f, '/fund-directory/heron-mgr')).body), ['heron-i'], 'a manager row lists its vehicle');
  assert.deepEqual(vehicleUids((await founder(f, '/fund-directory/heron-i')).body), ['heron-i']);
  for (const uid of ['heron-mgr', 'heron-i']) {
    const h = (await investor(f, `/fund-directory/${uid}`)).body.history;
    assert.equal(h.vehicles_status, 'not_recorded', `${uid}: no list through a hidden manager`);
    assert.deepEqual(h.vehicles, []);
  }
  // An organisation with no company link answers the same to both.
  assert.deepEqual(vehicleUids((await investor(f, '/fund-directory/sorrel-mgr')).body), ['sorrel-i']);
  assert.deepEqual(vehicleUids((await founder(f, '/fund-directory/sorrel-mgr')).body), ['sorrel-i']);
});

test('the capacity reads still pass no viewer, so they read as not admitted', () => {
  const src = readFileSync(new URL('../src/services/capRelReads.ts', import.meta.url), 'utf8');
  const calls = src.match(/listDirectory\([^)]*\)/g) || [];
  assert.deepEqual(calls, ['listDirectory(env, q)']);
});

/* ----------------------------------------------- the states #7844 left open: a missing viewer, a denied one, counts */

import { getFund, listDirectory, parseDirectoryQuery } from '../src/services/researchFundDirectory.ts';

const SUSPENDED_FOUNDER = 813; const PARTNER = 814; const INVESTOR_ADVISOR = 815;
function withAccounts(f: F) {
  f.db.exec(`INSERT INTO users (id,email,name,role) VALUES (${SUSPENDED_FOUNDER},'suspended@example.test','Suspended','founder'),
    (${PARTNER},'partner@example.test','Partner','partner'), (${INVESTOR_ADVISOR},'inv-adv@example.test','Investor Advisor','investor')`);
  // A founder whose primary licence is not in force (D5058): it is left out of the held licences.
  f.db.exec(`INSERT INTO licences (uid, licence_ref, licence_family, licence_type, holder_type, holder_id, status, created_at)
    VALUES ('lic-813', 'SYN-813', 'user', 'founder', 'user', '${SUSPENDED_FOUNDER}', 'suspended', '2026-11-01')`);
  // An investor granted Advisor as a second licence: admitted through the grant, not the primary role.
  f.db.exec(`INSERT INTO account_licences (user_id, licence, source) VALUES (${INVESTOR_ADVISOR}, 'investor', 'synthetic'),
    (${INVESTOR_ADVISOR}, 'advisor', 'synthetic')`);
  return f;
}
const facetOf = (body: any) => Object.fromEntries((body.facets.org_type as Array<{ value: string; count: number }>).map((x) => [x.value, x.count]));

test('a missing viewer: no token or an unknown account is refused before any read; a caller that passes no viewer reads as not admitted', async () => {
  const f = fixture();
  for (const path of ['/fund-directory', '/fund-directory?org_type=fund_manager', '/fund-directory/heron-mgr']) {
    const res = await app.request(`/api/research${path}`, {}, f.env);
    assert.equal(res.status, 401, `${path} with no token`);
    assert.doesNotMatch(await res.text(), /heron|sorrel/i, `${path}: no fund in a refusal`);
    assert.equal((await get(f, 999, 'founder', path)).status, 401, `${path} for an account that does not exist`);
  }
  // In-process callers (capRelReads, record identity, my funds): no viewer is the not-admitted answer, never admitted.
  const q = parseDirectoryQuery((k) => (k === 'org_type' ? 'fund_manager' : null));
  const asInvestor = await listDirectory(f.env, q, { admitted: false });
  for (const viewer of [undefined, null] as const) {
    const page = await listDirectory(f.env, q, viewer as any);
    assert.deepEqual(page.items.map((r: any) => r.uid).sort(), ['sorrel-mgr'], `viewer ${viewer}`);
    assert.equal(page.total, asInvestor.total);
    assert.deepEqual(page.facets.org_type, asInvestor.facets.org_type);
    const fund = await getFund(f.env, 'heron-mgr', null, viewer as any) as any;
    assert.equal(fund.history.vehicles_status, 'not_recorded', `viewer ${viewer}: no list through a hidden manager`);
    assert.doesNotMatch(JSON.stringify(fund), COMPANY_DERIVED);
  }
});

test('a denied viewer: a suspended founder licence and a partner read as not admitted; an advisor grant on an investor is admitted', async () => {
  const f = withAccounts(fixture());
  const managers = async (id: number, role: string) => uids((await get(f, id, role, '/fund-directory?org_type=fund_manager')).body);
  assert.deepEqual(await managers(SUSPENDED_FOUNDER, 'founder'), ['sorrel-mgr'], 'a founder licence not in force admits nothing');
  assert.deepEqual(await managers(PARTNER, 'partner'), ['sorrel-mgr']);
  assert.deepEqual(await managers(INVESTOR_ADVISOR, 'investor'), ['heron-mgr', 'sorrel-mgr'], 'the Advisor grant admits');
  for (const [id, role] of [[SUSPENDED_FOUNDER, 'founder'], [PARTNER, 'partner']] as const) {
    const h = (await get(f, id, role, '/fund-directory/heron-mgr')).body;
    assert.equal(h.history.vehicles_status, 'not_recorded');
    assert.doesNotMatch(JSON.stringify(h), COMPANY_DERIVED);
  }
});

test('filter counts: each org_type count leaves its own filter out, applies the others, and moves the hidden organisation to none', async () => {
  const f = fixture();
  // No filter: every fund has one visible organisation for the admitted account; the investor's heron-mgr has none.
  // D9758: the facet always ends with `none`, at 0 when no row lacks a visible organisation.
  assert.deepEqual(facetOf((await founder(f, '/fund-directory')).body), { fund_manager: 2, fund_vehicle: 2, none: 0 });
  assert.deepEqual(facetOf((await investor(f, '/fund-directory')).body), { fund_manager: 1, fund_vehicle: 2, none: 1 });
  // Its own filter left out: the counts under org_type=fund_vehicle are the unfiltered counts, the total is the filter's.
  const fv = { a: (await founder(f, '/fund-directory?org_type=fund_vehicle')).body, k: (await investor(f, '/fund-directory?org_type=fund_vehicle')).body };
  assert.equal(fv.a.total, 2); assert.equal(fv.k.total, 2);
  assert.deepEqual(facetOf(fv.a), { fund_manager: 2, fund_vehicle: 2, none: 0 });
  assert.deepEqual(facetOf(fv.k), { fund_manager: 1, fund_vehicle: 2, none: 1 });
  // Another filter applied: kind=manager narrows the counts to the two manager rows, for both.
  assert.deepEqual(facetOf((await founder(f, '/fund-directory?kind=manager')).body), { fund_manager: 2, none: 0 });
  assert.deepEqual(facetOf((await investor(f, '/fund-directory?kind=manager')).body), { fund_manager: 1, none: 1 });
  // A name search through a hidden organisation's name finds nothing for the investor, and the founder finds the manager.
  const viaOrgName = { a: (await founder(f, '/fund-directory?q=management')).body, k: (await investor(f, '/fund-directory?q=management')).body };
  assert.deepEqual(uids(viaOrgName.a), ['heron-mgr']); assert.equal(viaOrgName.a.total, 1);
  assert.deepEqual(uids(viaOrgName.k), []); assert.equal(viaOrgName.k.total, 0);
  assert.deepEqual(facetOf(viaOrgName.a), { fund_manager: 1, none: 0 });
  assert.deepEqual(facetOf(viaOrgName.k), { none: 0 }, 'no count names the hidden organisation\'s role');
  // Both together: the totals are the item counts, page for page.
  for (const path of ['/fund-directory?q=heron&org_type=fund_manager', '/fund-directory?q=heron&org_type=none']) {
    for (const who of [founder, investor]) {
      const b = (await who(f, path)).body;
      assert.equal(b.total, b.items.length, `${path}: total is what is listed`);
    }
  }
  assert.deepEqual(uids((await investor(f, '/fund-directory?q=heron&org_type=none')).body), ['heron-mgr']);
  assert.deepEqual(uids((await founder(f, '/fund-directory?q=heron&org_type=none')).body), []);
});

/* ------------------------------------------------ B1 continuation: grant parity, reads before auth, the no-viewer callers */

test('an Advisor grant is admitted exactly as a founder is: items, totals, org_type facets and the vehicle history agree', async () => {
  const f = withAccounts(fixture());
  const advisor = (path: string) => get(f, INVESTOR_ADVISOR, 'investor', path);
  for (const path of ['/fund-directory', '/fund-directory?org_type=fund_manager', '/fund-directory?org_type=none',
    '/fund-directory?kind=manager', '/fund-directory?q=management', '/fund-directory?q=heron&org_type=fund_manager']) {
    const [a, g] = [(await founder(f, path)).body, (await advisor(path)).body];
    assert.deepEqual(uids(g), uids(a), `${path}: items`);
    assert.equal(g.total, a.total, `${path}: total`);
    // #10100 (D7824 fund_list, Q4 A) narrows the page for an account the Companies rule admits and the Funds pages do
    // not, and names what it left out. The viewer still decides the rows; a facet is either the founder's or withheld.
    if (Array.isArray(g.withheld)) assert.ok(g.withheld.includes('facets'), `${path}: a projected page names the facet it withholds`);
    else assert.deepEqual(facetOf(g), facetOf(a), `${path}: org_type facet`);
  }
  // List and profile take one decision: the manager the grant lists also lends the grant its vehicle list.
  for (const uid of ['heron-mgr', 'heron-i']) {
    const h = (await advisor(`/fund-directory/${uid}`)).body;
    assert.deepEqual(vehicleUids(h), ['heron-i'], `${uid}: the admitted history`);
    assert.deepEqual(vehicleUids(h), vehicleUids((await founder(f, `/fund-directory/${uid}`)).body));
  }
});

test('an unauthenticated request stops before any research read', async () => {
  const f = fixture();
  const seen: string[] = [];
  const db = f.env.DB;
  const env = { ...f.env, DB: new Proxy(db, { get: (t: any, p) => (p === 'prepare' ? (sql: string) => { seen.push(sql); return t.prepare(sql); } : t[p]) }) };
  for (const path of ['/fund-directory', '/fund-directory?q=heron', '/fund-directory/heron-mgr', '/fund-directory/heron-i']) {
    seen.length = 0;
    assert.equal((await app.request(`/api/research${path}`, {}, env)).status, 401, `${path} with no token`);
    const token = await new SignJWT({ user_id: 999, role: 'founder' }).setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    assert.equal((await app.request(`/api/research${path}`, { headers: { Authorization: `Bearer ${token}` } }, env)).status, 401, `${path} unknown account`);
    assert.deepEqual(seen.filter((s) => /research_|account_licences|licences/i.test(s)), [], `${path}: no fund, organisation or licence read before the 401`);
  }
});

test('the in-process callers that deliberately pass no viewer still pass none', () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
  // Each reads a fund for its own purpose and returns no organisation or vehicle list to a caller.
  assert.deepEqual(read('../src/services/researchRecordIdentity.ts').match(/getFund\([^)]*\)/g), ['getFund(env, uid)']);
  assert.deepEqual(read('../src/services/researchMyFunds.ts').match(/getFund\([^)]*\)/g), ['getFund(env, catalogueUid)']);
  // routes/research.ts: the two directory routes pass the caller; the catalogue link (D7168) only checks the vehicle exists.
  const route = read('../src/routes/research.ts').match(/(?:getFund|listDirectory)\([^;\n]*\)/g);
  assert.deepEqual(route, ['listDirectory(c.env, query, viewerOf(user))', "getFund(c.env, c.req.param('uid'), null, viewerOf(user))", 'getFund(c.env, wanted)']);
});
