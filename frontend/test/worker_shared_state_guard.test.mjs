// D10509 (#10509): scripts/check-worker-shared-state.mjs, on fixture sources and on the Worker itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findingsIn, problems, refreshed } from '../../scripts/check-worker-shared-state.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const GUARD = join(ROOT, 'scripts/check-worker-shared-state.mjs');
const LIST = join(ROOT, 'scripts/worker-shared-state-allowlist.json');

const names = (source) => findingsIn(source, 'a.ts').map((f) => `${f.kind} ${f.name}`);
const entry = (over = {}) => ({ file: 'a.ts', kind: 'collection', name: 'cache', keyed_by: ['user id'], tenant_data: true, reason: 'why', reviewed: true, ...over });
const found = findingsIn('const cache = new Map<string, number>();', 'a.ts');

function run(files, entries) {
  const dir = mkdtempSync(join(tmpdir(), 'shared-state-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, 'src', name)), { recursive: true });
    writeFileSync(join(dir, 'src', name), text);
  }
  writeFileSync(join(dir, 'list.json'), JSON.stringify(entries));
  const r = spawnSync(process.execPath, [GUARD, '--src', join(dir, 'src'), '--allowlist', join(dir, 'list.json')], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}

for (const [what, line] of [
  ['a module Map', 'const seen = new Map<string, number>();'],
  ['a module let', 'let last: string | null = null;'],
  ['a Cache API call', 'export const read = (r: Request) => caches.default.match(r);'],
  ['a Durable Object name', 'export const room = (ns: any, id: string) => ns.idFromName(`room:${id}`);'],
]) {
  test(`${what} that is not listed fails, with its file and line`, () => {
    const { code, out } = run({ 'services/x.ts': `// one\n// two\n${line}\n` }, []);
    assert.equal(code, 1, out);
    assert.match(out, /services\/x\.ts:3 .*is not listed/);
  });
}

test('the same state passes once it is listed, wherever it moves in the file', () => {
  const list = [entry({ file: 'x.ts' })];
  const line = 'const cache = new Map<string, number>();\n';
  assert.equal(run({ 'x.ts': line }, list).code, 0);
  assert.equal(run({ 'x.ts': `// moved\n\n\n${line}` }, list).code, 0);
});

test('what counts as shared state', () => {
  assert.deepEqual(names('var n = 0;'), ['let n']);
  assert.deepEqual(names('const w = new WeakMap<object, boolean>(); const s = new WeakSet();'), ['collection w', 'collection s']);
  assert.deepEqual(names("const s = new Set(['a']); export const add = (v: string) => s.add(v);"), ['collection s']);
  assert.deepEqual(names('class A { static seen = new Map(); }'), ['collection A.seen']);
  assert.deepEqual(names("export const open = () => caches.open('x');"), ['cache-api open: caches.open']);
  assert.deepEqual(names("r.get('/ws', (c: any) => c.env.NS.idFromName('health'));"), ["object-name get /ws: idFromName('health')"]);
});

test('a constant and what lives inside a request are not findings', () => {
  assert.deepEqual(names("const KINDS = new Set(['a', 'b']); const BY = new Map([['a', 1]]); export const has = (k: string) => KINDS.has(k);"), []);
  assert.deepEqual(names('export function f() { let n = 0; const m = new Map(); m.set(1, n); n += 1; return m; }'), []);
});

test('a changed Durable Object key is a new finding', () => {
  const list = refreshed(findingsIn('const f = (ns: any, u: any) => ns.idFromName(`user:${u.id}`);', 'a.ts'), [])
    .map((e) => ({ ...e, keyed_by: ['user id'], tenant_data: true, reason: 'why', reviewed: true }));
  const now = findingsIn('const f = (ns: any, u: any) => ns.idFromName(`list:${u.list}`);', 'a.ts');
  assert.deepEqual(problems(now, list).length, 2, 'the new key is unlisted and the old entry is stale');
});

test('tenant data must be keyed by its owner', () => {
  const said = (over) => problems(found, [entry(over)]).join('\n');
  assert.equal(said({}), '');
  assert.match(said({ keyed_by: ['provider list id'] }), /must name the user, company, project or tenant/);
  assert.match(said({ keyed_by: 'constant' }), /must name the user/);
  assert.match(said({ keyed_by: 'binding' }), /must name the user/);
  assert.equal(said({ keyed_by: 'request' }), '');
  assert.equal(said({ keyed_by: ['provider list id'], tenant_data: false }), '');
  for (const owner of ['company id', 'project id', 'tenant id']) assert.equal(said({ keyed_by: [owner] }), '');
});

test('an incomplete, stale or repeated entry fails', () => {
  const said = (over) => problems(found, [entry(over)]).join('\n');
  assert.match(said({ keyed_by: undefined }), /keyed_by must be/);
  assert.match(said({ keyed_by: [] }), /keyed_by must be/);
  assert.match(said({ keyed_by: 'whatever' }), /keyed_by must be/);
  assert.match(said({ reason: ' ' }), /gives its reason/);
  assert.match(said({ tenant_data: undefined }), /says whether it holds tenant_data/);
  assert.match(said({ reviewed: undefined }), /reviewed must be true or false/);
  assert.match(problems(found, [entry(), entry()]).join('\n'), /listed twice/);
  assert.match(problems([], [entry()]).join('\n'), /no longer in the code/);
});

test('an entry nobody has read says so', () => {
  const [e] = refreshed(found, []);
  assert.deepEqual([e.keyed_by, e.reviewed], ['unreviewed', false]);
  assert.deepEqual(problems(found, [e]), []);
  assert.match(problems(found, [{ ...e, keyed_by: ['user id'] }]).join('\n'), /an unreviewed entry says/);
  assert.match(problems(found, [entry({ keyed_by: 'unreviewed' })]).join('\n'), /a reviewed entry names its key/);
  assert.match(run({ 'a.ts': 'const cache = new Map();' }, [e]).out, /0 reviewed, 1 not yet/);
});

test('refreshing keeps what was written and drops what is gone', () => {
  const kept = entry();
  assert.deepEqual(refreshed(found, [kept, entry({ name: 'gone' })]), [kept]);
});

test('the Worker passes with the committed list, and no entry holds a line number', () => {
  const r = spawnSync(process.execPath, [GUARD], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /\d+ reviewed, \d+ not yet/);
  for (const e of JSON.parse(readFileSync(LIST, 'utf8'))) {
    assert.ok(!('line' in e) && !/:\d+$/.test(e.file), e.file);
    assert.ok(e.reviewed === true || e.reviewed === false, `${e.file} ${e.name}`);
  }
});
