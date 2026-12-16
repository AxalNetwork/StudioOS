/**
 * #10407 (D10407): every data source a default agent role declares has a registered reader, or sits on a shrinking
 * allow-list that names the issue building it. And while a key is missing, the task engine's preflight
 * (`src/agents/loop.ts` `context`) and room readiness (`services/teamRoomAgents.ts` `agentReadiness`) refuse it with
 * the same code and the same sentence, record no charge and, for readiness, start no run. Synthetic rows only, on the
 * migrated schema; no model call.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/agent_role_readers_guard.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { removeMigratedDatabases } from './_storage_schema.ts';
import { PROJECT, SPONSOR, fakeAgentRun, hex, loopDeps, world, type World } from './_agent_engine_fixture.ts';
import { READ_KEYS, ROLES } from '../src/services/agents/catalogue.ts';
import { READERS, READER_PROVIDES } from '../src/services/agents/reads.ts';
import { context, load } from '../src/agents/loop.ts';
import { agentReadiness } from '../src/services/teamRoomAgents.ts';

test.after(() => removeMigratedDatabases());

/**
 * The keys a default role grants that no reader serves yet, each with the issue that builds it. It only shrinks:
 * the issue that registers a reader removes its line in the same PR. `research.library` left this list with #10390
 * (owner, 2026-12-15): it is no longer granted by any default role, so it needs no entry.
 */
const NOT_BUILT: Readonly<Record<string, number>> = Object.freeze({
  'network.relationships': 10408,
  'compliance.calendar': 10409,
  'github.repos': 10413,
  'vercel.deployments': 10413,
});

const granted = new Set(ROLES.flatMap((r) => r.default_rules.reads));
const has = (readers: Partial<Record<string, unknown>>, k: string) => typeof readers[k] === 'function';
const sentence = (key: string) => `The read ${key} is not available yet.`;

test('every key a default role reads is a catalogue key with a reader, or on the not-built list', () => {
  const known = new Set<string>(READ_KEYS);
  const gaps: string[] = [];
  for (const r of ROLES) {
    for (const k of r.default_rules.reads) {
      assert.ok(known.has(k), `${r.key} reads ${k}, which is not in READ_KEYS`);
      if (!has(READERS, k) && !(k in NOT_BUILT)) gaps.push(`${r.key}: ${k}`);
    }
  }
  assert.deepEqual(gaps, [], 'a default role grants a read with no reader that is not on the not-built list');
});

test('the not-built list only shrinks: a listed key is still a catalogue key, still granted and still unread', () => {
  for (const [k, issue] of Object.entries(NOT_BUILT)) {
    assert.ok((READ_KEYS as readonly string[]).includes(k), `${k} (#${issue}) is not a catalogue key`);
    assert.ok(Number.isInteger(issue) && issue > 0, `${k} names no issue`);
    assert.ok(!has(READERS, k), `${k} has a reader now: remove its line (#${issue})`);
    assert.ok(granted.has(k), `${k} is no longer granted by any default role: remove its line (#${issue})`);
  }
});

test('READERS and READER_PROVIDES name the same keys', () => {
  const readers = Object.keys(READERS).filter((k) => has(READERS, k)).sort();
  assert.deepEqual(Object.keys(READER_PROVIDES).sort(), readers);
});

/** A run of `role`'s default agent on a fresh task, taken through admission, `load` and `context`. */
async function enginePreflight(w: World, role: string, readers = READERS) {
  w.agent(80, role); w.task(800, 80);
  const model = fakeAgentRun(w);
  const a = await w.runtime.admit({ kind: 'project', id: PROJECT }, { agentId: 80, taskId: 800, by: SPONSOR, source: 'person' });
  assert.ok(a.ok, JSON.stringify(a));
  const d = loopDeps(w, model.fn, readers);
  assert.ok((await load(d, a.run.uid)).go);
  const out = await context(d, a.run.uid);
  const run = w.db.prepare('SELECT * FROM agent_task_runs WHERE uid = ?').get(a.run.uid) as any;
  const usage = (w.db.prepare('SELECT COUNT(*) AS n FROM ai_usage_logs').get() as any).n;
  return { out, run, summary: JSON.parse(run.steps_json).at(-1)?.summary, usage, calls: model.state.calls };
}

const runRows = (w: World) => (w.db.prepare('SELECT COUNT(*) AS n FROM agent_task_runs').get() as any).n;

test('while a key is missing: the engine and room readiness refuse it alike, with no charge and no run started', async (t) => {
  // The role is picked from the list at run time, so the test survives each reader landing.
  const role = ROLES.find((r) => r.default_rules.reads.some((k) => k in NOT_BUILT));
  if (!role) { t.skip('the not-built list is empty: the injected-readers case below still compares the engine path'); return; }
  const key = role.default_rules.reads.find((k) => !has(READERS, k))!;

  const w = world();
  try {
    const e = await enginePreflight(w, role.key);
    assert.deepEqual(e.out, { go: false, status: 'refused', refusal: 'read_unavailable' });
    assert.equal(e.run.status, 'refused');
    assert.equal(e.summary, sentence(key));
    assert.equal(e.run.usage_log_id, null, 'a refused run names a usage row');
    assert.equal(e.usage, 0, 'a refused run wrote a usage row');
    assert.equal(e.calls, 0, 'a refused run called the model');
  } finally { w.close(); }

  const r = world();
  try {
    r.agent(81, role.key); r.task(810, 81); // a task it could take, so a started run would have somewhere to go
    const before = runRows(r);
    const ready = await agentReadiness(r.env, { kind: 'project', id: PROJECT }, hex(81, 'b'), { by: SPONSOR });
    assert.equal(ready.ready, false);
    assert.equal(ready.stopped?.step, 'configured');
    assert.equal(runRows(r), before, 'readiness started a run');
    assert.equal((r.db.prepare('SELECT COUNT(*) AS n FROM ai_usage_logs').get() as any).n, 0);
    // The two refusal points say the same thing.
    assert.deepEqual({ code: ready.stopped?.code, message: ready.stopped?.message }, { code: 'read_unavailable', message: sentence(key) });
  } finally { r.close(); }
});

test('with every reader built, the engine still refuses a removed one with the same code and sentence', async () => {
  // Room readiness reads the module's own READERS and cannot be injected, so its half runs only in the case above,
  // while a key is still missing. This half removes one built key from a role whose reads are all served.
  const role = ROLES.find((r) => r.default_rules.reads.every((k) => has(READERS, k)));
  assert.ok(role, 'no default role has every read built');
  const key = role.default_rules.reads.at(-1)!;
  const readers = { ...READERS };
  delete readers[key];
  const w = world();
  try {
    const e = await enginePreflight(w, role.key, readers);
    assert.deepEqual(e.out, { go: false, status: 'refused', refusal: 'read_unavailable' });
    assert.equal(e.summary, sentence(key));
    assert.equal(e.run.usage_log_id, null);
    assert.equal(e.usage, 0);
    assert.equal(e.calls, 0);
  } finally { w.close(); }
});
