// D10636 part 3 (#10636): a milestone's history with reasons, a delete held to the revision read, and evidence bound to
// one exact revision. The real routes over the whole migrated schema, foreign keys on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { agentEngineEnabled } from '../src/routes/agent_engine.ts';
import { workItemRoutes } from '../src/routes/work_items.ts';
import { HISTORY_MAX, SOURCE_MAX } from '../src/services/agents/milestoneEvidence.ts';

const secret = 'fixture'.repeat(12);
const OWNER = 10, MEMBER = 11, STRANGER = 13, RIVAL = 15;
const PAT = { kind: 'person', uid: 'u-10', name: 'Pat Owner' }, MAX = { kind: 'person', uid: 'u-11', name: 'Max Member' };

function world() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  for (const [id, name, founder] of [[OWNER, 'Pat Owner', 100], [MEMBER, 'Max Member', 101], [STRANGER, 'Sam Stranger', 103], [RIVAL, 'Ria Rival', 105]] as const)
    db.prepare("INSERT INTO users (id,uid,email,name,role,founder_id,is_active,subscription_tier,subscription_status) VALUES (?,?,?,?,'founder',?,1,'growth','active')")
      .run(id, `u-${id}`, `fixture-${id}@example.test`, name, founder);
  for (const id of [100, 105]) db.prepare('INSERT INTO founders (id,uid,name,email) VALUES (?,?,?,?)').run(id, `f-${id}`, 'Founder', `founder-${id}@example.test`);
  db.exec("INSERT INTO projects (id,uid,name,founder_id) VALUES (7,'p-seven','Seven',100),(8,'p-eight','Eight',105)");
  db.exec("INSERT INTO project_members (project_id,user_id,role,status) VALUES (7,11,'advisor','accepted')");
  db.exec('PRAGMA foreign_keys = ON');
  const DB = d1Over(db) as any;
  const app = new Hono();
  app.route('/api/teams', workItemRoutes(agentEngineEnabled));
  return { db, DB, app, env: { DB, JWT_SECRET: secret, ENVIRONMENT: 'development', AGENT_ENGINE: 'on', TEAM_AGENTS_ENABLED: 'true' } };
}
type W = ReturnType<typeof world>;
async function call(w: W, who: number, method: string, path = '', b?: unknown, project = 7, claims: Record<string, unknown> = {}) {
  const token = await new SignJWT({ user_id: who, ...claims }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
  const r = await w.app.request(`/api/teams/project/${project}/work/${path}`, { method, headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` }, body: b === undefined ? undefined : JSON.stringify(b) }, w.env);
  const text = await r.text();
  assert.doesNotMatch(text, /@example\.test|"[a-z_]*user_id"/, 'no email and no numeric user id');
  return { status: r.status, body: JSON.parse(text) as any };
}
const ok = async (p: ReturnType<typeof call>) => { const r = await p; assert.ok(r.status < 300, JSON.stringify(r)); return r.body; };
const create = async (w: W, b = {}) => (await ok(call(w, OWNER, 'POST', 'milestones', { title: 'First ten teams', ...b }))).milestone;
const patch = (w: W, uid: string, b: unknown, who = OWNER, project = 7) => call(w, who, 'PATCH', `milestones/${uid}`, b, project);
const read = async (w: W, uid: string, who = OWNER) => ok(call(w, who, 'GET', `milestones/${uid}/history`));
const record = (w: W, uid: string, b: unknown, who = OWNER, project = 7) => call(w, who, 'POST', `milestones/${uid}/evidence`, b, project);
const count = (w: W, table: string) => (w.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n;
/** Every table this part writes, so a refusal can be shown to have written nothing. */
const all = (w: W) => JSON.stringify(['task_milestones', 'task_milestone_revisions', 'task_milestone_evidence', 'task_milestone_evidence_withdrawals'].map((t) => w.db.prepare(`SELECT * FROM ${t}`).all()));
const release = (w: W, id: number, project: number, tag: string, published: string | null = '2026-12-01T10:00:00Z', url: string | null = `https://example.test/${tag}`) =>
  w.db.prepare('INSERT INTO roadmap_releases (id,project_id,repository,tag,name,published_at,url) VALUES (?,?,?,?,?,?,?)').run(id, project, 'axal/app', tag, null, published, url);
/** A work item with its events, in the order the board writes them. */
function item(w: W, n: number, events: Array<[string, Record<string, unknown>, number?]>, { project = 7, status = 'done', review = 'approved' as string | null } = {}) {
  w.db.prepare(`INSERT INTO scope_tasks (id,uid,scope_kind,project_id,task_number,title,status,board_column,review_state,created_by_user_id) VALUES (?,?,'project',?,?,?,?,?,?,10)`)
    .run(n, `t-${n}`, project, n, `Item ${n}`, status, ['done', 'cancelled'].includes(status) ? 'done' : 'backlog', review);
  for (const [kind, detail, actor = OWNER] of events) w.db.prepare("INSERT INTO scope_task_events (task_id,actor_user_id,kind,detail_json,created_at) VALUES (?,?,?,?,'2026-12-02 09:00:00')").run(n, actor, kind, JSON.stringify(detail));
}
const DONE = ['moved', { from: 'in_review', to: 'done' }] as [string, any], APPROVED = ['reviewed', { decision: 'approve' }, MEMBER] as [string, any, number];
const REOPENED = ['moved', { from: 'done', to: 'in_progress' }] as [string, any];
/** Runs `rival` after the outer request has read the milestone and before its batch lands. */
function raceBefore(w: W, rival: () => Promise<unknown>) {
  const batch = w.DB.batch.bind(w.DB);
  w.DB.batch = async (s: any[]) => { w.DB.batch = batch; await rival(); return batch(s); };
}

test('history reads newest first: who, when, why, and each field from its old value to its new one', async () => {
  const w = world();
  try {
    const m = await create(w, { due_on: '2027-01-31', owner: 'u-10', acceptance_condition: 'Ten sign-ups', reason: ' Board asked ' });
    await ok(patch(w, m.uid, { expected_revision: 1, acceptance_condition: 'Ten paid for one month' }));
    await ok(patch(w, m.uid, { expected_revision: 2, due_on: '2027-02-28', owner: 'u-11', reason: '  Billing keys arrive late ' }));
    await ok(patch(w, m.uid, { expected_revision: 3, state: 'closed', reason: '   ' }));
    const h = await read(w, m.uid, MEMBER);
    assert.deepEqual(h.revisions.map((r: any) => [r.revision, r.kind, r.actor, r.reason, r.changes]), [
      [4, 'changed', PAT, null, [{ field: 'state', from: 'open', to: 'closed' }]],
      [3, 'changed', PAT, 'Billing keys arrive late', [{ field: 'due_on', from: '2027-01-31', to: '2027-02-28' }, { field: 'owner', from: PAT, to: MAX }]],
      [2, 'changed', PAT, null, [{ field: 'acceptance_condition', from: 'Ten sign-ups', to: 'Ten paid for one month' }]],
      [1, 'created', PAT, 'Board asked', []],
    ]);
    assert.ok(h.revisions.every((r: any) => /^\d{4}-\d\d-\d\d /.test(r.at)));
    assert.deepEqual(h.revisions[1].values, { title: 'First ten teams', description: null, due_on: '2027-02-28', owner: MAX, outcome_metric: null, acceptance_condition: 'Ten paid for one month', state: 'open' });
    assert.deepEqual([h.milestone.uid, h.milestone.revision, h.more], [m.uid, 4, false]);
  } finally { w.db.close(); }
});

test('a reason is at most 500 characters of text; a refused one saves nothing', async () => {
  const w = world();
  try {
    const m = await create(w), before = all(w);
    for (const reason of ['x'.repeat(501), 5, ['late']]) {
      for (const r of [await patch(w, m.uid, { title: 'New', reason }), await call(w, OWNER, 'DELETE', `milestones/${m.uid}`, { reason }), await call(w, OWNER, 'POST', 'milestones', { title: 'Other', reason })])
        assert.deepEqual([r.status, r.body.error], [400, 'invalid_reason']);
    }
    assert.equal(all(w), before);
    await ok(patch(w, m.uid, { title: 'New', reason: 'x'.repeat(500) }));
    assert.equal((await read(w, m.uid)).revisions[0].reason.length, 500);
  } finally { w.db.close(); }
});

test('a due date must be a real day', async () => {
  const w = world();
  try {
    for (const due_on of ['2027-02-31', '2027-13-01', '2027-2-1', 'soon']) {
      const r = await call(w, OWNER, 'POST', 'milestones', { title: 'Day', due_on });
      assert.deepEqual([r.status, r.body.error], [400, 'invalid_milestone'], due_on);
    }
    assert.equal((await create(w, { due_on: '2028-02-29' })).due_on, '2028-02-29');
  } finally { w.db.close(); }
});

test('an older milestone reads no history until its first change, then the row it was found as, with nobody named', async () => {
  const w = world();
  try {
    w.db.exec("INSERT INTO task_milestones (uid,project_id,title,created_by_user_id) VALUES ('old',7,'Older',10)");
    assert.deepEqual([(await read(w, 'old')).milestone.title, (await read(w, 'old')).revisions], ['Older', []]);
    await ok(patch(w, 'old', { title: 'Renamed', reason: 'Clearer' }));
    assert.deepEqual((await read(w, 'old')).revisions.map((r: any) => [r.revision, r.kind, r.actor, r.reason, r.changes]),
      [[2, 'changed', PAT, 'Clearer', [{ field: 'title', from: 'Older', to: 'Renamed' }]], [1, 'found', null, null, []]]);
  } finally { w.db.close(); }
});

test('a deleted milestone still answers with its history and its reason; a delete of a stale revision is refused', async () => {
  const w = world();
  try {
    const m = await create(w);
    item(w, 1, [], { status: 'open', review: null });
    w.db.exec('UPDATE scope_tasks SET milestone_id = (SELECT id FROM task_milestones)');
    await ok(patch(w, m.uid, { title: 'Second' }));
    const before = all(w);
    const stale = await call(w, OWNER, 'DELETE', `milestones/${m.uid}`, { expected_revision: 1 });
    assert.deepEqual([stale.status, stale.body.error, stale.body.milestone.title, stale.body.milestone.revision], [409, 'milestone_changed', 'Second', 2]);
    assert.equal((await call(w, OWNER, 'DELETE', `milestones/${m.uid}`, [])).status, 400);
    assert.equal(all(w), before);
    // An edit that lands while the delete is under way is never deleted unseen, and its task keeps its milestone.
    raceBefore(w, () => patch(w, m.uid, { title: 'Third' }));
    const lost = await call(w, OWNER, 'DELETE', `milestones/${m.uid}`, { expected_revision: 2 });
    assert.deepEqual([lost.status, lost.body.milestone.title, lost.body.milestone.revision], [409, 'Third', 3]);
    assert.ok((w.db.prepare('SELECT milestone_id FROM scope_tasks').get() as any).milestone_id);
    assert.deepEqual((await read(w, m.uid)).revisions.map((r: any) => r.kind), ['changed', 'changed', 'created']);
    await ok(call(w, OWNER, 'DELETE', `milestones/${m.uid}`, { expected_revision: 3, reason: 'Merged into another' }));
    const h = await read(w, m.uid, MEMBER);
    assert.deepEqual([h.milestone, h.revisions[0].revision, h.revisions[0].kind, h.revisions[0].reason, h.revisions[0].changes, h.revisions[0].values.title], [null, 4, 'deleted', 'Merged into another', [], 'Third']);
    assert.equal((w.db.prepare('SELECT milestone_id FROM scope_tasks').get() as any).milestone_id, null);
    assert.equal((await call(w, OWNER, 'DELETE', `milestones/${m.uid}`)).status, 404);
  } finally { w.db.close(); }
});

test('two edits at once: the refused one can be made again on the revision that stands, and both stay in the history', async () => {
  const w = world();
  try {
    const m = await create(w);
    raceBefore(w, () => patch(w, m.uid, { expected_revision: 1, due_on: '2027-03-01', reason: 'Theirs' }));
    const mine = await patch(w, m.uid, { expected_revision: 1, title: 'Mine', reason: 'My reason' });
    assert.deepEqual([mine.status, mine.body.milestone.due_on, mine.body.milestone.revision], [409, '2027-03-01', 2]);
    await ok(patch(w, m.uid, { expected_revision: mine.body.milestone.revision, title: 'Mine', reason: 'My reason' }));
    assert.deepEqual((await read(w, m.uid)).revisions.map((r: any) => [r.revision, r.reason]), [[3, 'My reason'], [2, 'Theirs'], [1, null]]);
    assert.equal((await read(w, m.uid)).milestone.due_on, '2027-03-01', 'their change survived mine');
  } finally { w.db.close(); }
});

test('an owner or editor whose account is gone reads as somebody unnamed, never as nobody', async () => {
  const w = world();
  try {
    const m = await create(w, { owner: 'u-11' });
    w.db.exec('PRAGMA foreign_keys = OFF');
    w.db.exec('DELETE FROM users WHERE id = 11; UPDATE task_milestones SET created_by_user_id = NULL');
    const h = await read(w, m.uid), gone = { kind: 'person', uid: null, name: null };
    assert.deepEqual([h.milestone.owner, h.revisions[0].values.owner, h.revisions[0].actor], [gone, gone, PAT]);
    // Two people whose accounts are both gone are still two people.
    w.db.exec('UPDATE task_milestones SET owner_user_id = 14, revision = 2');
    w.db.exec("INSERT INTO task_milestone_revisions (milestone_uid,project_id,revision,kind,title,owner_user_id,state,actor_user_id) SELECT uid,7,2,'changed',title,14,'open',10 FROM task_milestones");
    assert.deepEqual((await read(w, m.uid)).revisions[0].changes, [{ field: 'owner', from: gone, to: gone }]);
  } finally { w.db.close(); }
});

test('only the team reads the history and the evidence; another venture reaches neither through its own project', async () => {
  const w = world();
  try {
    const m = await create(w);
    release(w, 1, 7, 'v1');
    const e = (await ok(record(w, m.uid, { expected_revision: 1, kind: 'release', ref: '1' }))).evidence;
    const before = all(w);
    for (const [who, project] of [[STRANGER, 7], [RIVAL, 7], [RIVAL, 8]] as const) {
      const at = `${who} through ${project}`;
      assert.equal((await call(w, who, 'GET', `milestones/${m.uid}/history`, undefined, project)).status, 404, at);
      assert.equal((await record(w, m.uid, { expected_revision: 1, kind: 'release', ref: '1' }, who, project)).status, 404, at);
      assert.equal((await call(w, who, 'POST', `milestones/${m.uid}/evidence/${e.uid}/withdraw`, { reason: 'Mine' }, project)).status, 404, at);
    }
    for (const who of [STRANGER, RIVAL]) assert.equal((await call(w, who, 'GET', 'milestone-evidence')).status, 404);
    const theirs = await ok(call(w, RIVAL, 'GET', 'milestone-evidence', undefined, 8));
    assert.deepEqual([theirs.milestones, theirs.sources.releases.items], [[], []]);
    // A member reads, and cannot record or withdraw.
    const shared = await ok(call(w, MEMBER, 'GET', 'milestone-evidence'));
    assert.deepEqual([shared.milestones[0].evidence.length, shared.can_edit, (await ok(call(w, OWNER, 'GET', 'milestone-evidence'))).can_edit], [1, false, true]);
    for (const r of [await record(w, m.uid, { expected_revision: 1, kind: 'release', ref: '1' }, MEMBER), await call(w, MEMBER, 'POST', `milestones/${m.uid}/evidence/${e.uid}/withdraw`, { reason: 'x' })])
      assert.deepEqual([r.status, r.body.error], [403, 'not_manager']);
    assert.equal(all(w), before);
    assert.equal((await call(w, OWNER, 'GET', 'milestones/nobody/history')).status, 404);
  } finally { w.db.close(); }
});

test('a support session reads milestones and writes nothing in the founder’s name', async () => {
  const w = world();
  try {
    const m = await create(w);
    release(w, 1, 7, 'v1');
    const e = (await ok(record(w, m.uid, { expected_revision: 1, kind: 'release', ref: '1' }))).evidence;
    const before = all(w), as = (method: string, path: string, b?: unknown) => call(w, OWNER, method, path, b, 7, { impersonated_by: 99 });
    for (const [method, path, b] of [['POST', 'milestones', { title: 'Theirs' }], ['PATCH', `milestones/${m.uid}`, { title: 'Theirs' }], ['DELETE', `milestones/${m.uid}`],
      ['POST', `milestones/${m.uid}/evidence`, { expected_revision: 1, kind: 'release', ref: '1' }], ['POST', `milestones/${m.uid}/evidence/${e.uid}/withdraw`, { reason: 'Theirs' }]] as const) {
      const r = await as(method, path, b);
      assert.deepEqual([r.status, r.body.error], [403, 'support_session_refused'], `${method} ${path}`);
    }
    assert.equal(all(w), before);
    const seen = await ok(as('GET', 'milestone-evidence'));
    assert.deepEqual([seen.can_edit, seen.milestones[0].evidence.length, (await as('GET', `milestones/${m.uid}/history`)).status], [false, 1, 200]);
  } finally { w.db.close(); }
});

test('evidence belongs to the exact revision it was recorded against, and does not follow the milestone to the next one', async () => {
  const w = world();
  try {
    const m = await create(w);
    release(w, 1, 7, 'v1');
    item(w, 5, [DONE, APPROVED]);
    const one = (await ok(record(w, m.uid, { expected_revision: 1, kind: 'release', ref: '1' }))).evidence;
    assert.deepEqual([one.ref, one.revision, one.kind, one.detail, one.reviewed_by, one.recorded_by, one.withdrawn],
      ['1', 1, 'release', { repository: 'axal/app', tag: 'v1', name: null, published_at: '2026-12-01T10:00:00Z', url: 'https://example.test/v1', prerelease: false }, null, PAT, null]);
    const two = (await ok(record(w, m.uid, { expected_revision: 1, kind: 'reviewed_work', ref: 't-5' }))).evidence;
    assert.deepEqual([two.detail, two.reviewed_by], [{ number: 5, title: 'Item 5', reviewed_at: '2026-12-02 09:00:00' }, MAX]);
    const twice = await record(w, m.uid, { expected_revision: 1, kind: 'release', ref: '1' });
    assert.deepEqual([twice.status, twice.body.error], [409, 'evidence_exists']);
    let [row] = (await ok(call(w, OWNER, 'GET', 'milestone-evidence'))).milestones;
    assert.deepEqual([row.revision, row.evidence.map((e: any) => e.uid), !!row.revised_at], [1, [one.uid, two.uid], true]);

    await ok(patch(w, m.uid, { expected_revision: 1, acceptance_condition: 'Ten paid' }));
    [row] = (await ok(call(w, OWNER, 'GET', 'milestone-evidence'))).milestones;
    assert.deepEqual([row.revision, row.evidence], [2, []]);
    assert.deepEqual((await read(w, m.uid)).revisions.map((r: any) => r.evidence.map((e: any) => e.uid)), [[], [one.uid, two.uid]]);
    // The new revision needs its own evidence, and the same release may be recorded for it.
    const stale = await record(w, m.uid, { expected_revision: 1, kind: 'release', ref: '1' });
    assert.deepEqual([stale.status, stale.body.error, stale.body.milestone.revision], [409, 'milestone_changed', 2]);
    assert.equal((await ok(record(w, m.uid, { expected_revision: 2, kind: 'release', ref: '1' }))).evidence.revision, 2);
  } finally { w.db.close(); }
});

test('an edit that lands while evidence is being recorded refuses the evidence', async () => {
  const w = world();
  try {
    const m = await create(w);
    release(w, 1, 7, 'v1');
    raceBefore(w, () => patch(w, m.uid, { title: 'Moved on' }));
    const r = await record(w, m.uid, { expected_revision: 1, kind: 'release', ref: '1' });
    assert.deepEqual([r.status, r.body.error, r.body.milestone.revision, count(w, 'task_milestone_evidence')], [409, 'milestone_changed', 2, 0]);
  } finally { w.db.close(); }
});

test('evidence on an older milestone first keeps the revision it belongs to', async () => {
  const w = world();
  try {
    w.db.exec("INSERT INTO task_milestones (uid,project_id,title,created_by_user_id) VALUES ('old',7,'Older',10)");
    release(w, 1, 7, 'v1');
    await ok(record(w, 'old', { expected_revision: 1, kind: 'release', ref: '1' }));
    assert.deepEqual((await read(w, 'old')).revisions.map((r: any) => [r.revision, r.kind, r.evidence.length]), [[1, 'found', 1]]);
    assert.equal((await ok(call(w, OWNER, 'GET', 'milestone-evidence'))).milestones[0].revised_at, null, 'nobody recorded when it was made');
  } finally { w.db.close(); }
});

test('only this project’s own release, or an item approved in its latest review and still closed, is evidence', async () => {
  const w = world();
  try {
    const m = await create(w);
    release(w, 1, 7, 'v1'); release(w, 2, 8, 'theirs'); release(w, 3, 7, 'v0', null, 'javascript:alert(1)');
    item(w, 1, [DONE], { review: null });                                            // finished, never reviewed
    item(w, 2, [['reviewed', { decision: 'request_changes' }], DONE], { review: 'changes_requested' });
    item(w, 3, [DONE, APPROVED, REOPENED], { status: 'open' });                       // approved, then reopened
    item(w, 4, [DONE, APPROVED, REOPENED, DONE]);                                     // …and closed again, unreviewed
    item(w, 5, [DONE, APPROVED]);
    item(w, 6, [DONE, APPROVED, REOPENED, DONE, APPROVED]);                           // approved a second time
    item(w, 7, [DONE, APPROVED], { project: 8 });
    item(w, 8, [DONE, APPROVED], { status: 'cancelled' });                            // closed as not done
    const { sources } = await ok(call(w, OWNER, 'GET', 'milestone-evidence'));
    assert.deepEqual(sources.releases.items.map((r: any) => [r.ref, r.detail.tag, r.detail.url]), [['1', 'v1', 'https://example.test/v1'], ['3', 'v0', null]]);
    assert.deepEqual(sources.reviewed_work.items.map((r: any) => [r.ref, r.reviewed_by.name]), [['t-6', 'Max Member'], ['t-5', 'Max Member']]);
    const before = all(w);
    for (const [kind, ref] of [['release', '2'], ['release', '99'], ['release', '1 OR 1=1'], ['release', '01'], ['release', ' 1'], ...[1, 2, 3, 4, 7, 8, 99].map((n) => ['reviewed_work', `t-${n}`])]) {
      const r = await record(w, m.uid, { expected_revision: 1, kind, ref });
      assert.deepEqual([r.status, r.body.error], [404, 'evidence_not_found'], `${kind} ${ref}`);
    }
    for (const b of [{ kind: 'release', ref: '1' }, { expected_revision: 1, kind: 'note', ref: '1' }, { expected_revision: 1, kind: 'release' }, { expected_revision: 1, kind: 'release', ref: 1 }])
      assert.deepEqual([(await record(w, m.uid, b)).body.error], ['invalid_evidence'], JSON.stringify(b));
    assert.equal(all(w), before);
    await ok(record(w, m.uid, { expected_revision: 1, kind: 'reviewed_work', ref: 't-6' }));
  } finally { w.db.close(); }
});

test('recorded evidence keeps what the source said that day, cannot be rewritten, and is corrected by a withdrawal', async () => {
  const w = world();
  try {
    const m = await create(w);
    release(w, 1, 7, 'v1');
    const e = (await ok(record(w, m.uid, { expected_revision: 1, kind: 'release', ref: '1' }))).evidence;
    w.db.exec("UPDATE roadmap_releases SET tag = 'v1-moved', url = NULL");
    const kept = (await read(w, m.uid)).revisions[0].evidence[0];
    assert.deepEqual(kept, e);
    assert.throws(() => w.db.exec("UPDATE task_milestone_evidence SET revision = 2"), /append only/);
    const path = `milestones/${m.uid}/evidence/${e.uid}/withdraw`;
    for (const b of [{}, { reason: ' ' }]) assert.equal((await call(w, OWNER, 'POST', path, b)).body.error, 'reason_required');
    const other = await create(w, { title: 'Other' });
    assert.equal((await call(w, OWNER, 'POST', `milestones/${other.uid}/evidence/${e.uid}/withdraw`, { reason: 'x' })).status, 404, 'through another milestone');
    const gone = (await ok(call(w, OWNER, 'POST', path, { reason: ' Wrong release ' }))).evidence;
    assert.deepEqual([gone.withdrawn.reason, gone.withdrawn.by, !!gone.withdrawn.at, gone.detail], ['Wrong release', PAT, true, e.detail]);
    const again = await call(w, OWNER, 'POST', path, { reason: 'Again' });
    assert.deepEqual([again.status, again.body.error], [409, 'evidence_withdrawn']);
    assert.throws(() => w.db.exec("UPDATE task_milestone_evidence_withdrawals SET reason = 'x'"), /append only/);
    // Both stay in the history; only standing evidence shows beside the milestone, and the right record can follow.
    await ok(record(w, m.uid, { expected_revision: 1, kind: 'release', ref: '1' }));
    const row = (await ok(call(w, OWNER, 'GET', 'milestone-evidence'))).milestones.find((x: any) => x.uid === m.uid);
    assert.deepEqual([row.evidence.map((x: any) => x.detail.tag), (await read(w, m.uid)).revisions[0].evidence.map((x: any) => !!x.withdrawn)], [['v1-moved'], [true, false]]);
  } finally { w.db.close(); }
});

test('the repository reads connected, failing, not connected or unreadable, each as itself', async () => {
  const w = world();
  try {
    await create(w);
    release(w, 1, 7, 'v1');
    const state = async () => { const { releases } = (await ok(call(w, OWNER, 'GET', 'milestone-evidence'))).sources; return [releases.state, releases.items.length]; };
    const connect = (id: number, project: number, status: string) => w.db.prepare("INSERT INTO integrations (id,uid,user_id,provider_key,auth_type,status,config_json) VALUES (?,?,?,'github','oauth2',?,?)").run(id, `i-${id}`, id, status, JSON.stringify({ project_id: project }));
    assert.deepEqual(await state(), ['not_connected', 1], 'what was synced before stays readable');
    connect(RIVAL, 8, 'active');
    assert.deepEqual(await state(), ['not_connected', 1], 'another project’s connection is not this one’s');
    connect(OWNER, 7, 'disconnected');
    assert.deepEqual(await state(), ['not_connected', 1]);
    w.db.exec("UPDATE integrations SET status = 'error' WHERE user_id = 10");
    assert.deepEqual(await state(), ['failing', 1]);
    connect(MEMBER, 7, 'active');
    assert.deepEqual(await state(), ['connected', 1]);
    w.db.exec('ALTER TABLE roadmap_releases RENAME COLUMN tag TO tag_gone');
    const quiet = console.error; console.error = () => {};
    try { assert.deepEqual(await state(), ['unreadable', 0]); } finally { console.error = quiet; }
  } finally { w.db.close(); }
});

test('long lists are cut at the newest and say so', async () => {
  const w = world();
  try {
    const m = await create(w);
    const add = w.db.prepare("INSERT INTO task_milestone_revisions (milestone_uid,project_id,revision,kind,title,state,actor_user_id) VALUES (?,7,?,'changed',?,'open',10)");
    for (let n = 2; n <= HISTORY_MAX + 1; n++) add.run(m.uid, n, `T${n}`);
    for (let n = 1; n <= SOURCE_MAX + 1; n++) { release(w, n, 7, `v${n}`, `2026-01-01T00:00:${String(n % 60).padStart(2, '0')}Z`); item(w, n, [DONE, APPROVED]); }
    const h = await read(w, m.uid);
    assert.deepEqual([h.more, h.revisions.length, h.revisions[0].revision, h.revisions.at(-1).revision, h.revisions.at(-1).changes[0].from], [true, HISTORY_MAX, HISTORY_MAX + 1, 2, 'First ten teams']);
    const { releases, reviewed_work } = (await ok(call(w, OWNER, 'GET', 'milestone-evidence'))).sources;
    assert.deepEqual([releases.more, releases.items.length, releases.items[0].ref, reviewed_work.more, reviewed_work.items.length, reviewed_work.items[0].ref], [true, SOURCE_MAX, String(SOURCE_MAX + 1), true, SOURCE_MAX, `t-${SOURCE_MAX + 1}`]);
  } finally { w.db.close(); }
});

test('deleting the venture takes the evidence with it', async () => {
  const w = world();
  try {
    const m = await create(w);
    release(w, 1, 7, 'v1');
    const e = (await ok(record(w, m.uid, { expected_revision: 1, kind: 'release', ref: '1' }))).evidence;
    await ok(call(w, OWNER, 'POST', `milestones/${m.uid}/evidence/${e.uid}/withdraw`, { reason: 'x' }));
    await ok(call(w, OWNER, 'DELETE', `milestones/${m.uid}`));
    assert.deepEqual([(await read(w, m.uid)).revisions.map((r: any) => r.evidence.length)], [[0, 1]], 'a deleted milestone keeps its evidence');
    assert.equal((await record(w, m.uid, { expected_revision: 2, kind: 'release', ref: '1' })).status, 404);
    w.db.exec('DELETE FROM project_members WHERE project_id = 7; DELETE FROM projects WHERE id = 7');
    assert.deepEqual([count(w, 'task_milestone_evidence'), count(w, 'task_milestone_evidence_withdrawals')], [0, 0]);
  } finally { w.db.close(); }
});
