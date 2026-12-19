/** D7721 (#7721): study references over the complete migrated schema, through the mounted routes.
 * Each built kind resolves through its source module's rule on every read; refused, gone, unreadable and
 * not-available stay apart; pins hold while sources move on; nothing from a venture or a reading is stored.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { d1Over, patchStatement } from './_d1_sqlite.mjs';
import { openSchema } from './_schema_once.mjs';
import refs from '../src/routes/research_study_refs.ts';
import questions from '../src/routes/research_study_questions.ts';
import decisions from '../src/routes/research_study_decisions.ts';
import * as validate from '../src/services/studyRefs/validate.ts';
import * as grow from '../src/services/studyRefs/grow.ts';

const app = new Hono().route('/api/research/projects', refs).route('/api/research/projects', questions).route('/api/research/projects', decisions);
app.onError((e, c) => c.json({ error: e.message }, e.message === 'Unauthorized' ? 401 : 500));
const SECRET = 'unit-study-refs-7721-0123456789abcdef';
const OWNER = 701;
const open: { close(): void }[] = [];
test.after(() => { for (const db of open) db.close(); });

function fixture() {
  const db = openSchema();
  open.push(db);
  db.exec(`PRAGMA foreign_keys=ON;
    INSERT INTO founders (id,name,email) VALUES (50,'Ada','ada@example.test'), (60,'Bo','bo@example.test');
    INSERT INTO users (id,email,name,role,founder_id,is_active) VALUES (701,'one@example.test','One','founder',50,1), (702,'two@example.test','Two','founder',60,1);
    INSERT INTO research_projects (id,uid,owner_user_id,title,question,created_by) VALUES
      (1,'project-own',701,'T','Q',701), (2,'project-other',702,'T','Q',702), (3,'project-second',701,'T','Q',701);
    INSERT INTO research_studies (project_id,owner_user_id,product,created_by) VALUES (1,701,'Product',701), (2,702,'Product',702), (3,701,'P',701);
    INSERT INTO research_study_segments (id,uid,project_id,name,position,created_by) VALUES (1,'segment-live',1,'SMB',1,701), (2,'segment-other',2,'X',1,702);
    -- 10: the owner's own venture. 11: Bo's, the owner a co-founder. 12: Bo's, the owner an advisor. 13: Bo's, no membership.
    INSERT INTO projects (id,uid,name,founder_id,tam,sam,som) VALUES
      (10,'v-ten','Ten',50,1000,100,10), (11,'v-eleven','Eleven',60,2000,200,20), (12,'v-twelve','Twelve',60,3000,300,30), (13,'v-thirteen','Thirteen',60,4000,400,40);
    INSERT INTO project_members (project_id,user_id,role,status) VALUES (11,701,'cofounder','accepted'), (12,701,'advisor','accepted');
    INSERT INTO market_sizing_versions (id,uid,project_id,version_number,formula_version,tam,sam,som,som_limit,horizon_months) VALUES
      (1,'sizing-ten-1',10,1,2,1000,100,10,'win_rate',24), (2,'sizing-eleven-1',11,1,2,2000,200,20,'win_rate',24),
      (3,'sizing-twelve-1',12,1,2,3000,300,30,'win_rate',24), (4,'sizing-thirteen-1',13,1,2,4000,400,40,'win_rate',24);
    INSERT INTO market_figures (id,project_id,figure,value,method,source_title) VALUES
      (1,10,'tam',1000,'typed','Report A'), (2,12,'sam',300,'typed','Report B'), (3,13,'som',40,'typed','Report C');
    INSERT INTO service_offerings (id,uid,owner_user_id,title) VALUES (1,'offering-one',701,'Design sprint');
    INSERT INTO research_market_readings (id,uid,owner_user_id,offering_id,metric,range_low_cents,range_high_cents,comparable_count,ran_at,scope) VALUES
      (1,'reading-one-aaaa',701,1,'Design sprint',500000,900000,4,'2026-10-01','Design'),
      (2,'reading-bobs-aaaa',702,NULL,'Bo rate',100,200,1,'2026-10-01',NULL);
    INSERT INTO research_market_observations (id,source_id,metric_key,metric_label,geography_type,geography_code,period,value,unit,observation_status,retrieved_at,source_observation_key,vintage)
      VALUES (1,'world-bank','population','Population','country','FRA','2024',68000000,'people','actual','2026-10-01T00:00:00Z','pop-fra-2024','v1');`);
  const base = d1Over(db);
  const hooks: { failSql?: RegExp; failBatchAt?: number; beforeBatch?: () => void; prepared: string[] } = { prepared: [] };
  const DB = {
    ...base,
    prepare(sql: string) {
      hooks.prepared.push(sql);
      return patchStatement(base.prepare(sql), (s: any) => {
        if (hooks.failSql?.test(sql)) {
          const boom = async () => { throw new Error('D1_ERROR: synthetic read failure'); };
          s.all = boom; s.first = boom; s.run = boom;
        }
      });
    },
    async batch(stmts: any[]) {
      const at = hooks.failBatchAt; delete hooks.failBatchAt;
      const before = hooks.beforeBatch; delete hooks.beforeBatch; before?.();
      return base.batch(at === undefined ? stmts : stmts.map((s, i) => (i === at ? { ...s, runSync() { throw new Error('forced failure'); } } : s)));
    },
  };
  return { db, hooks, env: { DB, JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any };
}
type F = ReturnType<typeof fixture>;
async function call(f: F, method: string, path: string, body?: unknown, who = OWNER, project = 'project-own', support = false) {
  const token = await new SignJWT({ user_id: who, role: 'founder', ...(support ? { impersonated_by: 9000 } : {}) }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const r = await app.request(`/api/research/projects/${project}${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, f.env);
  return { status: r.status, body: await r.json() as any };
}
const add = async (f: F, kind: string, source_key: string, topic: string, extra: Record<string, unknown> = {}, project = 'project-own') => {
  const r = await call(f, 'POST', '/study/refs', { kind, source_key, topic, ...extra }, OWNER, project);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.ref;
};
const list = async (f: F, qs = '') => { const r = await call(f, 'GET', `/study/refs${qs}`); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const byUid = (items: any[], uid: string) => items.find((i) => i.uid === uid);

test('each built kind resolves for a permitted viewer, with its pinned and current version', async () => {
  const f = fixture();
  const obs = await add(f, 'market_observation', '1', 'size');
  const ver = await add(f, 'sizing_version', 'sizing-eleven-1', 'size');
  const fig = await add(f, 'market_figure', '2', 'size');
  const rd = await add(f, 'market_reading', 'reading-one-aaaa', 'pricing');
  const mk = await add(f, 'directory_market', 'ai', 'competition', { segment_uid: 'segment-live' });
  const items = (await list(f)).refs;
  assert.equal(items.length, 5);
  for (const r of items) assert.equal(r.state, 'ok', JSON.stringify(r));
  assert.equal(byUid(items, obs.uid).pinned.value, 68000000);
  assert.equal(byUid(items, obs.uid).pinned.source_id, 'world-bank');
  assert.deepEqual([byUid(items, ver.uid).pinned_version, byUid(items, ver.uid).current_version, byUid(items, ver.uid).pinned.tam], ['1', '1', 2000]);
  assert.deepEqual([byUid(items, fig.uid).pinned.value, byUid(items, fig.uid).pinned.source_title, byUid(items, fig.uid).is_current], [300, 'Report B', true]);
  assert.equal(byUid(items, mk.uid).pinned.name, 'AI');
  assert.equal(byUid(items, mk.uid).segment_uid, 'segment-live');
  assert.equal(byUid(items, mk.uid).pinned_version, '2026-09-30');
  // A reading is a service-engagement price in US dollars, never a product price.
  const reading = byUid(items, rd.uid);
  assert.deepEqual([reading.pinned.price_kind, reading.pinned.currency, reading.pinned.range_low_cents], ['service_engagement', 'USD', 500000]);
  assert.match(reading.pinned.price_label, /Service-engagement price in US dollars/);
  // Filters by topic and segment.
  assert.deepEqual((await list(f, '?topic=pricing')).refs.map((r: any) => r.uid), [rd.uid]);
  assert.deepEqual((await list(f, '?segment=segment-live')).refs.map((r: any) => r.uid), [mk.uid]);
  assert.equal((await call(f, 'GET', '/study/refs?segment=segment-other')).body.error, 'invalid_ref_filter');
  assert.equal((await call(f, 'GET', '/study/refs?topic=everything')).status, 400);
});

test('a viewer the source refuses gets uid, kind and refused and nothing else stored on the row', async () => {
  const f = fixture();
  const ver = await add(f, 'sizing_version', 'sizing-eleven-1', 'size', { note: 'secret note', quality_rationale: 'secret why' });
  const fig = await add(f, 'market_figure', '2', 'size', { note: 'secret figure note' });
  f.db.exec("UPDATE project_members SET status = 'removed' WHERE user_id = 701");
  const items = (await list(f)).refs;
  assert.deepEqual(byUid(items, ver.uid), { uid: ver.uid, kind: 'sizing_version', state: 'refused' });
  assert.deepEqual(byUid(items, fig.uid), { uid: fig.uid, kind: 'market_figure', state: 'refused' });
  // An advisor reads a figure (canAccessProject) but never edits sizing (canEditProjectData).
  f.db.exec("UPDATE project_members SET status = 'accepted', role = 'advisor' WHERE user_id = 701 AND project_id = 11");
  assert.equal(byUid((await list(f)).refs, ver.uid).state, 'refused');
  f.db.exec("UPDATE project_members SET role = 'cofounder' WHERE user_id = 701 AND project_id = 11");
  assert.equal(byUid((await list(f)).refs, ver.uid).state, 'ok');
  // A soft-deleted venture's figure reads gone to a viewer who could read it, refused to one who could not.
  f.db.exec("UPDATE project_members SET status = 'accepted' WHERE user_id = 701 AND project_id = 12; UPDATE projects SET deleted_at = datetime('now') WHERE id = 12");
  assert.equal(byUid((await list(f)).refs, fig.uid).state, 'gone');
  f.db.exec("UPDATE project_members SET status = 'removed' WHERE user_id = 701 AND project_id = 12");
  assert.equal(byUid((await list(f)).refs, fig.uid).state, 'refused');
});

test('adding answers the same for a missing record and one the caller may not read; kinds are refused by their own codes', async () => {
  const f = fixture();
  const cases: [string, string, string][] = [
    ['sizing_version', 'sizing-thirteen-1', 'sizing-absent-1'], ['sizing_version', 'sizing-twelve-1', 'sizing-absent-2'],
    ['market_figure', '3', '999'], ['market_reading', 'reading-bobs-aaaa', 'reading-absent-a'],
  ];
  for (const [kind, refused, missing] of cases) {
    const a = await call(f, 'POST', '/study/refs', { kind, source_key: refused, topic: kind === 'market_reading' ? 'pricing' : 'size' });
    const b = await call(f, 'POST', '/study/refs', { kind, source_key: missing, topic: kind === 'market_reading' ? 'pricing' : 'size' });
    assert.equal(a.status, 404, kind); assert.deepEqual(a, b, kind);
    assert.equal(a.body.error, 'ref_source_not_found');
  }
  assert.equal((await call(f, 'POST', '/study/refs', { kind: 'directory_market', source_key: 'no-such-market', topic: 'size' })).body.error, 'ref_source_not_found');
  assert.equal((await call(f, 'POST', '/study/refs', { kind: 'unicorn_kind', source_key: 'x', topic: 'size' })).body.error, 'unknown_ref_kind');
  assert.equal((await call(f, 'POST', '/study/refs', { kind: 'market_reading', source_key: 'reading-one-aaaa', topic: 'size' })).body.error, 'ref_topic_not_served');
  assert.equal((await call(f, 'POST', '/study/refs', { kind: 'market_observation', source_key: '1', topic: 'size', segment_uid: 'segment-other' })).body.error, 'ref_segment_not_found');
  // A kind declared with no resolver built: refused as not available, and a stored one reads so.
  const pending = { kind: 'test_pending_kind', topics: ['demand'] as const, available: false, summary_fields: [],
    locate: async () => { throw new Error('never called'); }, resolve: async () => { throw new Error('never called'); } };
  grow.kinds.push(pending as any);
  try {
    const r = await call(f, 'POST', '/study/refs', { kind: 'test_pending_kind', source_key: 'x', topic: 'demand' });
    assert.equal(r.status, 400); assert.equal(r.body.error, 'ref_kind_not_available');
    f.db.exec(`INSERT INTO research_study_refs (uid,project_id,owner_user_id,topic,kind,source_key,pinned_version,label,added_by)
      VALUES ('stored-pending',1,701,'demand','test_pending_kind','x','1','Pending',701)`);
    assert.equal(byUid((await list(f)).refs, 'stored-pending').state, 'not_available');
  } finally { grow.kinds.splice(grow.kinds.indexOf(pending as any), 1); }
  assert.equal(count(f, "research_study_refs WHERE kind <> 'test_pending_kind'"), 0);
});

test('filling a placeholder resolver file makes its kind addable with no edit to the registry, route or migration', async () => {
  const f = fixture();
  const seen: number[] = [];
  const filled = {
    kind: 'validate_interview', topics: ['demand'] as const, available: true, summary_fields: ['respondent_count'],
    locate: async (_env: unknown, _viewer: unknown, key: string) => (key === 'iv-1'
      ? { source_key: key, venture_project_id: 10, pinned_version: '3', label: 'Interview round', pinned_summary: { respondent_count: 12, secret: 'dropped' } } : null),
    resolve: async (_env: unknown, _viewer: unknown, batch: any[]) => {
      seen.push(batch.length);
      return new Map(batch.map((r) => [r.id, { state: 'ok', label: 'Interview round', pinned: JSON.parse(r.pinned_summary), pinned_version: r.pinned_version, current_version: '4' }]));
    },
  };
  validate.kinds.push(filled as any);
  try {
    const ref = await add(f, 'validate_interview', 'iv-1', 'demand', { pinned_summary: { respondent_count: 999 } });
    assert.deepEqual(ref.pinned, { respondent_count: 12 });
    assert.deepEqual([ref.pinned_version, ref.current_version, ref.is_current], ['3', '4', false]);
    const row = f.db.prepare("SELECT pinned_summary, venture_project_id FROM research_study_refs WHERE uid = ?").get(ref.uid) as any;
    assert.deepEqual([JSON.parse(row.pinned_summary), row.venture_project_id], [{ respondent_count: 12 }, 10]);
  } finally { validate.kinds.splice(validate.kinds.indexOf(filled as any), 1); }
});

const count = (f: F, from: string) => Number((f.db.prepare(`SELECT count(*) AS n FROM ${from}`).get() as any).n);

test('a reference stays on its pinned version when a newer one arrives; the list shows pinned and current apart', async () => {
  const f = fixture();
  const obs = await add(f, 'market_observation', '1', 'size');
  const ver = await add(f, 'sizing_version', 'sizing-ten-1', 'size');
  const fig = await add(f, 'market_figure', '1', 'size');
  const rd = await add(f, 'market_reading', 'reading-one-aaaa', 'pricing');
  const mk = await add(f, 'directory_market', 'ai', 'size');
  f.db.exec(`INSERT INTO research_market_observations (id,source_id,metric_key,metric_label,geography_type,geography_code,period,value,unit,observation_status,retrieved_at,source_observation_key,vintage,supersedes_observation_id)
      VALUES (2,'world-bank','population','Population','country','FRA','2024',68500000,'people','actual','2026-11-01T00:00:00Z','pop-fra-2024','v2',1),
             (3,'world-bank','population','Population','country','FRA','2024',68600000,'people','actual','2026-11-02T00:00:00Z','pop-fra-2024','v3',2);
    INSERT INTO market_sizing_versions (id,uid,project_id,version_number,formula_version,tam,sam,som,som_limit,horizon_months) VALUES (5,'sizing-ten-2',10,2,2,5000,500,50,'win_rate',24);
    INSERT INTO market_figures (id,project_id,figure,value,method) VALUES (4,10,'tam',5000,'typed'); UPDATE projects SET tam = 5000 WHERE id = 10;
    INSERT INTO research_market_readings (id,uid,owner_user_id,offering_id,metric,range_low_cents,range_high_cents,comparable_count,ran_at) VALUES (3,'reading-one-bbbb',701,1,'Design sprint',600000,950000,5,'2026-11-01');
    UPDATE research_market_directory SET as_of = '2026-12-31', company_count = 1 WHERE slug = 'ai';`);
  const items = (await list(f)).refs;
  const pair = (uid: string) => { const r = byUid(items, uid); return [r.state, r.pinned_version, r.current_version, r.is_current]; };
  assert.deepEqual(pair(obs.uid), ['ok', '1', '3', false]);
  assert.equal(byUid(items, obs.uid).pinned.value, 68000000);
  assert.deepEqual(pair(ver.uid), ['ok', '1', '2', false]);
  assert.equal(byUid(items, ver.uid).pinned.tam, 1000);
  assert.deepEqual(pair(fig.uid), ['ok', '1', '4', false]);
  assert.equal(byUid(items, fig.uid).pinned.value, 1000);
  assert.deepEqual(pair(rd.uid), ['ok', 'reading-one-aaaa', 'reading-one-bbbb', false]);
  assert.equal(byUid(items, rd.uid).pinned.range_low_cents, 500000);
  // The directory keeps no history: the moved market keeps its old pin and reads unreadable, never the new row.
  const market = byUid(items, mk.uid);
  assert.deepEqual([market.state, market.pinned_version, market.current_version, market.reason, market.pinned], ['unreadable', '2026-09-30', '2026-12-31', 'pinned_version_not_kept', undefined]);
  // A figure the project no longer holds: replaced, with no current row describing the value.
  f.db.exec('UPDATE projects SET tam = 7777 WHERE id = 10');
  assert.deepEqual(byUid((await list(f)).refs, fig.uid).current_version, null);
});

test('a deleted record reads gone; a failed source read reads unreadable, never gone or refused', async () => {
  const f = fixture();
  const ver = await add(f, 'sizing_version', 'sizing-ten-1', 'size');
  const rd = await add(f, 'market_reading', 'reading-one-aaaa', 'pricing');
  const obs = await add(f, 'market_observation', '1', 'size');
  const fig = await add(f, 'market_figure', '1', 'size');
  f.db.exec(`INSERT INTO research_market_observations (id,source_id,metric_key,metric_label,geography_type,geography_code,period,value,unit,observation_status,retrieved_at,source_observation_key,vintage)
    VALUES (9,'world-bank','population','Population','country','DEU','2024',84000000,'people','actual','2026-10-01T00:00:00Z','pop-deu-2024','v1')`);
  const obsGone = await add(f, 'market_observation', '9', 'size');
  f.db.exec("DELETE FROM market_sizing_versions WHERE id = 1; DELETE FROM research_market_readings WHERE id = 1; DELETE FROM market_figures WHERE id = 1; DELETE FROM research_market_observations WHERE id = 9;");
  let items = (await list(f)).refs;
  assert.equal(byUid(items, obsGone.uid).state, 'gone');
  assert.deepEqual([byUid(items, ver.uid).state, byUid(items, rd.uid).state, byUid(items, fig.uid).state, byUid(items, obs.uid).state], ['gone', 'gone', 'gone', 'ok']);
  // A purged venture: the reference stays (no cascade from projects) and reads gone.
  const v11 = await add(f, 'sizing_version', 'sizing-eleven-1', 'size');
  f.db.exec('DELETE FROM projects WHERE id = 11');
  assert.equal(count(f, `research_study_refs WHERE uid = '${v11.uid}'`), 1);
  assert.equal(byUid((await list(f)).refs, v11.uid).state, 'gone');
  f.hooks.failSql = /research_market_observations/;
  items = (await list(f)).refs;
  assert.deepEqual([byUid(items, obs.uid).state, byUid(items, obs.uid).reason], ['unreadable', 'source_read_failed']);
  assert.equal(byUid(items, ver.uid).state, 'gone');
  const r = await call(f, 'POST', '/study/refs', { kind: 'market_observation', source_key: '1', topic: 'size' });
  assert.deepEqual([r.status, r.body.error], [503, 'ref_source_unreadable']);
});

test('no figure from a venture or a reading is stored, and a client summary, version, label or venture is ignored', async () => {
  const f = fixture();
  await add(f, 'market_figure', '2', 'size', { pinned_summary: { value: 123456 }, pinned_version: '99', label: 'Forged', venture_project_id: 13 });
  await add(f, 'market_reading', 'reading-one-aaaa', 'pricing', { pinned_summary: { range_low_cents: 1 } });
  await add(f, 'sizing_version', 'sizing-eleven-1', 'size');
  const rows = f.db.prepare('SELECT * FROM research_study_refs ORDER BY id').all() as any[];
  for (const r of rows) assert.equal(r.pinned_summary, null);
  assert.deepEqual(rows.map((r) => [r.kind, r.source_key, r.pinned_version, r.label, r.venture_project_id]), [
    ['market_figure', '2', '2', 'SAM figure', 12], ['market_reading', 'reading-one-aaaa', 'reading-one-aaaa', 'Design sprint', null],
    ['sizing_version', 'sizing-eleven-1', '1', 'Sizing version 1', 11]]);
  // Every column but the generated ones: `uid` is random hex and the times come from the clock, so either can hold
  // these digits by chance (a uid with '300' in it failed the merge queue) and neither carries a figure.
  const GENERATED = new Set(['uid', 'added_at', 'removed_at']);
  const stored = JSON.stringify(rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !GENERATED.has(k)))));
  for (const figure of ['300', '500000', '900000', '2000', 'Report B', '123456']) assert.equal(stored.includes(figure), false, figure);
});

test('writes on an archived project are 409; support reads only; another owner cannot see the project', async () => {
  const f = fixture();
  const ref = await add(f, 'market_observation', '1', 'size');
  const support = await call(f, 'POST', '/study/refs', { kind: 'market_observation', source_key: '1', topic: 'size' }, OWNER, 'project-own', true);
  assert.deepEqual([support.status, support.body.error], [403, 'support_read_only']);
  assert.equal((await call(f, 'DELETE', `/study/refs/${ref.uid}`, undefined, OWNER, 'project-own', true)).status, 403);
  f.db.exec("UPDATE research_projects SET status = 'archived', archived_at = datetime('now') WHERE id = 1");
  const post = await call(f, 'POST', '/study/refs', { kind: 'market_observation', source_key: '1', topic: 'size' });
  const del = await call(f, 'DELETE', `/study/refs/${ref.uid}`);
  assert.deepEqual([post.status, post.body.error, del.status, del.body.error], [409, 'project_archived', 409, 'project_archived']);
  assert.equal((await list(f)).refs.length, 1);
  assert.equal((await call(f, 'GET', '/study/refs', undefined, 702)).status, 404);
  // Archived between the check and the write: the insert's own fence refuses it, and no receipt is written.
  f.db.exec("UPDATE research_projects SET status = 'in_progress', archived_at = NULL WHERE id = 1");
  f.hooks.beforeBatch = () => f.db.exec("UPDATE research_projects SET status = 'archived', archived_at = datetime('now') WHERE id = 1");
  const raced = await call(f, 'POST', '/study/refs', { kind: 'market_observation', source_key: '1', topic: 'size' });
  assert.deepEqual([raced.status, raced.body.error], [409, 'study_changed']);
  assert.equal(count(f, 'research_study_refs'), 1);
  assert.equal(count(f, "activity_logs WHERE action = 'research_study_ref_added'"), 1);
});

test('add and remove commit with a receipt that holds no note; a failed receipt leaves no reference', async () => {
  const f = fixture();
  const ref = await add(f, 'market_observation', '1', 'size', { note: 'secret note text', quality_rationale: 'secret rationale' });
  assert.equal(ref.note, 'secret note text');
  const del = await call(f, 'DELETE', `/study/refs/${ref.uid}`);
  assert.equal(del.status, 200);
  assert.equal(count(f, `research_study_refs WHERE uid = '${ref.uid}' AND removed_at IS NOT NULL`), 1);
  assert.equal((await list(f)).refs.length, 0);
  assert.equal((await call(f, 'DELETE', `/study/refs/${ref.uid}`)).body.error, 'ref_not_found');
  const logs = f.db.prepare("SELECT action, details FROM activity_logs WHERE action LIKE 'research_study_ref_%' ORDER BY id").all() as any[];
  assert.deepEqual(logs.map((l) => l.action), ['research_study_ref_added', 'research_study_ref_removed']);
  assert.equal(JSON.stringify(logs).includes('secret'), false);
  f.hooks.failBatchAt = 1;
  assert.equal((await call(f, 'POST', '/study/refs', { kind: 'market_observation', source_key: '1', topic: 'size' })).status, 500);
  assert.equal(count(f, 'research_study_refs'), 1);
  assert.equal(count(f, "activity_logs WHERE action LIKE 'research_study_ref_%'"), 2);
});

test('a question links a live reference of its own project and is refused another project\'s or a removed one', async () => {
  const f = fixture();
  const own = await add(f, 'market_observation', '1', 'size');
  const gone = await add(f, 'directory_market', 'ai', 'size');
  const other = await add(f, 'market_observation', '1', 'size', {}, 'project-second');
  await call(f, 'DELETE', `/study/refs/${gone.uid}`);
  const q = await call(f, 'POST', '/study/questions', { topic: 'size', text: 'How big?' });
  let question = q.body.questions.find((x: any) => x.uid === q.body.uid);
  const link = (ref_uid: string, extra = {}) => call(f, 'POST', `/study/questions/${question.uid}/links`, { version: question.version, target_kind: 'reference', ref_uid, direction: 'supports', ...extra });
  for (const uid of [other.uid, gone.uid, 'absent-ref']) {
    const r = await link(uid);
    assert.deepEqual([r.status, r.body.error], [400, 'ref_not_in_project']);
  }
  assert.equal((await link(own.uid, { finding_uid: 'x' })).body.error, 'invalid_link');
  const ok = await link(own.uid, { note: 'cited' });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  question = ok.body.questions[0];
  assert.deepEqual([question.links[0].target_kind, question.links[0].ref_uid, question.links[0].finding_uid, question.links[0].finding_removed, question.links[0].ref_removed],
    ['reference', own.uid, null, false, false]);
  await call(f, 'DELETE', `/study/refs/${own.uid}`);
  const after = (await call(f, 'GET', '/study/questions')).body;
  assert.deepEqual([after.questions[0].links[0].ref_removed, after.questions[0].links[0].target_label, after.counts.links_with_removed_finding], [true, 'reference removed', 0]);
  // A decision's links stay findings only.
  const d = await call(f, 'POST', '/study/decisions', { version: 99, outcome: 'enter', rationale: 'r', links: [{ target_kind: 'reference', ref_uid: own.uid, direction: 'supports' }] });
  assert.equal(d.body.error, 'invalid_link');
  // The schema holds a link to exactly one target.
  assert.throws(() => f.db.exec(`INSERT INTO research_study_links (uid,project_id,question_id,direction,target_kind,finding_uid,ref_id) VALUES ('both',1,${Number((f.db.prepare('SELECT id FROM research_study_questions').get() as any).id)},'supports','reference','f',1)`), /CHECK/);
});

test('a page of many references runs a bounded number of statements per kind', async () => {
  const f = fixture();
  const ventures = Array.from({ length: 24 }, (_, i) => 100 + i);
  f.db.exec(ventures.map((v) => `INSERT INTO projects (id,uid,name,founder_id,tam) VALUES (${v},'v-${v}','V',60,${v});
    INSERT INTO project_members (project_id,user_id,role,status) VALUES (${v},701,'cofounder','accepted');
    INSERT INTO market_sizing_versions (uid,project_id,version_number,formula_version,tam,sam,som,som_limit,horizon_months) VALUES ('sizing-${v}-1',${v},1,2,10,5,1,'win_rate',24);
    INSERT INTO market_figures (id,project_id,figure,value,method) VALUES (${v},${v},'tam',${v},'typed');`).join('\n'));
  const statements = async () => { f.hooks.prepared.length = 0; const items = (await list(f, '?limit=100')).refs; return { n: f.hooks.prepared.length, items }; };
  await add(f, 'sizing_version', 'sizing-100-1', 'size');
  await add(f, 'market_figure', '100', 'size');
  await add(f, 'market_observation', '1', 'size');
  const small = await statements();
  for (const v of ventures.slice(1)) { await add(f, 'sizing_version', `sizing-${v}-1`, 'size'); await add(f, 'market_figure', String(v), 'size'); }
  const large = await statements();
  assert.equal(large.items.length, 49);
  assert.ok(large.items.every((r: any) => r.state === 'ok'));
  assert.equal(large.n, small.n, `statements grew with references: ${small.n} → ${large.n}`);
  assert.equal(f.hooks.prepared.filter((s) => /project_members/.test(s)).length, 2);
});
