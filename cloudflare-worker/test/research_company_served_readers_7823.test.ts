/**
 * D7823 (#7823): every reader of a company record answers a review status the same way.
 *
 * One synthetic directory, read by each switched reader: two served records from two publishers, one held, one
 * withdrawn, one excluded, and one uid that was never in the directory (removed). Held records are served but not
 * listed or counted; withdrawn and excluded ones are not served, and say so where saved work names them; a removed
 * record is the only one said to have left the directory. Access is checked where a switched route can be mounted
 * here: an admitted and a refused account get the answer main gives.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_company_served_readers_7823.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { getCompany, getCompanyPart, listCompanies, parseCompanyQuery } from '../src/services/researchCompanyDirectory.ts';
import { linkCandidatesToDirectory } from '../src/services/competitorDirectoryLink.ts';
import { readSubjects, subjectAndEvidenceLines, subjectFor } from '../src/routes/competitors.ts';
import comparisons, { directoryRows } from '../src/routes/research_project_comparisons.ts';
import projects from '../src/routes/research_projects.ts';
import researchOverview, { readCompanyAggregates } from '../src/routes/research_overview.ts';
import { specFor } from '../src/services/records/index.ts';
import { addCompetitor } from '../src/services/validateWriters.ts';
import { COMPANY_REVIEW_REASONS } from '../src/services/researchCompanyRead.ts';

const SECRET = 'unit-company-served-readers-7823-0123456789';
const USER = 701;
const OTHER = 702;
const SERVED = ['co-other', 'co-served'];
const NOT_SERVED = ['co-withdrawn', 'co-excluded'];

function fixture({ reviewed = true } = {}) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  // The canonical schema seeds the directory from its migrations; this test reads only its own synthetic records.
  db.exec('DELETE FROM research_company_directory');
  db.exec(`INSERT INTO users (id, email, name, role) VALUES (${USER}, 'owner@example.test', 'Owner', 'founder'),
                                                           (${OTHER}, 'other@example.test', 'Other', 'founder')`);
  const add = db.prepare(`INSERT INTO research_company_directory (uid, name, website, country, sector, source_name, source_url, as_of)
                          VALUES (?, ?, ?, 'Germany', 'robotics', ?, 'https://example.test/source', '2026-09-30')`);
  add.run('co-served', 'Served Robotics', 'https://served.example', 'Synthetic Registry A');
  add.run('co-other', 'Other Robotics', 'https://other.example', 'Synthetic Registry B');
  add.run('co-held', 'Held Robotics', 'https://held.example', 'Synthetic Registry A');
  add.run('co-withdrawn', 'Withdrawn Robotics', 'https://withdrawn.example', 'Synthetic Registry C');
  add.run('co-excluded', 'Excluded Robotics', 'https://excluded.example', 'Synthetic Registry C');
  if (reviewed) review(db);
  const env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
  return { db, env };
}

/** The review ledger's three non-admitted states. Called after saving work, to review a record saved work names. */
function review(db: InstanceType<typeof DatabaseSync>) {
  const put = db.prepare(`INSERT INTO research_company_reviews (uid, status, reason_code, reviewer, reviewed_on) VALUES (?, ?, ?, ${USER}, '2026-11-20')`);
  put.run('co-held', 'held', 'quality_hold');
  put.run('co-withdrawn', 'withdrawn', 'source_withdrawn');
  put.run('co-excluded', 'excluded', 'out_of_scope');
}

const query = (qs: string) => {
  const p = new URLSearchParams(qs);
  return parseCompanyQuery((k) => p.get(k) ?? undefined);
};

test('directory: lists, counts and facets hold only the served, unheld records', async () => {
  const { env } = fixture();
  const page = await listCompanies(env, query(''));
  assert.deepEqual(page.items.map((r: any) => r.uid).sort(), SERVED);
  assert.equal(page.total, 2);
  assert.equal(page.coverage.of, 2, 'coverage counts no held, withdrawn or excluded record');
  assert.deepEqual(page.facets.sector_labels, [{ label: 'robotics', count: 2 }]);
  assert.deepEqual(page.facets.countries.map((c: any) => c.count), [2]);
  assert.equal((await listCompanies(env, query('q=held'))).total, 0, 'a search never finds a held record');
});

test('directory: a held profile opens and says so; withdrawn, excluded and removed answer as an unknown uid', async () => {
  const { env } = fixture();
  const held = await getCompany(env, 'co-held');
  assert.equal(held?.item.review_status, 'held');
  assert.equal(held?.item.review_reason, COMPANY_REVIEW_REASONS.quality_hold);
  assert.deepEqual(held?.peers.rows.map((r: any) => r.uid).sort(), SERVED, 'peers are listed records only');
  const served = await getCompany(env, 'co-served');
  assert.equal(served?.item.review_status, 'not_recorded');
  assert.deepEqual(served?.peers.rows.map((r: any) => r.uid), ['co-other']);
  assert.equal(served?.peers.total, 1);
  for (const uid of [...NOT_SERVED, 'co-gone']) assert.equal(await getCompany(env, uid), null, uid);
  assert.ok(await getCompanyPart(env, 'co-held', 'sources'));
  for (const uid of NOT_SERVED) assert.equal(await getCompanyPart(env, uid, 'sources'), null, uid);
});

test('candidate linking: a held record still links; a withdrawn or excluded one never does', async () => {
  const { env } = fixture();
  const read = await linkCandidatesToDirectory(env.DB, [
    { id: 'a', name: 'Held Robotics' }, { id: 'b', name: 'Withdrawn Robotics' },
    { id: 'c', name: 'Excluded Robotics' }, { id: 'd', name: 'Served Robotics' },
  ]);
  assert.equal(read.status, 'read');
  assert.deepEqual(Object.fromEntries(read.byId), { a: 'co-held', b: null, c: null, d: 'co-served' });
});

test('analysis subjects: one state per record, and an export never says a withdrawn record left the directory', async () => {
  const { env } = fixture();
  const subjects = await readSubjects(env, ['co-served', 'co-held', 'co-withdrawn', 'co-excluded', 'co-gone']);
  assert.deepEqual(Object.fromEntries([...subjects].map(([uid, s]) => [uid, s.state])), {
    'co-served': 'listed', 'co-held': 'held', 'co-withdrawn': 'withdrawn', 'co-excluded': 'withdrawn', 'co-gone': 'removed',
  });
  assert.equal(subjects.get('co-held')?.row?.name, 'Held Robotics');
  assert.equal(subjects.get('co-held')?.reason, COMPANY_REVIEW_REASONS.quality_hold);
  assert.equal(subjects.get('co-withdrawn')?.row, null, 'a withdrawn record exposes no values');
  assert.equal(subjects.get('co-withdrawn')?.reason, COMPANY_REVIEW_REASONS.source_withdrawn);
  assert.equal(subjects.get('co-excluded')?.reason, COMPANY_REVIEW_REASONS.out_of_scope);

  assert.ok('subject' in await subjectFor(env, 'co-held'), 'a held company can still be analysed');
  assert.deepEqual(await subjectFor(env, 'co-withdrawn'), { refusal: {
    status: 404, error: 'subject_withdrawn',
    message: `That company record has been withdrawn from the directory. ${COMPANY_REVIEW_REASONS.source_withdrawn}` } });
  assert.equal((await subjectFor(env, 'co-gone') as any).refusal.error, 'subject_not_found');

  const withdrawn = subjectAndEvidenceLines({ uid: 'co-withdrawn', name: null, website: null, website_verified_at: null, read: 'withdrawn',
    reason: COMPANY_REVIEW_REASONS.source_withdrawn }, null, 'complete')[0];
  assert.equal(withdrawn, `Subject: co-withdrawn · the company record has been withdrawn from the directory · ${COMPANY_REVIEW_REASONS.source_withdrawn}`);
  assert.doesNotMatch(withdrawn, /is not in the directory/);
  const held = subjectAndEvidenceLines({ uid: 'co-held', name: 'Held Robotics', website: 'https://held.example', website_verified_at: null,
    read: 'held', reason: COMPANY_REVIEW_REASONS.quality_hold }, null, 'complete')[0];
  assert.equal(held, `Subject: Held Robotics (co-held) · held.example · website not verified · held · ${COMPANY_REVIEW_REASONS.quality_hold}`);
  const gone = subjectAndEvidenceLines({ uid: 'co-gone', name: null, website: null, website_verified_at: null, read: 'not_found' }, null, 'complete')[0];
  assert.equal(gone, 'Subject: co-gone · the company record is not in the directory');
});

test('comparison read: held carries its status; withdrawn and excluded are not served', async () => {
  const { env } = fixture();
  const rows = await directoryRows(env, 'company', ['co-served', 'co-held', 'co-withdrawn', 'co-excluded', 'co-gone']);
  assert.deepEqual([...rows.keys()].sort(), ['co-held', 'co-served']);
  assert.equal(rows.get('co-held')?.review_status, 'held');
});

const app = new Hono().route('/api/research/projects', comparisons).route('/api/research/projects', projects)
  .route('/api/research/overview', researchOverview);
app.onError((error, c) => c.json({ detail: error.message }, error.message === 'Unauthorized' ? 401 : 500));

async function call(env: any, method: string, path: string, body?: unknown, who: number | null = USER) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (who != null) {
    headers.Authorization = `Bearer ${await new SignJWT({ user_id: who, role: 'founder' }).setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET))}`;
  }
  const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env);
  return { status: response.status, body: await response.json() as any };
}

test('saved comparison: a record reviewed after saving keeps its saved name, says its state, and shows no values', async () => {
  const { db, env } = fixture({ reviewed: false });
  const project = (await call(env, 'POST', '/api/research/projects', { question: 'Which robotics companies compete here?' })).body.item.uid;
  const uids = ['co-served', 'co-held', 'co-withdrawn'];
  assert.equal((await call(env, 'POST', `/api/research/projects/${project}/subjects`, { kind: 'company', uids })).status, 200);
  assert.equal((await call(env, 'POST', `/api/research/projects/${project}/comparisons`, { kind: 'company', uids })).status, 201);
  review(db);
  db.exec(`UPDATE research_company_directory SET name = 'Renamed while held' WHERE uid = 'co-held'`);

  const read = await call(env, 'GET', `/api/research/projects/${project}/comparisons`);
  assert.equal(read.status, 200);
  const byUid = Object.fromEntries(read.body.comparisons[0].members.map((m: any) => [m.uid, m]));
  assert.deepEqual([byUid['co-served'].state, byUid['co-held'].state, byUid['co-withdrawn'].state], ['listed', 'held', 'withdrawn']);
  assert.equal(byUid['co-held'].name, 'Held Robotics', 'the saved name, never the held record’s fresh one');
  assert.equal(byUid['co-withdrawn'].name, 'Withdrawn Robotics');
  assert.equal(byUid['co-held'].values, null);
  assert.equal(byUid['co-withdrawn'].values, null);
  assert.ok(byUid['co-served'].values, 'a listed member keeps its values');
  assert.deepEqual(read.body.subjects.map((s: any) => s.state).sort(), ['held', 'listed', 'withdrawn']);

  // Access as on main: no account is 401, another owner is 404.
  assert.equal((await call(env, 'GET', `/api/research/projects/${project}/comparisons`, undefined, null)).status, 401);
  assert.equal((await call(env, 'GET', `/api/research/projects/${project}/comparisons`, undefined, OTHER)).status, 404);
});

test('overview: one company read, counts only listed records, and names every publisher', async () => {
  const { env } = fixture();
  const stats = await readCompanyAggregates(env, 12);
  assert.equal(stats.total, 2);
  assert.deepEqual(stats.publishers, ['Synthetic Registry A', 'Synthetic Registry B'], 'no publisher of a withdrawn record');
  const res = await call(env, 'GET', '/api/research/overview');
  assert.equal(res.status, 200);
  const label = 'company records from 2 publishers: Synthetic Registry A, Synthetic Registry B';
  assert.equal(res.body.totals.companies.source, label);
  assert.equal(res.body.totals.companies.value, 2);
  assert.equal(res.body.competition.source, label);
  assert.doesNotMatch(JSON.stringify(res.body), /\bmix\b|Wikidata \(CC0\), research_company_directory/);
  // Access as on main: the overview is open to every signed-in account, and refuses no account.
  assert.equal((await call(env, 'GET', '/api/research/overview', undefined, null)).status, 401);
  assert.equal((await call(env, 'GET', '/api/research/overview', undefined, OTHER)).status, 200);
});

test('Validate: the picker offers only listed records; the writer takes a held one and refuses a withdrawn one', async () => {
  const { db, env } = fixture();
  db.exec(`INSERT INTO projects (id, name) VALUES (1, 'Synthetic venture')`);
  const spec = specFor('validate', 'market-intelligence')!;
  // D7824: the picker's directory list is for an account the Companies rule admits, so this reader is a Founder.
  const ctx = { env, projectId: 1, user: { id: USER, role: 'founder' } } as any;
  const options = await spec.formOptions!(ctx, { q: 'robotics' }) as any;
  assert.deepEqual(options.directory.map((d: any) => d.value).sort(), SERVED);
  const held = await addCompetitor(env, { projectId: 1, userId: USER, directory_uid: 'co-held' });
  assert.equal(held.added, true);
  for (const uid of NOT_SERVED) {
    await assert.rejects(addCompetitor(env, { projectId: 1, userId: USER, directory_uid: uid }), (e: any) => e.status === 404, uid);
  }
});
