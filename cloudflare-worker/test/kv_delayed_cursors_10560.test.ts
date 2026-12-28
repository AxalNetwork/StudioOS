/**
 * #10560 (D10436, classes RL-H and B): what four callers report while a KV
 * write is not yet visible to the next reader, and once it is.
 *
 * Three keep a position in `RATE_LIMITS` (the dead-letter watch mark, the
 * Notion sync cursor, the agent sweep's ready cursor); the fourth copies a KV
 * namespace into `BACKUPS`. KV is the delayed stand-in, R2 its strongly
 * consistent one, D1 the migrated schema. Two places read one store: `here`
 * writes, `there` reads. Every row is synthetic.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { memR2 } from './_mem_r2.mjs';
import { world as agentWorld } from './_agent_engine_fixture.ts';
import { readNewDeadLetterSignal } from '../src/services/platformCapacitySignals.ts';
import { registerFactWriter, syncSection, REQUEST_BUDGET } from '../src/services/notion/sync.ts';
import { DISCOVERY_PER_SCOPE_MAX, sweepAgents } from '../src/agents/sweep.ts';
import { snapshotKvNamespace } from '../src/services/backup.ts';

test.after(() => removeMigratedDatabases());

const DELAY = 60_000;
const T0 = Date.parse('2026-12-01T00:01:00Z');
/** One delayed store, a clock the test moves, and two places that read it. */
function store() {
  let t = T0;
  const kv: any = memKV({ now: () => t, visibilityDelayMs: DELAY });
  return { here: kv.location('here'), there: kv.location('there'), date: () => new Date(t), pass: (ms: number) => { t += ms; } };
}

test('RL-H, dead-letter watch: a second sweep inside the window starts the count again; after it, new letters are counted', async () => {
  const s = store(); const db = migratedDatabase(); const DB = d1Over(db);
  const letter = () => db.prepare("INSERT INTO dead_letter_queue (job_type, payload, last_error, attempts) VALUES ('email_send', '{}', 'synthetic', 5)").run();
  const read = (kv: unknown) => readNewDeadLetterSignal({ DB, RATE_LIMITS: kv } as any, s.date());
  letter();
  assert.equal((await read(s.here)).value, null, 'the first sweep sets the starting point');
  letter();
  assert.equal((await read(s.here)).value, 1, 'current where the mark was written');
  const early = await read(s.there);
  assert.equal(early.value, null, 'stale: it saw no mark, so it reports no figure');
  assert.match(JSON.stringify(early), /set its starting point on this sweep/);
  s.pass(DELAY);
  assert.equal((await read(s.there)).value, 0, 'the restarted count starts after the letter that arrived in the window');
  letter();
  assert.equal((await read(s.there)).value, 1);
  db.close();
});

const ROWS = REQUEST_BUDGET + 5;
const DATABASE = '11111111222243338444555555555555';
registerFactWriter({
  module: 'product_roadmap', localTable: 'roadmap_okrs',
  async write(env, ctx, item, existingId) {
    if (existingId) return existingId;
    const r = await env.DB.prepare("INSERT INTO roadmap_okrs (project_id, objective) VALUES (?, ?) RETURNING id").bind(ctx.projectId, item.values.objective).first<{ id: number }>();
    return Number(r!.id);
  },
  async alive(env, projectId, id) { return !!(await env.DB.prepare('SELECT 1 FROM roadmap_okrs WHERE id = ? AND project_id = ?').bind(id, projectId).first()); },
  async remove() { return true; },
});

test('RL-H, Notion sync: a press inside the window reads the same pages again and adds nothing; after it, the sync resumes', async () => {
  const s = store(); const db = migratedDatabase(); const DB = d1Over(db);
  db.exec(`
    INSERT INTO founders(id,name,email) VALUES (101,'One','one@example.test');
    INSERT INTO users(id,name,email,role,founder_id,is_active) VALUES (11,'Owner','owner@example.test','founder',101,1);
    INSERT INTO company_profiles(id,uid,company_name) VALUES (1,'co-1','Acme Robotics');
    INSERT INTO projects(id,uid,name,founder_id,company_id) VALUES (701,'v-1','Acme Field',101,1);
    INSERT INTO integrations(id,uid,user_id,provider_key,status,auth_type) VALUES (5,'i-notion',11,'notion','active','oauth_mcp');`);
  db.prepare(`INSERT INTO notion_sources (uid, integration_id, project_id, module, kind, notion_id, field_map_json) VALUES ('src-1', 5, 701, 'product_roadmap', 'database', ?, ?)`)
    .run(DATABASE, JSON.stringify({ fields: { objective: { property: 'Objective' } } }));
  let calls: string[] = [];
  const reads: any = { async queryRows(_id: string, { cursor }: { cursor: string | null }) {
    calls.push(cursor ?? 'start');
    const n = Number(cursor ?? 0);
    return { rows: [{ id: `row-${n}`, url: null, last_edited: null, properties: { Objective: `Objective ${n}` } }], next_cursor: n + 1 < ROWS ? String(n + 1) : null };
  } };
  const press = async (kv: unknown) => {
    calls = [];
    const r = await syncSection({ DB, RATE_LIMITS: kv } as any, reads, { integrationId: 5, projectId: 701, userId: 11, today: '2026-12-01' }, 'build');
    const { written = 0, updated = 0 } = r.sources[0]?.counts ?? {};
    return { from: calls[0], reads: calls.length, written, updated, more: r.more };
  };
  const stored = () => Number((db.prepare('SELECT COUNT(*) AS n FROM roadmap_okrs').get() as any).n);
  assert.deepEqual(await press(s.here), { from: 'start', reads: REQUEST_BUDGET, written: REQUEST_BUDGET, updated: 0, more: true });
  assert.deepEqual(await press(s.there), { from: 'start', reads: REQUEST_BUDGET, written: 0, updated: REQUEST_BUDGET, more: true }, 'stale: a repeated run');
  assert.equal(stored(), REQUEST_BUDGET, 'the ledger in D1 keeps the repeat from adding rows');
  s.pass(DELAY);
  assert.deepEqual(await press(s.there), { from: String(REQUEST_BUDGET), reads: 5, written: 5, updated: 0, more: false });
  assert.equal(stored(), ROWS);
  assert.deepEqual(await press(s.here), { from: String(REQUEST_BUDGET), reads: 5, written: 0, updated: 5, more: false }, 'stale: the finished cursor is still seen, so only the tail is read');
  s.pass(DELAY);
  assert.equal((await press(s.here)).from, 'start', 'the finished cursor is gone');
  db.close();
});

test('RL-H, agent sweep: a sweep inside the window offers the same agents again; after it, the rotation goes on', async () => {
  const s = store(); const w = agentWorld({ autonomy: 'self_start' });
  try {
    const ids = Array.from({ length: DISCOVERY_PER_SCOPE_MAX + 2 }, (_, n) => 1000 + n);
    for (const id of ids) { w.agent(id, `role-${id}`); w.task(100_000 + id, id); }
    const sweep = async (kv: unknown) => {
      const offered: number[] = [];
      const runtime: any = { admit: async (_scope: unknown, t: { agentId: number }) => { offered.push(t.agentId); return { ok: false, status: 409, code: 'recorded', message: 'recorded' }; } };
      await sweepAgents({ ...w.env, RATE_LIMITS: kv }, s.date(), { enqueue: async () => {}, runtime: async () => runtime });
      return offered;
    };
    const first = ids.slice(0, DISCOVERY_PER_SCOPE_MAX);
    assert.deepEqual(await sweep(s.here), first);
    assert.deepEqual(await sweep(s.there), first, 'stale: a repeated run, and admission still decides each one');
    s.pass(DELAY);
    assert.deepEqual(await sweep(s.there), ids.slice(DISCOVERY_PER_SCOPE_MAX));
  } finally { w.close(); }
});

test('B, KV snapshot: a copy taken inside the window misses the last writes, and the same day keeps that copy; a later one has them', async () => {
  const s = store();
  await s.here.put('kept', 'old'); await s.here.put('gone', 'x');
  s.pass(DELAY);
  await s.here.put('kept', 'new'); await s.here.put('added', 'y'); await s.here.delete('gone');
  const day: any = memR2(); const later: any = memR2();
  const snapshot = async (bucket: any) => {
    const r = await snapshotKvNamespace({ BACKUPS: bucket, DURABLE_KV: s.there } as any, 'DURABLE_KV');
    const lines = (await (await bucket.get(r!.objectKey)).text()).split('\n').map((l: string) => JSON.parse(l));
    return { keys: r!.keys, held: Object.fromEntries(lines.map((l: any) => [l.k, l.v])) };
  };
  const stale = { gone: 'x', kept: 'old' };
  assert.deepEqual(await snapshot(day), { keys: 2, held: stale }, 'stale: the overwrite, the new key and the delete are missing');
  s.pass(DELAY);
  assert.deepEqual((await snapshot(day)).held, stale, 'a snapshot is written once a day (D6651), so a re-run does not repair it');
  assert.deepEqual(await snapshot(later), { keys: 2, held: { added: 'y', kept: 'new' } });
});
