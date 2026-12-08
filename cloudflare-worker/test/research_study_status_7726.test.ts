/** D7726 (#7726): study completeness and needs-review over the complete migrated schema, through the mounted routes.
 * Completeness is presence and counts under the fixed state table; needs-review reads every reference through the
 * D7721 registry and the pinned sizing versions through #7725's superseded-evidence export; acknowledging re-pins and
 * keeps the earlier pin readable; the list read counts several projects in one request.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { d1Over } from './_d1_sqlite.mjs';
import { openSchema } from './_schema_once.mjs';
import refs from '../src/routes/research_study_refs.ts';
import questions from '../src/routes/research_study_questions.ts';
import status from '../src/routes/research_study_status.ts';
import * as validate from '../src/services/studyRefs/validate.ts';
import { topicState, TOPIC_OWN_FIELDS, resolutionReasons, repinTarget } from '../src/services/studyStatus.ts';
import { STUDY_REF_TOPICS } from '../src/services/studyRefs/types.ts';

const app = new Hono().route('/api/research/projects', status).route('/api/research/projects', refs).route('/api/research/projects', questions);
app.onError((e, c) => c.json({ error: e.message }, e.message === 'Unauthorized' ? 401 : 500));
const SECRET = 'unit-study-status-7726-0123456789abcdef';
const OWNER = 701;
const open: { close(): void }[] = [];
test.after(() => { for (const db of open) db.close(); });

const OBS = `INSERT INTO research_market_observations (id,source_id,metric_key,metric_label,geography_type,geography_code,period,value,unit,
  observation_status,retrieved_at,source_observation_key,vintage,supersedes_observation_id) VALUES`;

function fixture() {
  const db = openSchema();
  open.push(db);
  db.exec(`PRAGMA foreign_keys=ON;
    INSERT INTO founders (id,name,email) VALUES (50,'Ada','ada@example.test'), (60,'Bo','bo@example.test');
    INSERT INTO users (id,email,name,role,founder_id,is_active) VALUES (701,'one@example.test','One','founder',50,1), (702,'two@example.test','Two','founder',60,1);
    INSERT INTO research_projects (id,uid,owner_user_id,title,question,created_by) VALUES
      (1,'project-own',701,'T','Q',701), (2,'project-other',702,'T','Q',702), (3,'project-second',701,'T','Q',701), (4,'project-nostudy',701,'T','Q',701);
    INSERT INTO research_studies (project_id,owner_user_id,created_by) VALUES (1,701,701), (2,702,702), (3,701,701);
    INSERT INTO projects (id,uid,name,founder_id,tam,sam,som) VALUES (10,'v-ten','Ten',50,1000,100,10), (11,'v-eleven','Eleven',60,2000,200,20);
    INSERT INTO project_members (project_id,user_id,role,status) VALUES (11,701,'cofounder','accepted');
    INSERT INTO market_sizing_versions (id,uid,project_id,version_number,formula_version,tam,sam,som,som_limit,horizon_months) VALUES
      (1,'sizing-ten-1',10,1,2,1000,100,10,'win_rate',24), (2,'sizing-eleven-1',11,1,2,2000,200,20,'win_rate',24);
    INSERT INTO research_project_findings (id,uid,project_id,owner_user_id,kind,text,state,proposed_text,decided_by,created_by,updated_at) VALUES
      (1,'finding-one',1,701,'conclusion','secret finding',NULL,NULL,701,701,'2026-11-19 10:00:00');
    ${OBS} (1,'world-bank','population','Population','country','FRA','2024',68000000,'people','actual','2026-10-01T00:00:00Z','pop-fra-2024','v1',NULL),
      (3,'world-bank','enterprises','Enterprises','country','FRA','2027',41.2,'enterprises','estimate','2026-11-01T00:00:00Z','syn:FRA:2027','v1',NULL);`);
  const base = d1Over(db);
  const hooks: { beforeBatch?: () => void; prepared: string[] } = { prepared: [] };
  const DB = {
    ...base,
    prepare(sql: string) { hooks.prepared.push(sql); return base.prepare(sql); },
    async batch(stmts: any[]) { const before = hooks.beforeBatch; delete hooks.beforeBatch; before?.(); return base.batch(stmts); },
  };
  return { db, hooks, env: { DB, JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any };
}
type F = ReturnType<typeof fixture>;
async function call(f: F, method: string, path: string, body?: unknown, who = OWNER, project: string | null = 'project-own', support = false) {
  const token = await new SignJWT({ user_id: who, role: 'founder', ...(support ? { impersonated_by: 9000 } : {}) }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const url = project == null ? `/api/research/projects${path}` : `/api/research/projects/${project}${path}`;
  const r = await app.request(url, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, f.env);
  return { status: r.status, body: await r.json() as any };
}
const ok = (r: { status: number; body: any }, s = 200) => { assert.equal(r.status, s, JSON.stringify(r.body)); return r.body; };
const add = async (f: F, kind: string, source_key: string, topic: string, project = 'project-own') =>
  ok(await call(f, 'POST', '/study/refs', { kind, source_key, topic }, OWNER, project), 201).ref;
const question = async (f: F, topic: string, extra: Record<string, unknown> = {}, project = 'project-own') => {
  const b = ok(await call(f, 'POST', '/study/questions', { topic, text: `What about ${topic}?`, ...extra }, OWNER, project), 201);
  return b.questions.find((q: any) => q.uid === b.uid);
};
const version = (f: F, uid: string) => Number(f.db.prepare('SELECT version FROM research_study_questions WHERE uid = ?').get(uid).version);
const link = async (f: F, q: string, body: Record<string, unknown>) => ok(await call(f, 'POST', `/study/questions/${q}/links`, { ...body, version: version(f, q) }), 201);
const completeness = async (f: F, project = 'project-own') => ok(await call(f, 'GET', '/study/completeness', undefined, OWNER, project));
const review = async (f: F, project = 'project-own') => ok(await call(f, 'GET', '/study/needs-review', undefined, OWNER, project));
const topic = (c: any, t: string) => c.topics.find((x: any) => x.topic === t);

test('an empty study returns seven nothing_recorded, each listing what it counted and which kinds are not available yet', async () => {
  const f = fixture();
  // A follow-on issue declares a kind that is not built yet: the topic lists it, and the state does not move.
  validate.kinds.push({ kind: 'validate_interview', topics: ['demand', 'channels'], available: false, summary_fields: [],
    async locate() { return null; }, async resolve() { return new Map(); } });
  try {
    const c = await completeness(f);
    assert.equal(c.recorded, true);
    assert.deepEqual(c.topics.map((t: any) => t.topic), [...STUDY_REF_TOPICS]);
    for (const t of c.topics) {
      assert.equal(t.state, 'nothing_recorded', t.topic);
      assert.deepEqual(Object.keys(t.facts.own_fields), [...TOPIC_OWN_FIELDS[t.topic as keyof typeof TOPIC_OWN_FIELDS]]);
      assert.deepEqual(t.facts.references, {});
      assert.deepEqual(t.facts.questions, { open: 0, answered: 0, set_aside: 0 });
      assert.deepEqual(t.facts.links, { supporting: 0, contradicting: 0, context: 0 });
      assert.equal('score' in t || 'percent' in t || 'percentage' in t, false);
    }
    assert.deepEqual(topic(c, 'demand').kinds_not_available, ['validate_interview']);
    assert.deepEqual(topic(c, 'channels').kinds_not_available, ['validate_interview']);
    assert.deepEqual(topic(c, 'size').kinds_not_available, []);
  } finally { validate.kinds.pop(); }
  assert.deepEqual(topic(await completeness(f), 'demand').kinds_not_available, []);
  // A project with no study is not a study of seven empty topics.
  assert.deepEqual(await completeness(f, 'project-nostudy'), { recorded: false, topics: null });
});

test('the state table: contradicting evidence wins over answered; answered with nothing open is addressed; anything recorded is in progress', async () => {
  const f = fixture();
  f.db.exec(`UPDATE research_studies SET product = 'Widget', business_model = 'Subscription' WHERE project_id = 1;
    INSERT INTO research_study_segments (id,uid,project_id,name,buyer,size_band,customer_countries_json,beachhead,position,created_by)
      VALUES (1,'segment-live',1,'SMB','Ops lead','10-49','["FR"]',1,1,701), (2,'segment-gone',1,'Old','X',NULL,NULL,0,2,701);
    UPDATE research_study_segments SET archived_at = datetime('now') WHERE id = 2;`);
  const comp = await question(f, 'competition', { status: 'answered', answer: 'Two incumbents' });
  await link(f, comp.uid, { finding_uid: 'finding-one', direction: 'contradicts' });
  const demand = await question(f, 'demand', { status: 'answered', answer: 'Yes' });
  await link(f, demand.uid, { finding_uid: 'finding-one', direction: 'supports' });
  await question(f, 'risks', { status: 'answered', answer: 'Low' });
  await question(f, 'risks');
  await add(f, 'market_observation', '1', 'channels');
  const c = await completeness(f);
  assert.equal(topic(c, 'competition').state, 'contradicting_evidence');
  assert.deepEqual(topic(c, 'competition').facts.questions, { open: 0, answered: 1, set_aside: 0 });
  assert.equal(topic(c, 'competition').facts.links.contradicting, 1);
  assert.equal(topic(c, 'demand').state, 'addressed');
  assert.equal(topic(c, 'demand').facts.links.supporting, 1);
  assert.equal(topic(c, 'risks').state, 'in_progress', 'an open question keeps a topic in progress');
  assert.equal(topic(c, 'channels').state, 'in_progress');
  assert.deepEqual(topic(c, 'channels').facts.references, { market_observation: 1 });
  // The study's own fields, live segments only.
  assert.equal(topic(c, 'customer_definition').state, 'in_progress');
  assert.deepEqual(topic(c, 'customer_definition').facts.own_fields,
    { 'study.product': true, 'study.product_boundary': false, 'segments.live': 1, 'segments.with_buyer_or_end_user': 1, 'segments.beachhead': 1 });
  assert.deepEqual(topic(c, 'size').facts.own_fields, { 'study.horizon_months': false, 'segments.with_size_basis': 1, 'segments.with_customer_countries': 1 });
  assert.equal(topic(c, 'pricing').state, 'in_progress');
  // The table as a function, on its own.
  const blank = () => ({ own_fields: {}, references: {}, questions: { open: 0, answered: 0, set_aside: 0 }, links: { supporting: 0, contradicting: 0, context: 0 } });
  assert.equal(topicState(blank()), 'nothing_recorded');
  assert.equal(topicState({ ...blank(), questions: { open: 0, answered: 0, set_aside: 1 } }), 'in_progress');
  assert.equal(topicState({ ...blank(), own_fields: { 'study.product': false, 'segments.live': 0 } }), 'nothing_recorded');
  assert.equal(topicState({ ...blank(), links: { supporting: 0, contradicting: 0, context: 1 } }), 'in_progress');
  assert.equal(topicState({ ...blank(), questions: { open: 1, answered: 1, set_aside: 0 } }), 'in_progress');
  assert.equal(topicState({ ...blank(), questions: { open: 0, answered: 1, set_aside: 0 }, links: { supporting: 0, contradicting: 1, context: 0 } }), 'contradicting_evidence');
});

test('a reference whose observation gained a newer row needs review, with the question linked to it and nothing else; acknowledging re-pins and keeps the earlier pin', async () => {
  const f = fixture();
  const obs = await add(f, 'market_observation', '1', 'size');
  const steady = await add(f, 'directory_market', 'ai', 'competition');
  const q = await question(f, 'size');
  const other = await question(f, 'competition');
  await link(f, q.uid, { target_kind: 'reference', ref_uid: obs.uid, direction: 'supports' });
  await link(f, other.uid, { target_kind: 'reference', ref_uid: steady.uid, direction: 'supports' });
  assert.deepEqual((await review(f)).references, [], 'nothing changed yet');
  f.db.exec(`${OBS} (2,'world-bank','population','Population','country','FRA','2024',68400000,'people','actual','2026-11-20T00:00:00Z','pop-fra-2024','v2',1)`);
  const r = await review(f);
  assert.equal(r.references.length, 1);
  const e = r.references[0];
  assert.deepEqual([e.ref_uid, e.kind, e.state, e.reasons, e.pinned_version, e.current_version, e.can_acknowledge],
    [obs.uid, 'market_observation', 'ok', ['newer_version'], '1', '2', true]);
  assert.deepEqual(e.questions.map((x: any) => [x.uid, x.direction]), [[q.uid, 'supports']]);
  assert.deepEqual(e.decisions, []);
  assert.deepEqual(r.findings_question_changed, []);

  const missing = await call(f, 'POST', `/study/refs/${obs.uid}/acknowledge`, {});
  assert.deepEqual([missing.status, missing.body.error], [400, 'invalid_review']);
  const ack = ok(await call(f, 'POST', `/study/refs/${obs.uid}/acknowledge`, { note: 'Checked the v2 revision: secret reason' }), 201).review;
  assert.deepEqual([ack.earlier_version, ack.new_version, ack.repinned], ['1', '2', true]);
  assert.deepEqual((await review(f)).references, [], 'the entry clears');
  const pinned = ok(await call(f, 'GET', '/study/refs')).refs.find((x: any) => x.uid === obs.uid);
  assert.deepEqual([pinned.pinned_version, pinned.is_current, pinned.pinned.value], ['2', true, 68400000]);
  // The earlier pin stays readable in the history; the receipt names versions, never the note.
  const h = ok(await call(f, 'GET', '/study/review-history'));
  assert.equal(h.total, 1);
  assert.deepEqual([h.reviews[0].ref_uid, h.reviews[0].earlier_version, h.reviews[0].new_version, h.reviews[0].note],
    [obs.uid, '1', '2', 'Checked the v2 revision: secret reason']);
  assert.deepEqual([h.reviews[0].earlier.state, h.reviews[0].earlier.pinned.value], ['ok', 68000000]);
  const receipts = f.db.prepare("SELECT details FROM activity_logs WHERE action = 'research_study_ref_acknowledged'").all();
  assert.equal(receipts.length, 1);
  assert.doesNotMatch(String(receipts[0].details), /secret/);
  // Nothing left to acknowledge now.
  const again = await call(f, 'POST', `/study/refs/${obs.uid}/acknowledge`, { note: 'again' });
  assert.deepEqual([again.status, again.body.error], [409, 'ref_already_current']);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM research_study_ref_reviews').get().n, 1);
});

test('a gone or refused reference cannot be acknowledged; it can be removed', async () => {
  const f = fixture();
  const ver = await add(f, 'sizing_version', 'sizing-eleven-1', 'size');
  const fig = await add(f, 'market_observation', '1', 'demand');
  const q = await question(f, 'size');
  await link(f, q.uid, { target_kind: 'reference', ref_uid: ver.uid, direction: 'supports', note: 'secret link note' });
  f.db.exec("UPDATE project_members SET status = 'removed' WHERE user_id = 701");
  f.db.exec('PRAGMA foreign_keys=OFF; DELETE FROM research_market_observations WHERE id = 1; PRAGMA foreign_keys=ON;');
  const r = await review(f);
  const refused = r.references.find((x: any) => x.ref_uid === ver.uid);
  const gone = r.references.find((x: any) => x.ref_uid === fig.uid);
  assert.deepEqual([refused.state, refused.reasons, refused.can_acknowledge, refused.can_remove], ['refused', ['refused'], false, true]);
  assert.equal('label' in refused || 'pinned_version' in refused || 'current_version' in refused, false, 'nothing the source holds');
  assert.deepEqual(refused.questions.map((x: any) => x.uid), [q.uid]);
  assert.deepEqual([gone.state, gone.reasons, gone.can_acknowledge], ['gone', ['gone'], false]);
  for (const uid of [ver.uid, fig.uid]) {
    const a = await call(f, 'POST', `/study/refs/${uid}/acknowledge`, { note: 'try' });
    assert.deepEqual([a.status, a.body.error], [409, 'ref_not_repinnable'], uid);
    ok(await call(f, 'DELETE', `/study/refs/${uid}`));
  }
  assert.deepEqual((await review(f)).references, []);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM research_study_ref_reviews').get().n, 0);
  assert.equal((await call(f, 'POST', '/study/refs/no-such-ref/acknowledge', { note: 'x' })).status, 404);
});

test('a referenced sizing version with a superseded input is listed with that input; a newer version re-pins to its uid', async () => {
  const f = fixture();
  f.db.exec(`INSERT INTO market_sizing_input_estimates (version_id,scenario,input_key,estimate_no,used,value,original_value,unit,source_kind,observation_id)
    VALUES (2,'base','population',1,1,41200,41200,'enterprises','observation',3), (1,'base','population',1,1,1,1,'enterprises','observation',3);`);
  const ver = await add(f, 'sizing_version', 'sizing-eleven-1', 'size');
  const q = await question(f, 'size');
  await link(f, q.uid, { target_kind: 'reference', ref_uid: ver.uid, direction: 'supports' });
  assert.deepEqual((await review(f)).references, []);
  f.db.exec(`${OBS} (4,'world-bank','enterprises','Enterprises','country','FRA','2027',52.0,'enterprises','estimate','2026-11-20T00:00:00Z','syn:FRA:2027','v2',3)`);
  const [e] = (await review(f)).references;
  assert.deepEqual([e.ref_uid, e.reasons, e.pinned_version, e.current_version, e.can_acknowledge], [ver.uid, ['inputs_superseded'], '1', '1', true]);
  assert.deepEqual(e.superseded_inputs.map((s: any) => [s.scenario, s.input_key, s.observation_id, s.newest_observation_id, s.newest_vintage]),
    [['base', 'population', 3, 4, 'v2']], 'the input, and only this version\'s (venture 10 is not read)');
  assert.deepEqual(e.questions.map((x: any) => x.uid), [q.uid]);
  // Still the newest version: acknowledging keeps the pin and records the superseded input as seen.
  const ack = ok(await call(f, 'POST', `/study/refs/${ver.uid}/acknowledge`, { note: 'Seen v2' }), 201).review;
  assert.deepEqual([ack.repinned, ack.inputs_seen, ack.new_version], [false, 1, '1']);
  assert.deepEqual((await review(f)).references, []);
  // A later version: the reference re-pins to that version's own record.
  f.db.exec(`INSERT INTO market_sizing_versions (id,uid,project_id,version_number,formula_version,tam,sam,som,som_limit,horizon_months)
    VALUES (3,'sizing-eleven-2',11,2,2,2100,210,21,'win_rate',24)`);
  const [n] = (await review(f)).references;
  assert.deepEqual([n.reasons, n.pinned_version, n.current_version], [['newer_version'], '1', '2']);
  ok(await call(f, 'POST', `/study/refs/${ver.uid}/acknowledge`, { note: 'Move to v2' }), 201);
  const row = f.db.prepare('SELECT source_key, pinned_version, label FROM research_study_refs WHERE uid = ?').get(ver.uid);
  assert.deepEqual({ ...row }, { source_key: 'sizing-eleven-2', pinned_version: '2', label: 'Sizing version 2' });
  assert.deepEqual((await review(f)).references, []);
  const h = ok(await call(f, 'GET', '/study/review-history')).reviews;
  assert.deepEqual(h.map((x: any) => [x.earlier_version, x.new_version, x.earlier.state]), [['1', '2', 'ok'], ['1', '1', 'ok']]);
  assert.equal(h[0].earlier.pinned.tam, 2000, 'the earlier version is still read through its resolver');
  // A venture the owner may no longer read: its versions' inputs are never read, and the entry says refused only.
  f.db.exec(`INSERT INTO market_sizing_input_estimates (version_id,scenario,input_key,estimate_no,used,value,original_value,unit,source_kind,observation_id)
    VALUES (3,'base','population',1,1,41200,41200,'enterprises','observation',3)`);
  assert.deepEqual((await review(f)).references[0].reasons, ['inputs_superseded']);
  f.db.exec("UPDATE project_members SET status = 'removed' WHERE user_id = 701");
  const [gone] = (await review(f)).references;
  assert.deepEqual([gone.reasons, gone.superseded_inputs], [['refused'], []]);
});

test('successive acknowledgements on one sizing pin keep earlier inputs seen', async () => {
  const f = fixture();
  f.db.exec(`INSERT INTO market_sizing_input_estimates (version_id,scenario,input_key,estimate_no,used,value,original_value,unit,source_kind,observation_id)
    VALUES (2,'base','population',1,1,41200,41200,'enterprises','observation',3),
           (2,'base','price',1,1,68000000,68000000,'people','observation',1);
    ${OBS} (4,'world-bank','enterprises','Enterprises','country','FRA','2027',52.0,'enterprises','estimate','2026-11-20T00:00:00Z','syn:FRA:2027','v2',3);`);
  const ref = await add(f, 'sizing_version', 'sizing-eleven-1', 'size');
  const ackPath = `/study/refs/${ref.uid}/acknowledge`;
  ok(await call(f, 'POST', ackPath, { note: 'Saw the enterprises update' }), 201);
  f.db.exec(`${OBS} (2,'world-bank','population','Population','country','FRA','2024',68400000,'people','actual','2026-11-20T00:00:00Z','pop-fra-2024','v2',1)`);
  const [stillOpen] = (await review(f)).references;
  assert.deepEqual(stillOpen.superseded_inputs.map((input: any) => input.observation_id), [1]);
  const next = ok(await call(f, 'POST', ackPath, { note: 'Saw the population update' }), 201).review;
  assert.equal(next.inputs_seen, 1, 'the receipt counts newly acknowledged inputs');
  assert.deepEqual((await review(f)).references, [], 'the first input stays acknowledged');
});

test('a same-pin acknowledgement raced by another review writes no duplicate', async () => {
  const f = fixture();
  f.db.exec(`INSERT INTO market_sizing_input_estimates (version_id,scenario,input_key,estimate_no,used,value,original_value,unit,source_kind,observation_id)
    VALUES (2,'base','population',1,1,41200,41200,'enterprises','observation',3);
    ${OBS} (4,'world-bank','enterprises','Enterprises','country','FRA','2027',52.0,'enterprises','estimate','2026-11-20T00:00:00Z','syn:FRA:2027','v2',3);`);
  const ref = await add(f, 'sizing_version', 'sizing-eleven-1', 'size');
  f.hooks.beforeBatch = () => f.db.prepare(`INSERT INTO research_study_ref_reviews (uid,project_id,ref_id,earlier_source_key,
    earlier_version,new_source_key,new_version,inputs_seen_json,note,reviewed_by)
    SELECT 'first-review',project_id,id,source_key,pinned_version,source_key,pinned_version,?,'Other tab',701
    FROM research_study_refs WHERE uid = ?`).run(JSON.stringify(['3>4']), ref.uid);
  const result = await call(f, 'POST', `/study/refs/${ref.uid}/acknowledge`, { note: 'This tab' });
  assert.deepEqual([result.status, result.body.error], [409, 'study_changed']);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM research_study_ref_reviews').get().n, 1);
});

test('a re-pin is accepted only when the source locates exactly the version the read showed', async () => {
  const f = fixture();
  validate.kinds.push({ kind: 'validate_stub', topics: ['demand'], available: true, summary_fields: [],
    async locate(_env, _viewer, key) { return { source_key: key, venture_project_id: null, pinned_version: key === 'stub' ? 'v1' : 'v9', label: 'Stub' }; },
    async resolve(_env, _viewer, rs) { return new Map(rs.map((r) => [r.id, { state: 'ok' as const, label: 'Stub', pinned: {}, pinned_version: r.pinned_version, current_version: 'v2' }])); } });
  try {
    const ref = await add(f, 'validate_stub', 'stub', 'demand');
    assert.deepEqual((await review(f)).references.map((x: any) => [x.reasons, x.current_version]), [[['newer_version'], 'v2']]);
    const a = await call(f, 'POST', `/study/refs/${ref.uid}/acknowledge`, { note: 'try' });
    assert.deepEqual([a.status, a.body.error], [409, 'ref_not_repinnable'], 'the source answers v9 and v1, never the v2 the read showed');
    assert.equal(f.db.prepare('SELECT pinned_version FROM research_study_refs WHERE uid = ?').get(ref.uid).pinned_version, 'v1');
  } finally { validate.kinds.pop(); }
});

test('a decision whose link names the reference is carried; a re-pin raced by another change writes nothing', async () => {
  const f = fixture();
  const obs = await add(f, 'market_observation', '1', 'size');
  f.db.exec(`INSERT INTO research_study_decisions (id,uid,project_id,outcome,rationale,created_by) VALUES (1,'decision-one',1,'enter','Go',701);
    INSERT INTO research_study_links (uid,project_id,decision_id,direction,target_kind,ref_id)
      SELECT 'link-decision-ref', 1, 1, 'supports', 'reference', id FROM research_study_refs WHERE uid = '${obs.uid}';
    ${OBS} (2,'world-bank','population','Population','country','FRA','2024',68400000,'people','actual','2026-11-20T00:00:00Z','pop-fra-2024','v2',1);`);
  const [e] = (await review(f)).references;
  assert.deepEqual(e.decisions, [{ uid: 'decision-one', outcome: 'enter', direction: 'supports' }]);
  assert.deepEqual(e.questions, []);
  f.hooks.beforeBatch = () => f.db.exec(`UPDATE research_study_refs SET removed_at = datetime('now') WHERE uid = '${obs.uid}'`);
  const raced = await call(f, 'POST', `/study/refs/${obs.uid}/acknowledge`, { note: 'raced' });
  assert.deepEqual([raced.status, raced.body.error], [409, 'study_changed']);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM research_study_ref_reviews').get().n, 0);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM activity_logs WHERE action = 'research_study_ref_acknowledged'").get().n, 0);
});

test('a finding linked to a question whose text changed since it was linked is listed apart', async () => {
  const f = fixture();
  const q = await question(f, 'demand');
  const steady = await question(f, 'pricing');
  await link(f, q.uid, { finding_uid: 'finding-one', direction: 'supports' });
  await link(f, steady.uid, { finding_uid: 'finding-one', direction: 'context' });
  // A link written before D7726 has no revision: unknown, never listed.
  f.db.exec(`INSERT INTO research_study_links (uid,project_id,question_id,direction,target_kind,finding_id,finding_uid,finding_kind)
    SELECT 'link-legacy', 1, id, 'supports', 'finding', 1, 'finding-one', 'conclusion' FROM research_study_questions WHERE uid = '${steady.uid}';
    UPDATE research_study_links SET question_text_revision = NULL WHERE uid = 'link-legacy';`);
  // Status and position changes leave the text alone.
  ok(await call(f, 'PUT', `/study/questions/${q.uid}`, { topic: 'demand', text: q.text, status: 'answered', answer: 'Yes', version: version(f, q.uid) }));
  assert.deepEqual((await review(f)).findings_question_changed, []);
  ok(await call(f, 'PUT', `/study/questions/${q.uid}`, { topic: 'demand', text: 'Who pays, and how often?', status: 'answered', answer: 'Yes', version: version(f, q.uid) }));
  ok(await call(f, 'PUT', `/study/questions/${steady.uid}`, { topic: 'pricing', text: 'Price changed too', version: version(f, steady.uid) }));
  const r = await review(f);
  assert.deepEqual(r.references, []);
  const listed = r.findings_question_changed.map((x: any) => [x.question_uid, x.finding_uid, x.direction, x.question_text]);
  assert.deepEqual(listed, [[q.uid, 'finding-one', 'supports', 'Who pays, and how often?'], [steady.uid, 'finding-one', 'context', 'Price changed too']]);
  // A link made after the change is current again.
  await link(f, q.uid, { finding_uid: 'finding-one', direction: 'context' });
  assert.equal((await review(f)).findings_question_changed.length, 2);
});

test('the list read returns counts for several projects in one request, and none for a project without a study or someone else\'s', async () => {
  const f = fixture();
  const a = await add(f, 'market_observation', '1', 'size');
  const b = await add(f, 'market_observation', '1', 'demand', 'project-second');
  await add(f, 'directory_market', 'ai', 'size', 'project-second');
  const counts = async (qs: string) => ok(await call(f, 'GET', `/study-review-counts?projects=${qs}`, undefined, OWNER, null)).counts;
  assert.deepEqual(await counts('project-own,project-second,project-nostudy,project-other'), { 'project-own': 0, 'project-second': 0 });
  f.db.exec(`${OBS} (2,'world-bank','population','Population','country','FRA','2024',68400000,'people','actual','2026-11-20T00:00:00Z','pop-fra-2024','v2',1)`);
  f.hooks.prepared.length = 0;
  assert.deepEqual(await counts('project-own,project-second,project-nostudy,project-other'), { 'project-own': 1, 'project-second': 1 });
  const first = f.hooks.prepared.length;
  // More references and more projects of the same kinds add no statement: one registry pass, not one per card.
  for (let i = 0; i < 5; i += 1) await add(f, 'market_observation', '1', 'risks', 'project-second');
  await add(f, 'market_observation', '1', 'risks', 'project-own');
  f.hooks.prepared.length = 0;
  assert.deepEqual(await counts('project-own,project-second,project-nostudy'), { 'project-own': 2, 'project-second': 6 });
  assert.equal(f.hooks.prepared.length, first, 'the statements do not grow with references');
  assert.ok(first <= 12, `${first} statements`);
  assert.ok(a.uid && b.uid);
  // Another member's project reads as absent; they see their own.
  assert.deepEqual(ok(await call(f, 'GET', '/study-review-counts?projects=project-own,project-other', undefined, 702, null)).counts, { 'project-other': 0 });
  for (const bad of ['', Array.from({ length: 21 }, (_, i) => `p${i}`).join(','), 'bad uid!']) {
    const r = await call(f, 'GET', `/study-review-counts?projects=${encodeURIComponent(bad)}`, undefined, OWNER, null);
    assert.deepEqual([r.status, r.body.error], [400, 'invalid_counts_request'], bad);
  }
});

test('another member\'s project is 404; a write on an archived project is refused; a support session reads only', async () => {
  const f = fixture();
  const obs = await add(f, 'market_observation', '1', 'size');
  f.db.exec(`${OBS} (2,'world-bank','population','Population','country','FRA','2024',68400000,'people','actual','2026-11-20T00:00:00Z','pop-fra-2024','v2',1)`);
  for (const [m, p, body] of [['GET', '/study/completeness'], ['GET', '/study/needs-review'], ['GET', '/study/review-history'],
    ['POST', `/study/refs/${obs.uid}/acknowledge`, { note: 'x' }]] as [string, string, unknown][]) {
    const r = await call(f, m, p, body, 702);
    assert.deepEqual([r.status, r.body.error], [404, 'project_not_found'], p);
  }
  const support = await call(f, 'POST', `/study/refs/${obs.uid}/acknowledge`, { note: 'x' }, OWNER, 'project-own', true);
  assert.deepEqual([support.status, support.body.error], [403, 'support_read_only']);
  ok(await call(f, 'GET', '/study/needs-review', undefined, OWNER, 'project-own', true));
  f.db.exec("UPDATE research_projects SET status = 'archived', archived_at = datetime('now') WHERE id = 1");
  const archived = await call(f, 'POST', `/study/refs/${obs.uid}/acknowledge`, { note: 'x' });
  assert.deepEqual([archived.status, archived.body.error], [409, 'project_archived']);
  assert.equal((await review(f)).references.length, 1, 'an archived study still reads');
  ok(await call(f, 'GET', '/study/completeness'));
  // Archived between the check and the write: the update's own fence refuses it, and nothing is written.
  f.db.exec("UPDATE research_projects SET status = 'in_progress', archived_at = NULL WHERE id = 1");
  f.hooks.beforeBatch = () => f.db.exec("UPDATE research_projects SET status = 'archived', archived_at = datetime('now') WHERE id = 1");
  const raced = await call(f, 'POST', `/study/refs/${obs.uid}/acknowledge`, { note: 'x' });
  assert.deepEqual([raced.status, raced.body.error], [409, 'study_changed']);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM research_study_ref_reviews').get().n, 0);
  assert.deepEqual((await call(f, 'GET', '/study/review-history?limit=0')).body.error, 'invalid_history_filter');
});

test('reasons and re-pin targets come from the resolution alone', () => {
  assert.deepEqual(resolutionReasons({ state: 'ok', label: 'x', pinned: {}, pinned_version: '1', current_version: '1' }, '1'), []);
  assert.deepEqual(resolutionReasons({ state: 'ok', label: 'x', pinned: {}, pinned_version: '1', current_version: '2' }, '1'), ['newer_version']);
  assert.deepEqual(resolutionReasons({ state: 'ok', label: 'x', pinned: {}, pinned_version: '1', current_version: null }, '1'), ['replaced']);
  assert.deepEqual(resolutionReasons({ state: 'unreadable', current_version: '2026-12-31' }, '2026-09-30'), ['unreadable']);
  assert.deepEqual(resolutionReasons({ state: 'not_available' }, '1'), []);
  assert.equal(repinTarget({ state: 'unreadable', current_version: '2026-12-31' }), '2026-12-31');
  assert.equal(repinTarget({ state: 'gone' }), null);
  assert.equal(repinTarget({ state: 'refused' }), null);
});

test('a directory market whose date moved reads unreadable and re-pins to the new date', async () => {
  const f = fixture();
  const mk = await add(f, 'directory_market', 'ai', 'competition');
  f.db.exec("UPDATE research_market_directory SET as_of = '2026-12-31' WHERE slug = 'ai'");
  const [e] = (await review(f)).references;
  assert.deepEqual([e.ref_uid, e.state, e.reasons, e.current_version, e.can_acknowledge], [mk.uid, 'unreadable', ['unreadable'], '2026-12-31', true]);
  ok(await call(f, 'POST', `/study/refs/${mk.uid}/acknowledge`, { note: 'New date' }), 201);
  assert.deepEqual((await review(f)).references, []);
  const h = ok(await call(f, 'GET', '/study/review-history')).reviews;
  assert.deepEqual([h[0].earlier_version, h[0].new_version, h[0].earlier.state], ['2026-09-30', '2026-12-31', 'unreadable']);
});
