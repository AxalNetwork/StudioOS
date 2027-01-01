/**
 * D7824 (#7824): the access matrix. Nine sample accounts (Founder, Advisor, Investor, Operating Partner, no licence,
 * two licences, a revoked grant, an active Lab and an admin) against each projection this issue applies a rule to:
 * the directory list and profile, the fund list a profile reads, an analysis (its subject, candidate links and export)
 * and its copy, project comparisons of each kind, the Validate competitor picker and writer, Sector pages, price
 * observations and, with #7834, the Markets and Geographies reads. A refused account gets one answer whether or not the record exists; an admitted account's answer is
 * unchanged; a withheld field is left out and named, never sent empty. The Sector pages' answer is pinned per account.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_company_access_matrix_7824.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import research from '../src/routes/research.ts';
import researchSectors from '../src/routes/research_sectors.ts';
import researchMarkets, { COUNTRY_RECORD_FIELDS, MARKET_RECORD_FIELDS } from '../src/routes/research_markets.ts';
import competitors from '../src/routes/competitors.ts';
import comparisons from '../src/routes/research_project_comparisons.ts';
import projects from '../src/routes/research_projects.ts';
import competitorPrices from '../src/routes/competitor_prices.ts';
import attachments from '../src/routes/research_project_attachments.ts';
import cycleValidate from '../src/routes/cycle_validate.ts';
import partnershipProspects from '../src/routes/research_partnership_prospects.ts';
import companySummary from '../src/routes/research_company_summary.ts';
import companyExport from '../src/routes/research_company_export.ts';
import { specFor } from '../src/services/records/index.ts';
import { readAnalysisVersion } from '../src/services/researchProjectAttachments.ts';
import {
  admitsFunds, FUND_LIST_KEYS, fundListFor, SECTOR_RECORD_FIELDS, withhold, withoutKeysDeep,
} from '../src/services/researchCompanyReadAccess.ts';
import { admitsCompanies } from '../src/services/researchCompaniesAccess.ts';

const SECRET = 'unit-company-access-matrix-7824-0123456789';

/** The nine accounts: primary role, extra held licences, Lab active, grants revoked. Sample accounts only. */
const ACCOUNTS: Record<string, { id: number; role: string; extra: string[]; lab: number; revoked?: boolean }> = {
  Founder: { id: 801, role: 'founder', extra: [], lab: 0 },
  Advisor: { id: 802, role: 'advisor', extra: [], lab: 0 },
  Investor: { id: 803, role: 'investor', extra: [], lab: 0 },
  'Operating Partner': { id: 804, role: 'partner', extra: [], lab: 0 },
  'no licence': { id: 805, role: 'exploring', extra: [], lab: 0 },
  'two licences': { id: 806, role: 'investor', extra: ['founder'], lab: 0 },
  'revoked grant': { id: 807, role: 'investor', extra: ['founder'], lab: 0, revoked: true },
  'active Lab': { id: 808, role: 'investor', extra: [], lab: 1 },
  admin: { id: 809, role: 'admin', extra: [], lab: 0 },
};
/** The Companies rule (D7178) and the Funds pages' admission, per account, as option A states them. */
const COMPANIES = new Set(['Founder', 'Advisor', 'two licences', 'active Lab', 'admin']);
const FUNDS = new Set(['Founder', 'two licences', 'active Lab', 'admin']);
const WHO = Object.keys(ACCOUNTS);

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec('DELETE FROM research_company_directory');
  const user = db.prepare('INSERT INTO users (id, email, name, role, spinout_lab_active) VALUES (?, ?, ?, ?, ?)');
  const grant = db.prepare(`INSERT INTO account_licences (user_id, licence, source, revoked_at) VALUES (?, ?, 'test', ?)`);
  for (const [who, a] of Object.entries(ACCOUNTS)) {
    user.run(a.id, `a${a.id}@example.test`, `Sample ${who}`, a.role, a.lab);
    for (const l of a.extra) grant.run(a.id, l, a.revoked ? '2026-11-01 00:00:00' : null);
  }
  const add = db.prepare(`INSERT INTO research_company_directory (uid, name, website, country, sector, founded_year, source_name, source_url, as_of)
                          VALUES (?, ?, ?, 'Germany', 'financial services', 2019, 'Synthetic Registry A', 'https://example.test/source', '2026-09-30')`);
  add.run('co-served', 'Served Robotics', 'https://served.example');
  add.run('co-other', 'Other Robotics', 'https://other.example');
  // The crosswalk maps 'financial services' to the fintech market, which a tracked sector holds.
  db.exec(`INSERT OR IGNORE INTO research_market_directory (slug, name, company_count, source_name, source_boundary, as_of)
           VALUES ('fintech', 'FinTech', 900, 'Axal', 'supplied', '2026-09-30')`);
  db.exec(`INSERT OR REPLACE INTO research_fund_sources (source_name, title, terms_status, terms_quote, evidence_url, evidence, verdict, verdict_reason, reviewed_on)
           VALUES ('Synthetic Fund List', 'Synthetic Fund List', 'found', 'Sample terms.', 'https://example.test/terms', 'Sample terms.',
                   'republish allowed', 'Sample.', '2026-10-01')`);
  db.exec(`INSERT INTO research_fund_directory (uid, name, hq, fund_size_cents, fund_year, sector_focus, notable_lps, eif_flag, eifo_flag,
             source_name, source_url, as_of)
           VALUES ('fund-a', 'Alpha Sample Fund', 'Berlin', 5000000000, 2021, 'Robotics', 'EIF', 1, 0,
             'Synthetic Fund List', 'https://example.test/funds', '2026-10-04')`);
  return { db, env: { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any };
}

const app = new Hono<any>()
  .route('/api/research/partnership-prospects', partnershipProspects)
  .route('/api/research', research).route('/api/research', researchSectors).route('/api/research', researchMarkets)
  .route('/api/research/projects', comparisons).route('/api/research/projects', attachments).route('/api/research/projects', projects)
  .route('/api/competitors', competitors).route('/api/competitor-prices', competitorPrices)
  .route('/api/cycle/validate', cycleValidate);
app.onError((error, c) => c.json({ detail: error.message }, error.message === 'Unauthorized' ? 401 : 500));

async function call(env: any, method: string, path: string, who: string | null, body?: unknown) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (who != null) {
    const a = ACCOUNTS[who];
    headers.Authorization = `Bearer ${await new SignJWT({ user_id: a.id, role: a.role }).setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET))}`;
  }
  const res = await app.fetch(new Request(`http://t${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
    env, { waitUntil() {}, passThroughOnException() {} } as any);
  const text = await res.text();
  let parsed: any = text;
  try { parsed = JSON.parse(text); } catch { /* Markdown */ }
  return { status: res.status, body: parsed };
}

/** The hydrated viewer a service reads (auth.ts adds the held, unrevoked licences). */
const viewer = (who: string) => {
  const a = ACCOUNTS[who];
  return { id: a.id, role: a.role, spinout_lab_active: a.lab, licences: [a.role, ...(a.revoked ? [] : a.extra)] };
};

const refusedBody = (r: { status: number; body: any }, label: string) => {
  assert.equal(r.status, 403, label);
  assert.equal(r.body.error, 'companies_licence_required', label);
};

test('the rules read held licences, the Lab and admin exactly as the matrix states', () => {
  for (const who of WHO) {
    assert.equal(admitsCompanies(viewer(who)), COMPANIES.has(who), `Companies: ${who}`);
    assert.equal(admitsFunds(viewer(who)), FUNDS.has(who), `Funds: ${who}`);
  }
});

test('directory list and profile: one refusal for an existing and a missing record; admitted answers unchanged', async () => {
  const { env } = fixture();
  for (const who of WHO) {
    const list = await call(env, 'GET', '/api/research/company-directory', who);
    const one = await call(env, 'GET', '/api/research/company-directory/co-served', who);
    const gone = await call(env, 'GET', '/api/research/company-directory/co-gone', who);
    const part = await call(env, 'GET', '/api/research/company-directory/co-gone?part=sources', who);
    if (COMPANIES.has(who)) {
      assert.equal(list.status, 200, who);
      assert.deepEqual(list.body.items.map((i: any) => i.uid).sort(), ['co-other', 'co-served'], who);
      assert.equal(one.status, 200, who);
      assert.equal(one.body.item.name, 'Served Robotics', who);
      assert.equal(gone.status, 404, `${who}: a missing record still reads not found`);
    } else {
      for (const [label, r] of [['list', list], ['profile', one], ['missing', gone], ['missing part', part]] as const) refusedBody(r, `${who}: ${label}`);
      assert.deepEqual(one.body, gone.body, `${who}: the same answer whether or not the record exists`);
      assert.deepEqual(one.body, part.body, `${who}: and for a part`);
    }
  }
});

test('fund list: Funds-page accounts unchanged; Companies-only accounts read the fixed field list and nothing else', async () => {
  const { env } = fixture();
  const full = await call(env, 'GET', '/api/research/fund-directory?q=Alpha%20Sample', 'Founder');
  assert.equal(full.status, 200);
  assert.ok(full.body.items.length >= 1, 'the sample fund is served');
  for (const who of WHO) {
    const r = await call(env, 'GET', '/api/research/fund-directory?q=Alpha%20Sample', who);
    assert.equal(r.status, 200, who);
    if (FUNDS.has(who) || !COMPANIES.has(who)) {
      assert.deepEqual(r.body, full.body, `${who}: unchanged`);
      continue;
    }
    assert.deepEqual(Object.keys(r.body).sort(), ['items', 'total', 'withheld'], `${who}: page keys`);
    assert.equal(r.body.total, full.body.total, who);
    for (const item of r.body.items) {
      assert.deepEqual(Object.keys(item).sort(), [...FUND_LIST_KEYS.item].sort(), `${who}: item keys`);
    }
    const fund = r.body.items.find((i: any) => i.uid === 'fund-a');
    assert.equal(fund.name, 'Alpha Sample Fund');
    assert.equal(fund.fund_size_cents, full.body.items.find((i: any) => i.uid === 'fund-a').fund_size_cents);
    assert.ok(fund.source, 'the row keeps its list citation (D597)');
    assert.ok(r.body.withheld.includes('items[].notable_lps'), 'a key left out is named');
    assert.ok(r.body.withheld.includes('facets') || r.body.withheld.length > 0);
  }
});

function seedAnalysis(db: InstanceType<typeof DatabaseSync>, userId: number, id: string) {
  db.prepare(`INSERT INTO competitor_analyses (id, user_id, mode, title, inputs_json, status, created_at, updated_at, subject_uid)
              VALUES (?, ?, 'custom', 'Robotics', ?, 'complete', '2026-11-01', '2026-11-01', 'co-served')`)
    .run(id, userId, JSON.stringify({ market: 'robotics', subject: { uid: 'co-served', name: 'Served Robotics (saved)' } }));
  db.prepare(`INSERT INTO competitor_candidates (id, analysis_id, position, name, domain, url)
              VALUES (?, ?, 0, 'Other Robotics', 'other.example', 'https://other.example')`).run(`${id}-c1`, id);
}

test('analysis: a directory subject is refused before it is read; saved analyses open with no fresh directory field', async () => {
  const { db, env } = fixture();
  for (const who of WHO) {
    const id = `an-${ACCOUNTS[who].id}`;
    seedAnalysis(db, ACCOUNTS[who].id, id);
    const one = await call(env, 'GET', `/api/competitors/${id}`, who);
    const list = await call(env, 'GET', '/api/competitors', who);
    const json = await call(env, 'GET', `/api/competitors/${id}/export`, who);
    const md = await call(env, 'GET', `/api/competitors/${id}/export?format=md`, who);
    assert.equal(one.status, 200, who);
    assert.equal(one.body.inputs.subject.name, 'Served Robotics (saved)', `${who}: keeps what it saved`);
    if (COMPANIES.has(who)) {
      assert.equal(one.body.subject_uid, 'co-served', who);
      assert.equal(one.body.candidates[0].directory_uid, 'co-other', `${who}: the candidate links`);
      assert.equal(one.body.withheld, undefined, who);
      assert.equal(list.body.analyses[0].subject_name, 'Served Robotics', who);
      assert.equal(json.body.subject.name, 'Served Robotics', who);
      assert.match(md.body, /Subject: Served Robotics \(co-served\)/, who);
    } else {
      assert.equal('subject_uid' in one.body, false, who);
      assert.equal('directory_uid' in one.body.candidates[0], false, `${who}: no candidate link`);
      assert.equal('directory_match' in one.body, false, who);
      assert.ok(one.body.withheld.includes('directory_uid') && one.body.withheld.includes('subject_uid'), `${who}: named`);
      assert.equal('subject_name' in list.body.analyses[0], false, `${who}: no fresh subject name`);
      assert.equal('subject_state' in list.body.analyses[0], false, who);
      assert.equal('subject' in json.body, false, `${who}: no fresh subject in the export`);
      assert.ok(json.body.withheld.includes('subject'), who);
      assert.match(md.body, /Subject: withheld/, who);
      assert.doesNotMatch(md.body, /co-served|Served Robotics \(co/, `${who}: the Markdown names no directory record`);
      for (const uid of ['co-served', 'co-gone']) {
        refusedBody(await call(env, 'POST', '/api/competitors/analyze', who, { market: 'robotics', subject_uid: uid }), `${who}: analyze ${uid}`);
      }
    }
  }
});

test('analysis copy: the subject is read only for an admitted account', async () => {
  const { db, env } = fixture();
  seedAnalysis(db, ACCOUNTS.Investor.id, 'an-copy');
  db.exec(`INSERT INTO competitor_analysis_outputs (analysis_id, output_json, edited, updated_at) VALUES ('an-copy', '{}', 0, '2026-11-01')`);
  const shown = await readAnalysisVersion(env, ACCOUNTS.Investor.id, 'an-copy', 1, { directory: true });
  const held = await readAnalysisVersion(env, ACCOUNTS.Investor.id, 'an-copy', 1, { directory: false });
  assert.deepEqual(shown?.subject, { uid: 'co-served', name: 'Served Robotics', read: 'ok' });
  assert.deepEqual(held?.subject, { uid: '', name: null, read: 'withheld' });
});

test('analysis copy through the route: the copy a project keeps names the subject only for an admitted account', async () => {
  const { db, env } = fixture();
  for (const who of WHO) {
    const made = await call(env, 'POST', '/api/research/projects', who, { question: 'Which robotics companies compete here?' });
    const id = `copy-${ACCOUNTS[who].id}`;
    seedAnalysis(db, ACCOUNTS[who].id, id);
    db.prepare(`INSERT INTO competitor_analysis_outputs (analysis_id, output_json, edited, updated_at) VALUES (?, '{}', 0, '2026-11-01')`).run(id);
    const r = await call(env, 'POST', `/api/research/projects/${made.body.item.uid}/attachments`, who, { kind: 'competitor_analysis', object_id: id, version: 1 });
    assert.equal(r.status, 201, `${who}: ${JSON.stringify(r.body)}`);
    const kept = JSON.parse((db.prepare('SELECT copy_json FROM research_project_attachments WHERE object_id = ?').get(id) as any).copy_json);
    assert.deepEqual(kept.subject, COMPANIES.has(who)
      ? { uid: 'co-served', name: 'Served Robotics', read: 'ok' }
      : { uid: '', name: null, read: 'withheld' }, who);
  }
});

test('project comparisons: each kind follows its rule; saved subjects keep their names and show no fresh values', async () => {
  const { db, env } = fixture();
  for (const who of WHO) {
    const made = await call(env, 'POST', '/api/research/projects', who, { question: 'Which robotics companies compete here?' });
    assert.equal(made.status, 201, `${who}: ${JSON.stringify(made.body)}`);
    const project = made.body.item.uid;
    const pid = (db.prepare('SELECT id FROM research_projects WHERE uid = ?').get(project) as any).id;
    // Saved earlier, as while the licence was held (Q3 A).
    const save = db.prepare(`INSERT INTO research_project_subjects (project_id, owner_user_id, kind, directory_uid, name, created_by) VALUES (?, ?, ?, ?, ?, ?)`);
    save.run(pid, ACCOUNTS[who].id, 'company', 'co-served', 'Served Robotics (saved)', ACCOUNTS[who].id);
    save.run(pid, ACCOUNTS[who].id, 'fund', 'fund-a', 'Alpha Sample Fund (saved)', ACCOUNTS[who].id);
    const read = await call(env, 'GET', `/api/research/projects/${project}/comparisons`, who);
    assert.equal(read.status, 200, who);
    const byKind = Object.fromEntries(read.body.subjects.map((s: any) => [s.kind, s]));
    for (const [kind, admitted] of [['company', COMPANIES.has(who)], ['fund', FUNDS.has(who)]] as const) {
      const s = byKind[kind];
      if (admitted) {
        assert.equal(read.body.directory[kind], 'ok', `${who}: ${kind}`);
        assert.equal(s.state, 'listed', `${who}: ${kind}`);
      } else {
        assert.equal(read.body.directory[kind], 'withheld', `${who}: ${kind}`);
        assert.equal(s.state, 'withheld', `${who}: ${kind}`);
        assert.match(s.name, /\(saved\)$/, `${who}: ${kind} keeps its saved name`);
      }
      const add = await call(env, 'POST', `/api/research/projects/${project}/subjects`, who, { kind, uids: [kind === 'company' ? 'co-other' : 'fund-a'] });
      const addMissing = await call(env, 'POST', `/api/research/projects/${project}/subjects`, who, { kind, uids: ['no-such-record'] });
      const compare = await call(env, 'POST', `/api/research/projects/${project}/comparisons`, who, { kind, uids: [kind === 'company' ? 'co-served' : 'fund-a'] });
      if (admitted) {
        assert.equal(add.status, 200, `${who}: add ${kind}`);
        assert.equal(addMissing.status, 404, `${who}: a missing ${kind} still reads not found`);
        assert.equal(compare.status, 201, `${who}: compare ${kind}`);
      } else {
        refusedBody(add, `${who}: add ${kind}`);
        refusedBody(compare, `${who}: compare ${kind}`);
        assert.deepEqual(add.body, addMissing.body, `${who}: one answer for an existing and a missing ${kind}`);
      }
    }
    // A saved comparison of a withheld kind: members name the saved subject, and leave values out.
    db.prepare(`INSERT INTO research_project_comparisons (uid, project_id, owner_user_id, kind, title, created_by) VALUES (?, ?, ?, 'company', 'Saved', ?)`)
      .run(`cmp-${ACCOUNTS[who].id}`, pid, ACCOUNTS[who].id, ACCOUNTS[who].id);
    const set = (db.prepare('SELECT id FROM research_project_comparisons WHERE uid = ?').get(`cmp-${ACCOUNTS[who].id}`) as any).id;
    const subject = (db.prepare(`SELECT id FROM research_project_subjects WHERE project_id = ? AND kind = 'company' AND directory_uid = 'co-served'`).get(pid) as any).id;
    db.prepare(`INSERT INTO research_project_comparison_members (comparison_id, subject_id, kind, position, created_by) VALUES (?, ?, 'company', 1, ?)`)
      .run(set, subject, ACCOUNTS[who].id);
    const again = await call(env, 'GET', `/api/research/projects/${project}/comparisons`, who);
    const member = again.body.comparisons.find((k: any) => k.uid === `cmp-${ACCOUNTS[who].id}`).members[0];
    if (COMPANIES.has(who)) {
      assert.ok(member.values, `${who}: values`);
    } else {
      assert.equal('values' in member, false, `${who}: no values key`);
      assert.deepEqual(member.withheld, ['values'], who);
      refusedBody(await call(env, 'POST', `/api/research/projects/${project}/comparisons/cmp-${ACCOUNTS[who].id}/members`, who, { uid: 'co-other' }),
        `${who}: add a member`);
    }
  }
});

test('Validate: the picker searches the directory and the writer takes a directory company only for an admitted account', async () => {
  const { db, env } = fixture();
  const spec = specFor('validate', 'market-intelligence')!;
  const reached = { admitted: 0, refused: 0 };
  const written: Record<string, string> = {};
  for (const who of WHO) {
    const a = ACCOUNTS[who];
    db.prepare(`INSERT INTO projects (id, name, founder_id) VALUES (?, ?, ?)`).run(a.id, `Venture ${who}`, a.id);
    const options = await spec.formOptions!({ env, projectId: a.id, user: viewer(who) } as any, { q: 'robotics' }) as any;
    if (COMPANIES.has(who)) {
      assert.deepEqual(options.directory.map((d: any) => d.value).sort(), ['co-other', 'co-served'], who);
    } else {
      assert.equal('directory' in options, false, `${who}: no directory list`);
      assert.deepEqual(options.withheld, ['directory'], who);
    }
    const write = await call(env, 'POST', `/api/cycle/validate/competitors?project=${a.id}`, who, { directory_uid: 'co-served' });
    const missing = await call(env, 'POST', `/api/cycle/validate/competitors?project=${a.id}`, who, { directory_uid: 'co-gone' });
    if (write.status === 403 && write.body?.detail === 'Forbidden') continue; // Validate's own gate: this account writes nothing here.
    if (COMPANIES.has(who)) {
      assert.ok(write.status === 201 || write.status === 200, `${who}: ${JSON.stringify(write.body)}`);
      assert.equal(missing.status, 404, who);
      reached.admitted += 1;
      written[who] = String(write.body.candidate_id);
    } else {
      refusedBody(write, `${who}: writer`);
      assert.deepEqual(write.body, missing.body, `${who}: one answer for an existing and a missing company`);
      reached.refused += 1;
    }
  }
  // Validate's own writer gate admits a venture's founder, an active Lab on its own venture and an admin, each of whom
  // the Companies rule admits; so the writer's refusal is reached by no sample account today. It stays, decided before
  // the record is read, for any writer Validate admits later.
  assert.ok(reached.admitted > 0, `an admitted writer reached the rule: ${JSON.stringify(reached)}`);
  assert.equal(reached.refused, 0, 'no account Validate lets write is refused by Companies today');
  // The competitor record's Research › Companies section: the profile link for an admitted reader only.
  const [writer, candidate] = Object.entries(written)[0] ?? [];
  assert.ok(candidate, 'an admitted writer added Served Robotics from Research');
  const owner = ACCOUNTS[writer];
  const section = spec.sections!.find((x: any) => x.key === 'research')!;
  for (const who of WHO) {
    const out = await section.read({ env, projectId: owner.id, user: viewer(who) } as any, String(candidate)) as any;
    if (COMPANIES.has(who)) {
      assert.deepEqual(out.rows, [{ a: 'Profile', b: 'Open →', href: '/research/companies/company/co-served' }], who);
    } else {
      assert.deepEqual(out, { rows: [], withheld: ['profile'], empty: 'Companies is open to Founder and Advisor licences.' }, who);
    }
  }
});

/** The Sector pages' answer, pinned per account (Q5 A). */
const SECTOR_ROW_KEYS = {
  admitted: ['as_of', 'country', 'country_code', 'employee_count', 'founded_year', 'name', 'sector', 'source_url', 'uid'],
  others: ['country', 'country_code', 'name'],
};

test('Sector pages: counts, names and countries for everyone; record-level fields for an admitted account only', async () => {
  const { env } = fixture();
  const all = await call(env, 'GET', '/api/research/sectors', 'admin');
  const sector = all.body.items.find((s: any) => s.company_count > 0);
  assert.ok(sector, 'a sector holds the sample companies');
  const pinned: Record<string, string> = {};
  for (const who of WHO) {
    const list = await call(env, 'GET', '/api/research/sectors', who);
    assert.deepEqual(list.body, all.body, `${who}: the sector list (counts) is the same for every account`);
    const one = await call(env, 'GET', `/api/research/sectors/${sector.slug}`, who);
    assert.equal(one.status, 200, who);
    assert.equal(one.body.company_count, sector.company_count, `${who}: counts`);
    const keys = [...new Set(one.body.companies.flatMap((r: any) => Object.keys(r)))].sort();
    const admitted = COMPANIES.has(who);
    assert.deepEqual(keys, admitted ? SECTOR_ROW_KEYS.admitted : SECTOR_ROW_KEYS.others, `${who}: row keys`);
    assert.deepEqual(one.body.companies.map((r: any) => r.name).sort(), ['Other Robotics', 'Served Robotics'], `${who}: names`);
    if (admitted) assert.equal(one.body.withheld, undefined, who);
    else assert.deepEqual(one.body.withheld, SECTOR_RECORD_FIELDS.map((f) => `companies[].${f}`), who);
    pinned[who] = admitted ? 'record' : 'names';
  }
  assert.deepEqual(pinned, {
    Founder: 'record', Advisor: 'record', Investor: 'names', 'Operating Partner': 'names', 'no licence': 'names',
    'two licences': 'record', 'revoked grant': 'names', 'active Lab': 'record', admin: 'record',
  });
});

/** `GET /listed-companies` as main answered it before #7834, over the two synthetic rows below. */
const LISTED_ITEMS = [
  { source: 'signal_companies', symbol: 'SYNA', name: 'Synthetic Listed A', exchange: 'NYSE', country: 'US', country_code: 'US', region: 'North America',
    sector: 'Technology', market_cap_band: 'large', employee_band: '1000+', updated_at: '2026-10-01' },
  { source: 'sec_edgar', symbol: 'SYNB', name: 'Synthetic Listed B', exchange: 'Nasdaq', cik: '0000000001', other_listings: [],
    source_url: 'https://example.test/edgar', licence: 'Public', as_of: '2026-10-02' },
];

/** D7834: a company row on a market or country page, for an account the Companies rule does not admit. */
const NAME_KEYS = ['country', 'country_code', 'name'];

test('D7834 Markets and Geographies: counts, names and countries for everyone; record-level fields for an admitted account only', async () => {
  const { env } = fixture();
  const lists = ['/api/research/markets?limit=100', '/api/research/geographies?with_data=0&limit=100'];
  const steady = ({ read_at: _at, sector_window: _window, ...rest }: any) => rest;
  const wantLists = [];
  for (const path of lists) wantLists.push(steady((await call(env, 'GET', path, 'admin')).body));
  assert.equal(wantLists[0].items.find((m: any) => m.slug === 'fintech').company_count, 2);
  assert.equal(wantLists[1].items.find((k: any) => k.code === 'DE').company_count, 2);
  const pages = [['/api/research/markets/fintech', MARKET_RECORD_FIELDS], ['/api/research/geographies/DE', COUNTRY_RECORD_FIELDS]] as const;
  const admin = await Promise.all(pages.map(([path]) => call(env, 'GET', path, 'admin')));
  for (const who of WHO) {
    for (const [i, path] of lists.entries()) {
      assert.deepEqual(steady((await call(env, 'GET', path, who)).body), wantLists[i], `${who}: ${path} is the same for every account`);
    }
    for (const [i, [path, fields]] of pages.entries()) {
      const one = await call(env, 'GET', path, who);
      assert.equal(one.status, 200, `${who}: ${path}`);
      const { companies, withheld, ...rest } = one.body;
      const { companies: full, ...adminRest } = admin[i].body;
      assert.deepEqual(rest, adminRest, `${who}: ${path} everything but the rows is the same`);
      assert.deepEqual(full.map((c: any) => c.name), ['Other Robotics', 'Served Robotics']);
      if (COMPANIES.has(who)) {
        assert.deepEqual(companies, full, `${who}: ${path}`);
        assert.equal(withheld, undefined, `${who}: ${path}`);
        assert.deepEqual(Object.keys(companies[0]).sort(), [...NAME_KEYS, ...fields].sort(), `${path}: every row key is open to all or withheld`);
      } else {
        assert.deepEqual(companies, full.map(({ name, country, country_code }: any) => ({ name, country, country_code })), `${who}: ${path}`);
        assert.deepEqual(withheld, fields.map((f) => `companies[].${f}`), `${who}: ${path} names what it leaves out`);
      }
    }
  }
});

test('D7834 Listed companies: no directory company record, so every signed-in account reads the answer main gives', async () => {
  const { db, env } = fixture();
  db.exec(`DELETE FROM research_public_companies; DELETE FROM signal_companies;
    INSERT INTO signal_companies (symbol, name, exchange, country, region, sector, market_cap, market_cap_band, employee_band, updated_at)
      VALUES ('SYNA', 'Synthetic Listed A', 'NYSE', 'US', 'North America', 'Technology', 5, 'large', '1000+', '2026-10-01');
    INSERT INTO research_public_companies (cik, name, ticker, exchange, other_listings, source_name, source_url, licence, as_of)
      VALUES ('0000000001', 'Synthetic Listed B', 'SYNB', 'Nasdaq', NULL, 'SEC EDGAR', 'https://example.test/edgar', 'Public', '2026-10-02')`);
  db.prepare(`INSERT INTO research_company_reviews (uid, status, reason_code, reviewer, reviewed_on) VALUES ('co-served', 'held', 'quality_hold', ?, '2026-11-20')`)
    .run(ACCOUNTS.admin.id);
  const first = await call(env, 'GET', '/api/research/listed-companies', 'admin');
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.items, LISTED_ITEMS);
  assert.deepEqual(Object.keys(first.body).sort(), ['as_of', 'in_both', 'items', 'limit', 'offset', 'sort', 'source', 'sources', 'store_total', 'total']);
  for (const who of WHO) {
    assert.deepEqual(await call(env, 'GET', '/api/research/listed-companies', who), first, who);
  }
});

const priceTerms = {
  competitor_name: 'Served Robotics', competitor_domain: 'served.example',
  product: 'Served Arm', plan: 'Team', charge_type: 'subscription', amount: '49', currency: 'USD',
  pricing_unit: 'per_seat', billing_period: 'monthly', contract_term: 'no_commitment', region: 'north_america',
  captured_on: '2026-10-01', source_kind: 'official_page', source_url: 'https://served.example/pricing', source_use_confirmed: true,
};

test('price observations: a directory uid only for an admitted account; the price answers the same either way', async () => {
  const { env } = fixture();
  for (const who of WHO) {
    const r = await call(env, 'POST', '/api/competitor-prices', who, priceTerms);
    assert.equal(r.status, 201, `${who}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.price.competitor_name, 'Served Robotics', who);
    assert.equal(r.body.price.plan, 'Team', who);
    if (COMPANIES.has(who)) {
      assert.equal(r.body.price.directory_uid, 'co-served', who);
      assert.equal(r.body.withheld, undefined, who);
    } else {
      assert.equal('directory_uid' in r.body.price, false, who);
      assert.deepEqual(r.body.withheld, ['directory_uid'], who);
    }
  }
});

test('the helpers: a withheld field is left out and named, never sent empty', () => {
  assert.deepEqual(withhold({ a: 1, b: 2 }, ['b']), { a: 1, withheld: ['b'] });
  assert.deepEqual(withoutKeysDeep({ x: [{ k: 1, d: 2 }], d: 3 }, ['d']), { x: [{ k: 1 }] });
  const page = { items: [{ uid: 'f', name: 'F', hq: null, fund_size_cents: 1, size_currency: 'EUR', fund_year: 2020, source: { name: 'L' }, notable_lps: 'x' }], total: 1, facets: {} };
  assert.deepEqual(fundListFor(viewer('Advisor'), page), {
    items: [{ uid: 'f', name: 'F', hq: null, fund_size_cents: 1, size_currency: 'EUR', fund_year: 2020, source: { name: 'L' } }],
    total: 1, withheld: ['facets', 'items[].notable_lps'],
  });
  assert.equal(fundListFor(viewer('Founder'), page), page);
  assert.equal(fundListFor(viewer('Investor'), page), page, 'the fund directory’s own admission is left as it is');
});

test('D7829 directory summary: the breakdown answers as the directory list does; only an admin recomputes', async () => {
  const { env } = fixture();
  const summaryApp = new Hono<any>().route('/api/research/company-summary', companySummary);
  summaryApp.onError((error, c) => c.json({ detail: error.message }, error.message === 'Unauthorized' ? 401 : error.message === 'Admin required' ? 403 : 500));
  const hit = async (method: string, path: string, who: string) => {
    const a = ACCOUNTS[who];
    const token = await new SignJWT({ user_id: a.id, role: a.role }).setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await summaryApp.fetch(new Request(`http://t${path}`, { method, headers: { Authorization: `Bearer ${token}` } }),
      env, { waitUntil() {}, passThroughOnException() {} } as any);
    return { status: res.status, body: await res.json() as any };
  };
  for (const who of WHO) {
    const list = await call(env, 'GET', '/api/research/company-directory', who);
    const breakdown = await hit('GET', '/api/research/company-summary', who);
    if (COMPANIES.has(who)) {
      assert.equal(breakdown.status, 200, who);
      assert.equal(breakdown.body.counted, list.body.total, `${who}: the breakdown counts what the list counts`);
    } else {
      refusedBody(breakdown, `${who}: breakdown`);
      assert.deepEqual(breakdown.body, list.body, `${who}: the list’s own refusal`);
    }
    const recompute = await hit('POST', '/api/research/company-summary/recompute', who);
    assert.equal(recompute.status, who === 'admin' ? 200 : 403, `${who}: recompute`);
  }
});

test('partnership prospects (D7846): the Companies rule on every route; a refusal never says whether the record exists', async () => {
  const { env } = fixture();
  for (const who of WHO) {
    const made = await call(env, 'POST', '/api/research/partnership-prospects', who, { company_uid: 'co-served', objective: 'referral' });
    const missing = await call(env, 'POST', '/api/research/partnership-prospects', who, { company_uid: 'co-gone', objective: 'referral' });
    const list = await call(env, 'GET', '/api/research/partnership-prospects', who);
    const exported = await call(env, 'GET', '/api/research/partnership-prospects/export', who);
    const vocabulary = await call(env, 'GET', '/api/research/partnership-prospects/vocabulary', who);
    if (COMPANIES.has(who)) {
      assert.equal(made.status, 201, who);
      assert.equal(made.body.prospect.company.saved_name, 'Served Robotics', who);
      assert.equal(missing.status, 404, `${who}: a missing record reads not found`);
      assert.equal(list.status, 200, who);
      assert.deepEqual(list.body.items.map((i: any) => i.uid), [made.body.prospect.uid], `${who}: only their own`);
      assert.equal(exported.status, 200, who);
      assert.equal(vocabulary.status, 200, who);
      const one = await call(env, 'GET', `/api/research/partnership-prospects/${made.body.prospect.uid}`, who);
      assert.equal(one.status, 200, who);
    } else {
      for (const [label, r] of [['create', made], ['missing', missing], ['list', list], ['export', exported], ['vocabulary', vocabulary]] as const)
        refusedBody(r, `${who}: ${label}`);
      assert.deepEqual(made.body, missing.body, `${who}: the same answer whether or not the company exists`);
    }
  }
});

test('D7831 selection export: a file for each account the directory list admits; the list’s own refusal and no file for the rest', async () => {
  const { env } = fixture();
  const exportApp = new Hono<any>().route('/api/research/company-export', companyExport);
  exportApp.onError((error, c) => c.json({ detail: error.message }, error.message === 'Unauthorized' ? 401 : 500));
  const hit = async (who: string, uids: string[]) => {
    const a = ACCOUNTS[who];
    const token = await new SignJWT({ user_id: a.id, role: a.role }).setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await exportApp.fetch(new Request('http://t/api/research/company-export', { method: 'POST', headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ scope: 'selection', uids }) }), env, { waitUntil() {}, passThroughOnException() {} } as any);
    return { status: res.status, file: res.headers.get('Content-Disposition'), text: await res.text() };
  };
  const pinned: Record<string, string> = {};
  for (const who of WHO) {
    const one = await hit(who, ['co-served']);
    const gone = await hit(who, ['co-gone']);
    if (COMPANIES.has(who)) {
      assert.equal(one.status, 200, `${who}: ${one.text}`);
      assert.match(one.file ?? '', /^attachment; filename="companies-selection-1-companies-/, who);
      assert.match(one.text, /\r\nco-served,Served Robotics,/, who);
      assert.equal(gone.status, 409, `${who}: a missing record still reads as not there`);
    } else {
      const list = await call(env, 'GET', '/api/research/company-directory', who);
      refusedBody({ status: one.status, body: JSON.parse(one.text) }, `${who}: export`);
      assert.deepEqual(JSON.parse(one.text), list.body, `${who}: the list’s own refusal`);
      assert.deepEqual(gone, one, `${who}: the same answer whether or not the record exists`);
      assert.equal(one.file, null, `${who}: no file`);
    }
    pinned[who] = one.status === 200 ? 'file' : 'refused';
  }
  assert.deepEqual(pinned, {
    Founder: 'file', Advisor: 'file', Investor: 'refused', 'Operating Partner': 'refused', 'no licence': 'refused',
    'two licences': 'file', 'revoked grant': 'refused', 'active Lab': 'file', admin: 'file',
  });
});
