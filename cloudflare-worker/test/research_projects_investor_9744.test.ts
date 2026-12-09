/**
 * D9744 (#9744) — an investor's My Research reads only their own projects. The
 * screen admits an investor (`frontend/src/routes/researchProjects.jsx`); the
 * Worker gate is unchanged: every project route answers only the caller's rows.
 * Two investors and a founder, invented, against the canonical migrations.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_projects_investor_9744.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { d1Over } from './_d1_sqlite.mjs';
import projects from '../src/routes/research_projects.ts';
import briefs from '../src/routes/research_project_briefs.ts';

const app = new Hono().route('/api/research/projects', projects).route('/api/research/projects', briefs);
app.onError((error, c) => c.json({ detail: error.message }, error.message === 'Unauthorized' ? 401 : 500));
const SECRET = 'unit-research-projects-investor-9744-0123456789';
const sql = (name: string) => readFileSync(new URL(`../sql/${name}`, import.meta.url), 'utf8');
const MIGRATION = 'migrations/202611092035_research_projects.sql';

function fixture() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  const baseline = sql('schema_baseline.sql');
  db.exec(baseline.match(/CREATE TABLE users \([\s\S]*?;/)![0]);
  db.exec(baseline.match(/CREATE TABLE projects \([\s\S]*?;/)![0]);
  db.exec(baseline.match(/CREATE TABLE activity_logs \([\s\S]*?;/)![0]);
  db.exec(sql('migrations/213_research_library.sql'));
  db.exec(sql('migrations/221_research_ask_sessions.sql'));
  db.exec(sql('migrations/202611151315_6272_ask_history_cleared.sql'));
  db.exec(sql('migrations/385_research_disposition_collections.sql'));
  db.exec(sql(MIGRATION));
  db.exec(sql('migrations/202611131239_5157_research_project_briefs.sql'));
  db.exec("INSERT INTO users (id,email,name,role) VALUES (701,'investor-a@example.test','Investor A','investor'),(702,'investor-b@example.test','Investor B','investor'),(703,'founder@example.test','Founder','founder')");
  db.exec(`INSERT INTO research_documents (id,uid,owner_user_id,title,r2_key,index_state,created_at) VALUES
    (1,'doc-indexed',701,'EU Data Act','r/1','indexed','2026-11-01 10:00:00'),
    (2,'doc-pending',701,'Power prices','r/2','pending','2026-11-02 10:00:00'),
    (3,'doc-failed',701,'Investor memo','r/3','failed','2026-11-03 10:00:00'),
    (4,'other-doc',702,'Other file','r/4','indexed','2026-11-04 10:00:00')`);
  db.exec(`INSERT INTO research_collections (id,uid,owner_user_id,name,created_by) VALUES (1,'col-own',701,'EU regulation',701),(2,'col-other',702,'Theirs',702)`);
  db.exec('INSERT INTO research_collection_documents (collection_id,document_id,created_by) VALUES (1,1,701),(1,3,701),(2,4,702)');
  db.exec("INSERT INTO research_ask_sessions (id,uid,owner_user_id) VALUES (1,'ses-own',701),(2,'ses-other',702)");
  db.exec(`INSERT INTO research_ask_answers (id,uid,session_id,owner_user_id,question,answer,reason,citations) VALUES
    (1,'ans-own',1,701,'What applies?','The Act','answered','[{"document_uid":"doc-indexed","n":1},{"document_uid":"doc-indexed","n":2},{"title":"legacy","n":3}]'),
    (2,'ans-other',2,702,'Private?','Private','answered','[]')`);
  db.exec('PRAGMA foreign_keys=ON');
  const statements: string[] = [];
  const underlying = d1Over(db);
  const DB = { ...underlying, prepare(query: string) { statements.push(query); return underlying.prepare(query); } };
  return { db, statements, env: { DB, JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any };
}
type F = ReturnType<typeof fixture>;
async function call(f: F, method: string, path: string, body?: unknown, who: number | null = 701) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (who != null) {
    headers.Authorization = `Bearer ${await new SignJWT({ user_id: who, role: who === 703 ? 'founder' : 'investor' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET))}`;
  }
  const response = await app.request(`/api/research/projects${path}`, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, f.env);
  return { status: response.status, body: await response.json() as any };
}

const create = async (f: F, who: number, question: string) => {
  const r = await call(f, 'POST', '', { question }, who);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.item.uid as string;
};

test('an investor creates, lists and reads their own project', async () => {
  const f = fixture();
  const uid = await create(f, 701, 'Is [Fund A]’s thesis still open to a seed round?');
  const list = await call(f, 'GET', '', undefined, 701);
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.items.map((p: any) => p.uid), [uid]);
  const read = await call(f, 'GET', `/${uid}`, undefined, 701);
  assert.equal(read.status, 200);
  assert.equal(read.body.item.uid, uid);
});

test('another investor, or a founder, cannot list, read, change or link an investor’s project', async () => {
  const f = fixture();
  const mine = await create(f, 701, 'Is [Fund A]’s thesis still open to a seed round?');
  const theirs = await create(f, 702, 'What does [Fund B] lead?');
  const founders = await create(f, 703, 'Is EU GPU capacity a market a seed company can enter?');

  assert.deepEqual((await call(f, 'GET', '', undefined, 702)).body.items.map((p: any) => p.uid), [theirs]);
  assert.deepEqual((await call(f, 'GET', '', undefined, 701)).body.items.map((p: any) => p.uid), [mine]);

  const snapshot = () => f.db.prepare('SELECT owner_user_id, title, status, archived_at, updated_at FROM research_projects ORDER BY owner_user_id').all().map((r: any) => ({ ...r }));
  const before = snapshot();
  for (const [who, uid] of [[702, mine], [703, mine], [701, theirs], [701, founders]] as const) {
    assert.equal((await call(f, 'GET', `/${uid}`, undefined, who)).status, 404, `read ${uid} as ${who}`);
    assert.equal((await call(f, 'PATCH', `/${uid}`, { title: 'Taken' }, who)).status, 404, `update ${uid} as ${who}`);
    assert.equal((await call(f, 'POST', `/${uid}/archive`, {}, who)).status, 404, `archive ${uid} as ${who}`);
  }
  assert.deepEqual(snapshot(), before, 'no refused write changed a row');
  assert.equal(before.length, 3);
});
