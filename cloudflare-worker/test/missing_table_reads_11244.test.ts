/**
 * #11244: two reads asked tables no migration creates, so their guarded failure
 * told everyone the same thing: the advisor's listMyTasks said "no tasks", and
 * Settings said LinkedIn is not connected. Each now reads the store that holds
 * the fact, on the full migrated schema.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import settings from '../src/routes/settings.ts';
import { executeTool } from '../src/services/advisor/tools.ts';
import { revoke } from '../src/services/linkedinConnections.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const SECRET = 'synthetic-missing-tables-11244-'.repeat(3);
const ME = 2, OTHER = 4;

function world() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  loadSchema(db);
  db.exec(`INSERT INTO users(id,uid,role,name,email,founder_id,is_active) VALUES
      (${ME},'u-me','founder','Mo Member','mo@example.test',102,1),(${OTHER},'u-other','founder','Otto Other','otto@example.test',104,1);
    INSERT INTO company_profiles(id,uid,company_name) VALUES (50,'co-a','Acme Holdings'),(60,'co-b','Beta Ltd'),(70,'co-c','Gone Ltd');
    INSERT INTO user_company_links(uid,company_id,user_id,role_in_company,is_primary_admin) VALUES
      ('l1',50,${ME},'Member',0),('l2',60,${ME},'Member',0),('l3',50,${OTHER},'Owner',1);
    INSERT INTO projects(id,name,founder_id,company_id) VALUES (10,'Closed to me',104,50);`);
  const env: any = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', APP_URL: 'https://app.example.test' };
  const task = (uid: string, title: string, due: string, o: { company?: number; who?: number | null; status?: string; project?: number } = {}) => {
    const who = o.who === undefined ? ME : o.who;
    db.prepare(`INSERT INTO compliance_events(uid,company_id,project_id,jurisdiction,event_type,title,due_date,completion_status,assignee_kind,assignee_user_id)
      VALUES (?,?,?,'US-DE','filing',?,?,?,?,?)`).run(uid, o.company ?? 50, o.project ?? null, title, due, o.status ?? 'pending', who === null ? null : 'person', who);
  };
  const list = async (args: unknown = {}) => {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(ME) as any;
    return await executeTool({ env, user, persona: 'founder', tiers: new Set(), conversationId: null }, 'listMyTasks', args) as any;
  };
  return { db, env, task, list };
}

test('listMyTasks returns the open compliance tasks assigned to the member, soonest due first', async () => {
  const w = world();
  try {
    assert.deepEqual((await w.list()).result, { count: 0, tasks: [] }, 'none assigned is an empty list');
    w.task('t-late', 'Annual report', '2027-03-01');
    w.task('t-soon', 'Registered agent renewal', '2027-01-15', { company: 60 });
    w.task('t-done', 'Filed already', '2026-11-01', { status: 'completed' });
    w.task('t-theirs', 'Someone else’s', '2027-01-01', { who: OTHER });
    w.task('t-nobody', 'Unassigned', '2027-01-01', { who: null });
    w.task('t-no-seat', 'On a company they left', '2027-01-01', { company: 70 });
    w.task('t-project', 'About a project they cannot open', '2027-01-01', { project: 10 });

    const out = await w.list();
    assert.deepEqual(out.result, { count: 2, tasks: [
      { uid: 't-soon', title: 'Registered agent renewal', due_at: '2027-01-15', status: 'open', company: 'Beta Ltd' },
      { uid: 't-late', title: 'Annual report', due_at: '2027-03-01', status: 'open', company: 'Acme Holdings' },
    ] });
    assert.deepEqual(out.cta.primary, { label: 'Open “Registered agent renewal”', route: '/account/companies/co-b/settings/compliance' });
    assert.deepEqual(out.cta.secondary, { label: 'See all tasks', route: '/calendar?layer=compliance' });

    const one = await w.list({ limit: 1 });
    assert.deepEqual([one.result.count, one.result.tasks.map((t: any) => t.uid)], [2, ['t-soon']], 'the count is of every task, not of the ones shown');
  } finally { w.db.close(); }
});

test('listMyTasks says a failed read is unreadable, never that there are no tasks', async () => {
  const w = world();
  try {
    w.db.exec('DROP TABLE user_company_links');
    const out = await w.list();
    assert.deepEqual(out.result, { count: null, tasks: null, unreadable: true });
    assert.deepEqual(out.cta.primary, { label: 'Open compliance', route: '/calendar?layer=compliance' });
  } finally { w.db.close(); }
});

test('Settings shows LinkedIn connected for the member who signed in with it, and not after they disconnect', async () => {
  const w = world();
  try {
    const app = new Hono();
    app.route('/api/settings', settings);
    const token = await new SignJWT({ user_id: ME }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const get = async (path: string) => {
      const r = await app.request(path, { headers: { Authorization: `Bearer ${token}` } }, w.env);
      assert.equal(r.status, 200, path); return await r.json() as any;
    };
    const seen = async () => [
      (await get('/api/settings/integrations')).accounts.find((a: any) => a.provider === 'linkedin').connected,
      (await get('/api/settings')).integrations.some((i: any) => i.provider === 'linkedin'),
    ];
    w.db.exec(`UPDATE users SET linkedin_sub = 'synthetic-sub-other' WHERE id = ${OTHER}`);
    assert.deepEqual(await seen(), [false, false], 'another member’s connection is not theirs');
    w.db.exec(`UPDATE users SET linkedin_sub = 'synthetic-sub-me' WHERE id = ${ME}`);
    assert.deepEqual(await seen(), [true, true]);
    // What POST /api/linkedin/disconnect clears.
    w.db.exec(`UPDATE users SET linkedin_sub = NULL WHERE id = ${ME}`); await revoke(w.env, ME);
    assert.deepEqual(await seen(), [false, false]);
  } finally { w.db.close(); }
});
