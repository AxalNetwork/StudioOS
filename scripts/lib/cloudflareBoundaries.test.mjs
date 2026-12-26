/**
 * D10612 (#10612): the committed matrix agrees with the Worker's declarations and source, and each rule fails on the
 * thing it names. Reads this checkout only: no Cloudflare account, no network.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inventory } from './authInventory.mjs';
import { COPY_FIELDS, JOURNEYS, PAGE, boundaryProblems, declared, modelProblems, observed, privateProblems, readSource, readTree, withTable } from './cloudflareBoundaries.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const tree = readTree(ROOT);
const problems = (change = () => {}, ctx = {}) => {
  const m = structuredClone(tree.matrix);
  change(m);
  return boundaryProblems(m, { ...tree, ...ctx });
};
const one = (change, re, ctx) => {
  const out = problems(change, ctx);
  assert.ok(out.some((p) => re.test(p)), `expected ${re}, got: ${out.join(' | ') || 'nothing'}`);
};

test('the matrix matches wrangler.toml, the source and the authorization inventory', () => {
  assert.deepEqual(boundaryProblems(tree.matrix, { ...tree, routes: inventory(ROOT) }), []);
});

test('it holds logical names only', () => {
  assert.ok(tree.decl.ids.length >= 4, 'the ids to refuse were read');
  assert.deepEqual(privateProblems(tree.text, tree.decl.ids), []);
  assert.equal(privateProblems(`x ${tree.decl.ids[0]}`, tree.decl.ids).length, 2);
  assert.equal(privateProblems('ask someone@example.test', []).length, 1);
});

test('an unowned copy fails: a new KV or vector writer, a copy with a field missing, a store nothing describes', () => {
  const kv = observed({ 'services/new.ts': "const kv = env.TOKENS;\nawait kv.put('k', '1');" });
  assert.deepEqual(kv.kv_writers, ['services/new.ts']);
  one(undefined, /unowned copy \(KV writer\): "services\/new\.ts"/, { seen: { ...tree.seen, kv_writers: [...tree.seen.kv_writers, ...kv.kv_writers] } });
  const vec = observed({ 'services/new.ts': 'await env.VECTORIZE.upsert([v]);' });
  one(undefined, /unowned copy \(vector writer\): "services\/new\.ts"/, { seen: { ...tree.seen, vector_writers: [...tree.seen.vector_writers, ...vec.vector_writers] } });
  for (const f of COPY_FIELDS.filter((x) => x !== 'id')) one((m) => { m.copies[0][f] = ''; }, new RegExp(`has no ${f}$`));
  one((m) => { m.copies = m.copies.filter((c) => c.store !== 'COMPANY_LOGOS'); }, /nothing says what COMPANY_LOGOS holds/);
  one((m) => { m.copies.find((c) => c.grants_access).rechecked_against = ''; }, /grants access and names no current check/);
});

test('a comment, or a string that looks like one, neither adds nor hides a writer', () => {
  const root = mkdtempSync(join(tmpdir(), 'boundaries-'));
  const src = join(root, 'cloudflare-worker/src');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, 'comment.ts'), '// env.TOKENS.put(k, v)\n/* env.TOKENS.put(k, v) */\n');
  writeFileSync(join(src, 'writer.ts'), "app.use('/api/*', m);\nawait env.TOKENS.put(k, v);\napp.use('/x/*/', m);\n");
  try { assert.deepEqual(observed(readSource(root)).kv_writers, ['writer.ts']); } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a missing scope fails: a binding, a Durable Object, a job', () => {
  one((m) => { m.bindings.find((b) => b.name === 'FILES').scope = ''; }, /FILES has no scope/);
  one((m) => { m.durable_objects[0].object_name = ' '; }, /has no scope \(object_name\)/);
  one((m) => { delete m.queue_messages[0].authority_at_run; }, /has no authority_at_run/);
  one(undefined, /durable object caller: "services\/new\.ts"/, { seen: { ...tree.seen, do_callers: [...tree.seen.do_callers, 'services/new.ts'] } });
  // An unbound object's caller needs its `not_bound` row, of that kind, and the row goes once the object is bound.
  one((m) => { m.not_bound = m.not_bound.filter((b) => b.name !== 'WORKSPACE_BROKER_STATE'); }, /durable object caller: "services\/agents\/workspaceBrokerEnv\.ts"/);
  one((m) => { m.not_bound.find((b) => b.name === 'WORKSPACE_BROKER_STATE').kind = 'kv'; }, /durable object caller: "services\/agents\/workspaceBrokerEnv\.ts"/);
  one(undefined, /not bound: WORKSPACE_BROKER_STATE is bound now/, { decl: { ...tree.decl, bindings: [...tree.decl.bindings, { kind: 'durable_object', name: 'WORKSPACE_BROKER_STATE' }] } });
});

test('a binding, host, queue, job or Workflow step that changes on one side only fails', () => {
  const toml = (extra) => declared(`[[env.production.routes]]\npattern = "axal.vc"\n${extra}`);
  assert.deepEqual(toml('[[env.production.r2_buckets]]\nbinding = "NEW"\n').bindings, [{ kind: 'r2', name: 'NEW' }]);
  one(undefined, /binding: "r2 NEW" is in the code/, { decl: { ...tree.decl, bindings: [...tree.decl.bindings, { kind: 'r2', name: 'NEW' }] } });
  one((m) => { m.hosts.pop(); }, /^host: "app\.axal\.vc"/);
  one((m) => { m.queues.pop(); }, /^queue: /);
  one((m) => { m.queue_messages = m.queue_messages.filter((j) => j.job !== 'email_send'); }, /^job: "email_send"/);
  one((m) => { m.workflow.steps.pop(); }, /^workflow step: "after"/);
  one((m) => { m.bindings.find((b) => b.name === 'STREAM').used = false; }, /STREAM is marked unused/);
  one(undefined, /DATAROOM_INDEX is bound now/, { decl: { ...tree.decl, bindings: [...tree.decl.bindings, { kind: 'vectorize', name: 'DATAROOM_INDEX' }] } });
});

test('an implicit external model fallback fails: a new host, a path with no switch, a chain that leaves Workers AI', () => {
  assert.deepEqual(observed({ 'x.ts': "fetch('https://api.openai.com/v1/x')" }).ai_hosts, ['x.ts']);
  one(undefined, /external model path: "x\.ts" is in the code/, { seen: { ...tree.seen, ai_hosts: [...tree.seen.ai_hosts, 'x.ts'] } });
  one((m) => { m.ai.external_paths[0].switch = ''; }, /has no switch/);
  one((m) => { m.ai.external_paths[0].switch = 'NOT_READ_ANYWHERE'; }, /is not read in/);
  assert.deepEqual(modelProblems({ t: { provider: 'workers-ai', model: '@cf/a/b', fallbackChain: ['@cf/a/c'] } }, []), []);
  assert.equal(modelProblems({ t: { provider: 'workers-ai', model: '@cf/a/b', fallbackChain: ['openai/x'] } }, []).length, 1);
  assert.equal(modelProblems({ t: { provider: 'other', model: '@cf/a/b' } }, []).length, 1);
});

test('the ten journeys are all there, the shortlist first, and none claims more than its evidence', () => {
  assert.deepEqual(tree.matrix.journeys.map((j) => j.id), JOURNEYS);
  assert.ok(tree.matrix.journeys.flatMap((j) => j.steps).every((s) => !/^verified_/.test(s.evidence)), 'nothing here was seen on a preview or production build');
  const step = (m) => m.journeys[0].steps[0];
  one((m) => { m.journeys.pop(); }, /journey: "diligence"/);
  one((m) => { step(m).cost_owner = ''; }, /has no cost_owner/);
  one((m) => { step(m).evidence = 'works'; }, /unknown evidence state/);
  one((m) => { step(m).proof = ''; }, /names no proof/);
  one((m) => { step(m).proof = 'cloudflare-worker/test/none.test.ts'; }, /is not a file/);
  one((m) => { step(m).evidence = 'verified_in_production'; }, /names no build/);
  const routes = tree.matrix.journeys.flatMap((j) => j.steps).map((s) => ({ method: s.route.split(' ')[0], path: s.route.split(' ')[1], gate: s.gate }));
  assert.deepEqual(problems(undefined, { routes }), []);
  one(undefined, /is not a mounted route/, { routes: routes.slice(1) });
  one(undefined, /is public in the authorization inventory/, { routes: [{ ...routes[0], gate: 'public' }, ...routes.slice(1)] });
});

test("the page's journey table is the matrix's", () => {
  const page = readFileSync(join(ROOT, PAGE), 'utf8');
  assert.equal(page, withTable(page, tree.matrix), 'run: node scripts/cloudflare-boundaries.mjs --write');
});
