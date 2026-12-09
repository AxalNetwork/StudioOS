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
