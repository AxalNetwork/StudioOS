// D10636 part 2 (#10636): a project milestone's owner, outcome metric, acceptance condition and revisions. The real
// routes over the whole migrated schema, foreign keys on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { d1Over } from './_d1_sqlite.mjs';
import { tableFromBaseline } from './_baseline.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { agentEngineEnabled } from '../src/routes/agent_engine.ts';
import { workItemRoutes } from '../src/routes/work_items.ts';

const secret = 'fixture'.repeat(12);
const OWNER = 10, MEMBER = 11, INVITED = 12, STRANGER = 13, GONE = 14, RIVAL = 15;
const AGENT = 'a'.repeat(32);
const sql = (f: string) => readFileSync(new URL(`../sql/migrations/${f}`, import.meta.url), 'utf8');

function world() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  for (const [id, name, founder, active] of [[OWNER, 'Pat Owner', 100, 1], [MEMBER, 'Max Member', 101, 1], [INVITED, 'Ida Invited', 102, 1],
    [STRANGER, 'Sam Stranger', 103, 1], [GONE, 'Gil Gone', 104, 0], [RIVAL, 'Ria Rival', 105, 1]] as const)
    db.prepare("INSERT INTO users (id,uid,email,name,role,founder_id,is_active,subscription_tier,subscription_status) VALUES (?,?,?,?,'founder',?,?,'growth','active')")
      .run(id, `u-${id}`, `fixture-${id}@example.test`, name, founder, active);
  for (const id of [100, 105]) db.prepare('INSERT INTO founders (id,uid,name,email) VALUES (?,?,?,?)').run(id, `f-${id}`, 'Founder', `founder-${id}@example.test`);
  db.exec("INSERT INTO projects (id,uid,name,founder_id) VALUES (7,'p-seven','Seven',100),(8,'p-eight','Eight',105)");
  db.exec("INSERT INTO project_members (project_id,user_id,role,status) VALUES (7,11,'advisor','accepted'),(7,14,'advisor','accepted'),(7,12,'advisor','pending')");
  db.prepare(`INSERT INTO team_agents (uid,scope_kind,project_id,role_key,first_name,last_name,model_id,sponsor_user_id,monthly_cap_microusd,created_by)
    VALUES (?,'project',7,'cfo','Carla','Cash','m',10,1000000,10)`).run(AGENT);
  db.exec('PRAGMA foreign_keys = ON');
  const DB = d1Over(db) as any;
  const app = new Hono();
  app.route('/api/teams', workItemRoutes(agentEngineEnabled));
  return { db, DB, app, env: { DB, JWT_SECRET: secret, ENVIRONMENT: 'development', AGENT_ENGINE: 'on', TEAM_AGENTS_ENABLED: 'true' } };
}
type W = ReturnType<typeof world>;
async function call(w: W, who: number, method: string, path = '', b?: unknown, project = 7) {
  const token = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
  const r = await w.app.request(`/api/teams/project/${project}/work/milestones${path}`, { method, headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` }, body: b === undefined ? undefined : JSON.stringify(b) }, w.env);
  const text = await r.text();
  assert.doesNotMatch(text, /@example\.test|"(owner_user_id|actor_user_id)"/, 'no email and no numeric user id');
  return { status: r.status, body: JSON.parse(text) as any };
}
async function create(w: W, b: Record<string, unknown> = {}) {
  const r = await call(w, OWNER, 'POST', '', { title: 'First ten teams', ...b });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.milestone;
}
/** A milestone as the code before this migration wrote it. */
const older = (w: W, uid = 'old') => w.db.prepare("INSERT INTO task_milestones (uid,project_id,title,description,due_on,created_by_user_id) VALUES (?,7,'Older','As it was','2026-12-01',10)").run(uid);
const stored = (w: W, uid: string) => ({ ...(w.db.prepare('SELECT * FROM task_milestones WHERE uid = ?').get(uid) as any) });
const history = (w: W, uid: string) => w.db.prepare('SELECT * FROM task_milestone_revisions WHERE milestone_uid = ? ORDER BY revision').all(uid) as any[];
const kinds = (w: W, uid: string) => history(w, uid).map((r) => [r.revision, r.kind, r.actor_user_id]);
const PAT = { kind: 'person', uid: 'u-10', name: 'Pat Owner' }, MAX = { kind: 'person', uid: 'u-11', name: 'Max Member' };

test('a milestone stores its owner, outcome metric and acceptance condition, and each change adds one row with the values after it', async () => {
  const w = world();
  try {
    const m = await create(w, { owner: 'u-10', outcome_metric: '  Paid team accounts ', acceptance_condition: ' Ten sign-ups ', due_on: '2027-01-31', description: 'Why' });
    assert.deepEqual([m.owner, m.outcome_metric, m.acceptance_condition, m.due_on, m.revision], [PAT, 'Paid team accounts', 'Ten sign-ups', '2027-01-31', 1]);
    const r = await call(w, OWNER, 'PATCH', `/${m.uid}`, { expected_revision: 1, owner: 'u-11', acceptance_condition: 'Ten paid for one month', due_on: '2027-02-28' });
    assert.equal(r.status, 200);
    const { revision, owner, acceptance_condition, due_on, outcome_metric, title, description } = r.body.milestone;
    assert.deepEqual([revision, owner, acceptance_condition, due_on, outcome_metric, title, description],
      [2, MAX, 'Ten paid for one month', '2027-02-28', 'Paid team accounts', 'First ten teams', 'Why']);
    const closed = (await call(w, OWNER, 'PATCH', `/${m.uid}`, { expected_revision: 2, state: 'closed' })).body.milestone;
    assert.deepEqual([closed.revision, closed.state, !!closed.closed_at], [3, 'closed', true]);
    assert.deepEqual(history(w, m.uid).map((h) => [h.revision, h.kind, h.actor_user_id, h.project_id, h.title, h.description, h.due_on, h.owner_user_id, h.outcome_metric, h.acceptance_condition, h.state, h.closed_at]), [
      [1, 'created', OWNER, 7, 'First ten teams', 'Why', '2027-01-31', OWNER, 'Paid team accounts', 'Ten sign-ups', 'open', null],
      [2, 'changed', OWNER, 7, 'First ten teams', 'Why', '2027-02-28', MEMBER, 'Paid team accounts', 'Ten paid for one month', 'open', null],
      [3, 'changed', OWNER, 7, 'First ten teams', 'Why', '2027-02-28', MEMBER, 'Paid team accounts', 'Ten paid for one month', 'closed', closed.closed_at],
    ]);
    const [listed] = (await call(w, MEMBER, 'GET')).body.milestones;
    assert.deepEqual(listed, { ...closed, open: 0, closed: 0 });
    const cleared = (await call(w, OWNER, 'PATCH', `/${m.uid}`, { expected_revision: 3, owner: null, outcome_metric: null, acceptance_condition: '  ' })).body.milestone;
    assert.deepEqual([cleared.revision, cleared.owner, cleared.outcome_metric, cleared.acceptance_condition], [4, null, null, null]);
  } finally { w.db.close(); }
});

test('a stale expected revision is refused with the milestone as it stands, and writes nothing', async () => {
  const w = world();
  try {
    const m = await create(w, { owner: 'u-10' });
    await call(w, OWNER, 'PATCH', `/${m.uid}`, { expected_revision: 1, title: 'Second' });
    const before = stored(w, m.uid);
    const r = await call(w, OWNER, 'PATCH', `/${m.uid}`, { expected_revision: 1, title: 'Third' });
    assert.deepEqual([r.status, r.body.error], [409, 'milestone_changed']);
    assert.deepEqual([r.body.milestone.uid, r.body.milestone.title, r.body.milestone.revision, r.body.milestone.owner], [m.uid, 'Second', 2, PAT]);
    assert.equal((await call(w, OWNER, 'PATCH', `/${m.uid}`, { expected_revision: 3, title: 'Third' })).status, 409, 'a revision that does not exist yet');
    for (const expected_revision of [null, '2', 0, 1.5]) {
      const bad = await call(w, OWNER, 'PATCH', `/${m.uid}`, { expected_revision, title: 'Third' });
      assert.deepEqual([bad.status, bad.body.error], [400, 'invalid_milestone'], String(expected_revision));
    }
    assert.deepEqual(stored(w, m.uid), before);
    assert.equal(history(w, m.uid).length, 2);
  } finally { w.db.close(); }
});

/** Runs `rival` after the outer request has read the milestone and before its batch lands. */
function raceBefore<T>(w: W, rival: () => Promise<T>) {
  const batch = w.DB.batch.bind(w.DB), out: { rival?: T } = {};
  w.DB.batch = async (s: any[]) => { w.DB.batch = batch; out.rival = await rival(); return batch(s); };
  return out;
}

test('two simultaneous edits: one wins, the other is refused with the winner’s record, and no revision is lost or repeated', async () => {
  const w = world();
  try {
    older(w); // no history yet, so both edits also try to record the found row
    for (const [i, sent] of [{ expected_revision: 1 }, {}].entries()) {
      const race = raceBefore(w, () => call(w, OWNER, 'PATCH', '/old', { ...sent, title: `Winner ${i}` }));
      const loser = await call(w, OWNER, 'PATCH', '/old', { ...sent, title: `Loser ${i}`, outcome_metric: 'Lost' });
      assert.equal(race.rival!.status, 200);
      assert.deepEqual([loser.status, loser.body.error, loser.body.milestone.title, loser.body.milestone.outcome_metric], [409, 'milestone_changed', `Winner ${i}`, null]);
      if (i === 0) await call(w, OWNER, 'PATCH', '/old', { title: 'Between' });
    }
    assert.deepEqual(history(w, 'old').map((h) => [h.revision, h.kind, h.title]), [[1, 'found', 'Older'], [2, 'changed', 'Winner 0'], [3, 'changed', 'Between'], [4, 'changed', 'Winner 1']]);
    assert.equal(stored(w, 'old').revision, 4);

    raceBefore(w, () => call(w, OWNER, 'DELETE', '/old'));
    assert.equal((await call(w, OWNER, 'PATCH', '/old', { title: 'Too late' })).status, 404, 'an edit that lost to a delete');
    assert.deepEqual(kinds(w, 'old').slice(-1), [[5, 'deleted', OWNER]]);
  } finally { w.db.close(); }
});

test('the change and its row land together or not at all', async () => {
  const w = world();
  try {
    const m = await create(w), before = stored(w, m.uid);
    await create(w, { title: 'Taken' });
    const r = await call(w, OWNER, 'PATCH', `/${m.uid}`, { title: 'taken' });
    assert.deepEqual([r.status, r.body.error], [409, 'milestone_exists']);
    w.db.exec("CREATE TRIGGER refuse_rows BEFORE INSERT ON task_milestone_revisions BEGIN SELECT RAISE(ABORT, 'no room'); END");
    const quiet = console.error; console.error = () => {};
    try {
      assert.ok((await call(w, OWNER, 'PATCH', `/${m.uid}`, { title: 'Unrecorded' })).status >= 400);
      assert.ok((await call(w, OWNER, 'POST', '', { title: 'Unrecorded' })).status >= 400);
      assert.ok((await call(w, OWNER, 'DELETE', `/${m.uid}`)).status >= 400);
    } finally { console.error = quiet; }
    assert.deepEqual(stored(w, m.uid), before);
    assert.equal((w.db.prepare('SELECT COUNT(*) AS n FROM task_milestones').get() as any).n, 2);
    assert.deepEqual(kinds(w, m.uid), [[1, 'created', OWNER]]);
  } finally { w.db.close(); }
});

test('an edit that changes only outer spaces, or nothing, writes no revision', async () => {
  const w = world();
  try {
    const m = await create(w, { owner: 'u-10', outcome_metric: 'Accounts', acceptance_condition: 'Ten', description: ' Why ', due_on: '2027-01-31' });
    const before = stored(w, m.uid);
    for (const b of [{}, { title: ' First ten teams ', description: 'Why\n', outcome_metric: ' Accounts', acceptance_condition: 'Ten ', due_on: '2027-01-31', owner: 'u-10', state: 'open' }]) {
      const r = await call(w, OWNER, 'PATCH', `/${m.uid}`, { expected_revision: 1, ...b });
      assert.deepEqual([r.status, r.body.milestone], [200, m]);
    }
    assert.deepEqual(stored(w, m.uid), before);
    assert.equal(history(w, m.uid).length, 1);
  } finally { w.db.close(); }
});

test('the owner is a person on this team; agents, outsiders and other ventures are refused', async () => {
  const w = world();
  try {
    const m = await create(w, { owner: 'u-11' });
    for (const owner of ['u-13', 'u-12', 'u-14', 'u-15', AGENT, 'nobody']) {
      const r = await call(w, OWNER, 'PATCH', `/${m.uid}`, { owner });
      assert.deepEqual([r.status, r.body.error], [422, 'owner_not_member'], owner);
      assert.equal((await call(w, OWNER, 'POST', '', { title: 'New', owner })).status, 422, owner);
    }
    for (const b of [{ owner: 11 }, { outcome_metric: 'x'.repeat(301) }, { acceptance_condition: 'x'.repeat(2001) }, { outcome_metric: 5 }]) {
      const r = await call(w, OWNER, 'PATCH', `/${m.uid}`, b);
      assert.deepEqual([r.status, r.body.error], [400, 'invalid_milestone'], Object.keys(b)[0]);
    }
    // Being named owner gives no right to edit.
    assert.equal((await call(w, MEMBER, 'PATCH', `/${m.uid}`, { title: 'Mine' })).status, 403);
    // Another venture's manager, through their own venture and through this one.
    for (const project of [7, 8]) {
      assert.equal((await call(w, RIVAL, 'PATCH', `/${m.uid}`, { title: 'Taken' }, project)).status, 404);
      assert.equal((await call(w, RIVAL, 'DELETE', `/${m.uid}`, undefined, project)).status, 404);
    }
    assert.deepEqual(kinds(w, m.uid), [[1, 'created', OWNER]]);
    // An owner who has left stays named, and resending them does not block another edit.
    w.db.exec('DELETE FROM project_members WHERE user_id = 11');
    const r = await call(w, OWNER, 'PATCH', `/${m.uid}`, { owner: 'u-11', title: 'After they left' });
    assert.deepEqual([r.status, r.body.milestone.owner], [200, MAX]);
  } finally { w.db.close(); }
});

test('an older milestone reads null for what nobody recorded; its first change keeps what it was; the Settings form still saves', async () => {
  const w = world();
  try {
    older(w);
    const [m] = (await call(w, OWNER, 'GET')).body.milestones;
    assert.deepEqual([m.owner, m.outcome_metric, m.acceptance_condition, m.revision], [null, null, null, 1]);
    assert.equal(history(w, 'old').length, 0);
    await call(w, OWNER, 'PATCH', '/old', { owner: 'u-10', outcome_metric: 'Accounts' });
    // What WorkSettings.jsx sends: the whole form and no expected_revision.
    const r = await call(w, OWNER, 'PATCH', '/old', { title: 'Older', due_on: null, state: 'open' });
    assert.deepEqual([r.status, r.body.milestone.revision, r.body.milestone.due_on, r.body.milestone.owner, r.body.milestone.outcome_metric], [200, 3, null, PAT, 'Accounts']);
    assert.deepEqual(history(w, 'old').map((h) => [h.revision, h.kind, h.actor_user_id, h.due_on, h.owner_user_id, h.description]), [
      [1, 'found', null, '2026-12-01', null, 'As it was'], [2, 'changed', OWNER, '2026-12-01', OWNER, 'As it was'], [3, 'changed', OWNER, null, OWNER, 'As it was'],
    ]);
  } finally { w.db.close(); }
});

test('a deleted milestone keeps its history, which cannot be rewritten and goes with the venture', async () => {
  const w = world();
  try {
    const m = await create(w, { owner: 'u-11', acceptance_condition: 'Ten' });
    older(w);
    for (const uid of [m.uid, 'old']) assert.equal((await call(w, OWNER, 'DELETE', `/${uid}`)).status, 200);
    assert.deepEqual((await call(w, OWNER, 'GET')).body.milestones, []);
    assert.deepEqual(kinds(w, m.uid), [[1, 'created', OWNER], [2, 'deleted', OWNER]]);
    assert.deepEqual(kinds(w, 'old'), [[1, 'found', null], [2, 'deleted', OWNER]]);
    const last = history(w, m.uid)[1];
    assert.deepEqual([last.title, last.owner_user_id, last.acceptance_condition], ['First ten teams', MEMBER, 'Ten']);
    // The title is free again, and the new milestone starts its own history.
    const again = await create(w);
    assert.equal(again.revision, 1);
    assert.deepEqual(kinds(w, again.uid), [[1, 'created', OWNER]]);
    await call(w, OWNER, 'DELETE', `/${again.uid}`);
    assert.throws(() => w.db.exec("UPDATE task_milestone_revisions SET title = 'Rewritten'"), /append only/);
    assert.throws(() => w.db.exec(`INSERT INTO task_milestone_revisions (milestone_uid,project_id,revision,kind,title,state,actor_user_id) VALUES ('${m.uid}',7,2,'changed','x','open',10)`), /UNIQUE/);
    w.db.exec('DELETE FROM team_agents WHERE project_id = 7; DELETE FROM project_members WHERE project_id = 7; DELETE FROM projects WHERE id = 7');
    assert.equal((w.db.prepare('SELECT COUNT(*) AS n FROM task_milestone_revisions').get() as any).n, 0);
  } finally { w.db.close(); }
});

test('the migration on a milestone already stored: every value stays, the new fields are null, and no history is made up', () => {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  try {
    db.exec(tableFromBaseline(sql('763_task_comments_labels_milestones.sql'), 'task_milestones'));
    db.exec("INSERT INTO task_milestones (id,uid,project_id,title,due_on,state,closed_at) VALUES (4,'m-4',7,'Kept','2026-11-30','closed','2026-11-29 10:00:00')");
    db.exec(sql('202612251951_10636_milestone_revisions.sql'));
    const { title, due_on, closed_at, owner_user_id, outcome_metric, acceptance_condition, revision } = db.prepare('SELECT * FROM task_milestones WHERE id = 4').get() as any;
    assert.deepEqual([title, due_on, closed_at, owner_user_id, outcome_metric, acceptance_condition, revision], ['Kept', '2026-11-30', '2026-11-29 10:00:00', null, null, null, 1]);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM task_milestone_revisions').get() as any).n, 0);
  } finally { db.close(); }
});
