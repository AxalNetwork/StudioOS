/**
 * D527 — the API client's domain modules are read by the drift check exactly
 * as api.js is, and the re-export block names exactly the modules on disk.
 * #4105 — the block is generated into `lib/apiModules.generated.js`, which
 * api.js re-exports with one line; both halves are checked here.
 *
 * Each fixture is a throwaway tree in the shape of the repo, so these tests
 * exercise the same file discovery check-api-drift.mjs uses, not a copy of it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from '../../cloudflare-worker/test/_atomic_write.mjs';

import {
  API_FILE_REL,
  analyzeClientCalls,
  API_INDEX_LINE,
  API_INDEX_REL,
  API_MODULES_DIR_REL,
  REEXPORT_BEGIN,
  REEXPORT_END,
  apiIndexProblems,
  apiJsProblems,
  buildApiIndex,
  classifyCalls,
  clientSources,
  extractClientCalls,
  listModules,
  readApiIndex,
  reexportLine,
  reexportProblems,
  renderApiIndex,
  renderIndexLines,
} from './apiModules.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** The Worker's resolved route table, reduced to what the fixtures call. */
const ROUTES = [
  ['GET', '/api/widgets'],
  ['POST', '/api/widgets'],
  ['GET', '/api/widgets/:id{[0-9]+}'],
];

const apiJs = () => [
  "import { reportError } from './log';",
  '',
  API_INDEX_LINE,
  '',
  "export async function request(path, options = {}) { return fetch('/api' + path, options); }",
  "export const authApi = { me: () => request('/widgets') };",
  '',
].join('\n');

/** A generated index whose block holds exactly these lines. */
const indexJs = (lines) => renderIndexLines(lines);

function fixture(modules, blockLines = Object.keys(modules).sort().map(reexportLine)) {
  const root = mkdtempSync(join(tmpdir(), 'api-modules-'));
  mkdirSync(join(root, API_MODULES_DIR_REL), { recursive: true });
  writeFileSync(join(root, API_FILE_REL), apiJs());
  writeFileSync(join(root, API_INDEX_REL), indexJs(blockLines));
  for (const [name, src] of Object.entries(modules)) writeFileSync(join(root, API_MODULES_DIR_REL, `${name}.js`), src);
  return root;
}

/** What check-api-drift.mjs computes, over a fixture tree. */
function drift(root) {
  const sources = clientSources(root);
  const calls = sources.flatMap(({ src }) => extractClientCalls(src));
  const { missingRoute, missingMethod } = classifyCalls(calls, ROUTES);
  return {
    files: sources.map((s) => s.file),
    calls: calls.length,
    missing: [...missingRoute, ...missingMethod].sort(),
    reexport: [...apiJsProblems(sources[0].src), ...reexportProblems(readApiIndex(root), listModules(join(root, API_MODULES_DIR_REL)))],
  };
}

const widgetModule = (path, method) => [
  "import { request } from '../api.js';",
  '',
  'export const widgetsApi = {',
  method
    ? `  save: (id) => request(\`${path}\`, { method: '${method}', body: '{}' }),`
    : `  get: (id) => request(\`${path}\`),`,
  '};',
  '',
].join('\n');

test('a module method with no Worker route fails the drift check', (t) => {
  const root = fixture({ widgets: widgetModule('/widgets/${id}/archive') });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const r = drift(root);
  assert.deepEqual(r.files, [API_FILE_REL, `${API_MODULES_DIR_REL}/widgets.js`], 'the module was not read');
  assert.deepEqual(r.missing, ['GET /api/widgets/:p/archive']);
  assert.deepEqual(r.reexport, []);
});

test('a module method whose verb the Worker does not answer fails as well', (t) => {
  const root = fixture({ widgets: widgetModule('/widgets/${id}', 'DELETE') });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(drift(root).missing, ['DELETE /api/widgets/:p']);
});

test('a module method with a Worker route passes', (t) => {
  const root = fixture({ widgets: widgetModule('/widgets/${id}') });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const r = drift(root);
  assert.equal(r.calls, 2, "both api.js's call and the module's were read");
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.reexport, []);
});

test('a module missing from the re-export block is reported', (t) => {
  const root = fixture(
    { gadgets: widgetModule('/widgets'), widgets: widgetModule('/widgets/${id}') },
    [reexportLine('widgets')],
  );
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const r = drift(root);
  assert.equal(r.reexport.length, 1, r.reexport.join('\n'));
  assert.match(r.reexport[0], /lib\/api\/gadgets\.js is missing from the re-export block/);
  assert.ok(r.reexport[0].includes(reexportLine('gadgets')), 'the report says which line to add');
});

test('the re-export block must name only real modules, once each, in order', () => {
  assert.deepEqual(reexportProblems(indexJs([reexportLine('a'), reexportLine('b')]), ['a', 'b']), []);
  assert.match(reexportProblems(indexJs([reexportLine('a'), reexportLine('ghost')]), ['a']).join('\n'),
    /names lib\/api\/ghost\.js, which does not exist/);
  assert.match(reexportProblems(indexJs([reexportLine('b'), reexportLine('a')]), ['a', 'b']).join('\n'),
    /not in alphabetical order/);
  assert.match(reexportProblems(indexJs([reexportLine('a'), reexportLine('a')]), ['a']).join('\n'),
    /lists a module twice/);
  assert.match(reexportProblems(indexJs(["export { aApi } from './api/a.js';"]), ['a']).join('\n'),
    /malformed line/);
  assert.match(reexportProblems("export const x = 1;\n", []).join('\n'), /no re-export block/);
  assert.match(reexportProblems(indexJs([]), ['Bad_name']).join('\n'), /not camelCase/);
  // #4105: an index that is not built, and one whose lines are right but whose
  // text is not what the generator writes (a hand edit), are both reported.
  // D5612: it is built before every build and test, never committed.
  assert.match(reexportProblems(null, ['a']).join('\n'), /is not built — run: node scripts\/build-generated\.mjs/);
  assert.match(reexportProblems(`// hand-written\n${renderApiIndex(['a'])}`, ['a']).join('\n'), /not exactly what build-api-index writes/);
  assert.deepEqual(reexportProblems(renderApiIndex(['b', 'a']), ['a', 'b']), [], 'the generator sorts');
});

test('api.js re-exports the generated index with its one line, and lists no module by hand (#4105)', () => {
  assert.deepEqual(apiJsProblems(apiJs()), []);
  assert.match(apiJsProblems("export const x = 1;\n").join('\n'), /does not re-export the generated index/);
  assert.match(apiJsProblems(`${API_INDEX_LINE}\n${API_INDEX_LINE}\n`).join('\n'), /more than once/);
  assert.match(apiJsProblems(`${API_INDEX_LINE}\n${reexportLine('widgets')}\n`).join('\n'), /re-exports a module by hand/);
  assert.match(apiJsProblems(`${API_INDEX_LINE}\n${REEXPORT_BEGIN}\n${REEXPORT_END}\n`).join('\n'), /carries an `api-modules` block/);
});

test('the real api.js re-exports the generated index, and the index names exactly the modules on disk', () => {
  const src = readFileSync(join(REPO, API_FILE_REL), 'utf8');
  assert.deepEqual(apiJsProblems(src), []);
  // D5612: the index is built, not committed, so this reads the generator's output rather than a file.
  assert.deepEqual(reexportProblems(buildApiIndex(REPO), listModules(join(REPO, API_MODULES_DIR_REL))), []);
  assert.equal(buildApiIndex(REPO, { reversed: true }), buildApiIndex(REPO), 'two renders of the same modules differ');
  const files = clientSources(REPO).map((s) => s.file);
  assert.equal(files[0], API_FILE_REL);
  assert.ok(extractClientCalls(src).length > 1000, 'api.js parsed to almost nothing — the harvest stopped matching');
});

test('D5612: the index is sound when built and untracked; a new module needs no other edit; a tracked index fails', (t) => {
  const root = fixture({ widgets: widgetModule('/widgets/${id}') });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(apiIndexProblems(root), []);
  // A new domain module is one new file: the generator's output names it, and nothing else changes.
  writeFileSync(join(root, API_MODULES_DIR_REL, 'gadgets.js'), widgetModule('/widgets/${id}').replace('widgetsApi', 'gadgetsApi'));
  writeFileSync(join(root, API_INDEX_REL), buildApiIndex(root));
  assert.deepEqual(apiIndexProblems(root), []);
  assert.match(readApiIndex(root), /export \* from '\.\/api\/gadgets\.js';\nexport \* from '\.\/api\/widgets\.js';/);
  // `git add -f` the index: the check says it is tracked.
  execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
  assert.deepEqual(apiIndexProblems(root), []);
  execFileSync('git', ['add', '-f', API_INDEX_REL], { cwd: root, stdio: 'ignore' });
  assert.deepEqual(apiIndexProblems(root), [`${API_INDEX_REL} is tracked by git; it is generated and never committed (D5612) — run: git rm --cached ${API_INDEX_REL}`]);
});

// ---------------------------------------------------------------------------
// #10237: every request() the check cannot follow is reported, and nothing is read as GET by default.
// ---------------------------------------------------------------------------

const HEAD = "import { request } from '../api.js';\n";
const read = (body) => analyzeClientCalls(HEAD + body, 'fixture.js');
const said = (body) => read(body).calls.map((c) => `${c.method} ${c.path}`);
const reasons = (body) => read(body).unresolved.map((u) => `${u.line}:${u.reason}`);

test('#10237: options held in a constant are read, so a POST is not reported as GET', () => {
  assert.deepEqual(said("const o = { method: 'POST' };\nexport const f = (id) => request(`/funds/${id}`, o);"), ['POST /funds/${}']);
});

test('#10237: a URL the check cannot read is reported, never guessed', () => {
  assert.deepEqual(reasons('export const f = (u) => request(u, { method: \'POST\' });'), ['2:url-not-literal']);
  assert.deepEqual(said('export const f = (u) => request(u, { method: \'POST\' });'), []);
  assert.deepEqual(reasons('export const f = () => request(window.base + \'/x\');'), ['2:url-not-literal']);
});

test('#10237: a computed method is reported, not read as GET', () => {
  assert.deepEqual(said("export const f = (verb) => request('/widgets', { method: verb });"), []);
  assert.deepEqual(reasons("export const f = (verb) => request('/widgets', { method: verb });"), ['2:method-not-literal']);
  assert.deepEqual(reasons("export const f = (opts) => request('/widgets', opts);"), ['2:options-not-inline']);
  assert.deepEqual(reasons("export const f = (o) => request('/widgets', { ...o, body: '{}' });"), ['2:options-not-inline'], 'an unread spread may carry a method');
});

test('#10237: the controls still read as before', () => {
  assert.deepEqual(said("export const f = () => request('/widgets');"), ['GET /widgets']);
  assert.deepEqual(said("export const f = () => request('/widgets', { body: '{}' });"), ['GET /widgets']);
  assert.deepEqual(said("export const f = (id) => request(`/widgets/${id}`, { method: 'DELETE' });"), ['DELETE /widgets/${}']);
  assert.deepEqual(said("export const f = (o) => request('/widgets', { ...o, method: 'PUT' });"), ['PUT /widgets'], 'the last writer wins');
  assert.deepEqual(read("export const f = () => request('/widgets');").unresolved, []);
});

test('#10237: a constant base, a helper, a default method and both branches of a condition are followed', () => {
  assert.deepEqual(said("const BASE = '/grow';\nexport const f = (id) => request(`${BASE}/items/${id}`);"), ['GET /grow/items/${}']);
  assert.deepEqual(
    said("const send = (path, body) => request(path, { method: 'POST', body: JSON.stringify(body) });\nexport const a = { add: (b) => send('/widgets', b), tag: (id) => send(`/widgets/${id}/tag`, {}) };").sort(),
    ['POST /widgets', 'POST /widgets/${}/tag'],
  );
  assert.deepEqual(said("function call(path, method = 'PATCH') { return request(path, { method }); }\nexport const f = () => call('/widgets');"), ['PATCH /widgets']);
  assert.deepEqual(said("export const f = (draft) => request('/widgets', { method: draft ? 'PUT' : 'POST' });").sort(), ['POST /widgets', 'PUT /widgets']);
  assert.deepEqual(said("export const f = (id) => request(id ? `/widgets/${id}` : '/widgets');").sort(), ['GET /widgets', 'GET /widgets/${}']);
});

test('#10237: a request() in a comment or a string is not a call', () => {
  const r = read("// request(u, { method: verb })\n/* request(`/x`) */\nexport const f = () => request('/widgets');\nexport const doc = \"request(u)\";");
  assert.deepEqual(r.calls.map((c) => `${c.method} ${c.path}`), ['GET /widgets']);
  assert.deepEqual(r.unresolved, []);
});

test('#10237: unsupported syntax fails loudly with the file and line', () => {
  assert.throws(() => analyzeClientCalls("export const f = () => request('/x');\nconst view = <div/>;\n", 'bad.js'), /^Error: bad\.js:2: cannot parse API client source: JSX is not supported/);
  assert.throws(() => analyzeClientCalls("with (o) { request('/x'); }", 'bad.js'), /^Error: bad\.js:1: cannot parse API client source: `with` is not supported/);
});

test('#10237: the parser reads regex, division, templates, optional chains and classes without losing calls', () => {
  const src = [
    "const re = /[/]\\/x/g; const half = 4 / 2 / 1;",
    "class C { #n = 1; static s = 2; get v() { return this.#n; } async m(x = {}) { return request(`/c/${x?.id ?? 'none'}`); } }",
    'export const f = async () => { const { a = 1, ...rest } = {}; for (const k of [1]) { if (k) break; } return request(`/t/${`${1}`}`, { method: "POST" }); };',
  ].join('\n');
  assert.deepEqual(said(src).sort(), ['GET /c/${}', 'POST /t/${}'], 'a class method is read too');
});

test('#10237: a literal segment needs a literal route; a helper-argument segment may meet a Worker parameter', () => {
  const routes = [['GET', '/api/votes/:id'], ['POST', '/api/items/:uid/:action'], ['POST', '/api/loop/:id/${action}']];
  const literal = read("export const f = () => request('/votes/leaderboard');").calls;
  assert.deepEqual([...classifyCalls(literal, routes).missingRoute], ['GET /api/votes/leaderboard']);
  const viaHelper = read("const act = (uid, action) => request(`/items/${uid}/${action}`, { method: 'POST' });\nexport const f = (uid) => act(uid, 'archive');").calls;
  assert.equal(viaHelper.length, 1);
  assert.deepEqual([...classifyCalls(viaHelper, routes).missingRoute, ...classifyCalls(viaHelper, routes).missingMethod], []);
  const unread = read("export const f = (id) => request(`/loop/${id}/close`, { method: 'POST' });").calls;
  assert.deepEqual([...classifyCalls(unread, routes).missingRoute], [], 'a route segment the reader could not read matches anything');
});

test('#10237: the real client is read in full and every call it cannot follow is accounted for in the baseline', () => {
  const baseline = JSON.parse(readFileSync(join(REPO, 'scripts/api-drift-baseline.json'), 'utf8')).unresolved_call || {};
  const counts = {};
  let calls = 0;
  for (const { file, src } of clientSources(REPO)) {
    const r = analyzeClientCalls(src, file);
    calls += r.calls.length;
    for (const u of r.unresolved) counts[u.file] = (counts[u.file] || 0) + 1;
  }
  assert.ok(calls > 1000, `only ${calls} calls read`);
  for (const [file, n] of Object.entries(counts)) assert.ok(n <= (baseline[file] || 0), `${file}: ${n} unresolved, baseline ${baseline[file] || 0}`);
});

test('#10237: the checker and its library import nothing but Node (the fast job runs them before npm ci)', () => {
  for (const rel of ['scripts/check-api-drift.mjs', 'scripts/lib/apiModules.mjs']) {
    const src = readFileSync(join(REPO, rel), 'utf8');
    const specifiers = [...src.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    const foreign = specifiers.filter((s) => !s.startsWith('node:') && !['./apiModules.mjs', './lib/apiModules.mjs', './routeRegistry.mjs', './lib/routeRegistry.mjs', './generatedOutput.mjs', './lib/generatedOutput.mjs'].includes(s));
    assert.deepEqual(foreign, [], `${rel} imports ${foreign.join(', ')}`);
  }
});

/** A copy of the checker, the client and the baseline, with the real Worker tree, run the way the fast CI job runs it. */
function driftTree(t) {
  const root = mkdtempSync(join(tmpdir(), 'api-drift-unresolved-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const rel of ['scripts/check-api-drift.mjs', 'scripts/lib/apiModules.mjs', 'scripts/lib/routeRegistry.mjs', 'scripts/lib/generatedOutput.mjs', 'scripts/api-drift-baseline.json', API_FILE_REL, API_INDEX_REL]) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), readFileSync(join(REPO, rel)));
  }
  execFileSync('cp', ['-R', join(REPO, API_MODULES_DIR_REL), join(root, API_MODULES_DIR_REL)]);
  execFileSync('ln', ['-s', join(REPO, 'cloudflare-worker'), join(root, 'cloudflare-worker')]);
  const run = () => {
    try { return { code: 0, out: execFileSync('node', ['scripts/check-api-drift.mjs'], { cwd: root, encoding: 'utf8', stdio: 'pipe' }) }; }
    catch (e) { return { code: e.status, out: `${e.stdout}${e.stderr}` }; }
  };
  return { root, run };
}

test('#10237: check-api-drift fails on a new request() it cannot follow, and passes again without it', (t) => {
  const { root, run } = driftTree(t);
  const target = join(root, API_MODULES_DIR_REL, 'publicHandles.js');
  const original = readFileSync(target, 'utf8');
  assert.equal(run().code, 0, 'the copied tree passes as the repository does');
  writeFileAtomic(target, `${original}\nexport const probeApi = { save: (verb) => request('/public/handles', { method: verb }) };\n`);
  const failed = run();
  assert.equal(failed.code, 1, failed.out);
  assert.match(failed.out, /request\(\) calls this check cannot follow/);
  assert.match(failed.out, /publicHandles\.js: 2 now, 1 in the baseline/);
  assert.match(failed.out, /publicHandles\.js:\d+ method-not-literal/);
  writeFileAtomic(target, original);
  assert.equal(run().code, 0, 'removing the call clears it');
});

test('#10237: a factory that is handed `request` is read, so its calls are not silently dropped', () => {
  const src = "export const makeWrites = (request) => ({\n  add: (b) => request('/widgets', { method: 'POST', body: b }),\n  drop: (id) => request(`/widgets/${id}`, { method: 'DELETE' }),\n});";
  assert.deepEqual(said(src).sort(), ['DELETE /widgets/${}', 'POST /widgets']);
});

test('#10237: a query string built at run time does not make the route unreadable', () => {
  assert.deepEqual(said("export const f = (qs) => request('/signals' + (qs ? `?${qs}` : ''));"), ['GET /signals${}']);
  assert.deepEqual(said("export const f = (p, q) => request('/inbox?project=' + p + (q ? '&q=' + q : ''));"), ['GET /inbox?project=${}${}']);
  assert.deepEqual(said("export const f = (p, q) => request(`/inbox?project=${p}${q ? `&q=${q}` : ''}`);"), ['GET /inbox?project=${}${}']);
  assert.deepEqual(said("export const f = (r) => request('/login?next=' + (r ? '/a/b' : ''));"), ['GET /login?next=${}'], 'a "/" after the "?" is query');
  assert.deepEqual(said("export const f = (r) => request(`/login?next=${r ? '/a/b' : ''}`);"), ['GET /login?next=${}']);
  // A branch that adds a path segment still does.
  assert.deepEqual(reasons("export const f = (h, c) => request(`/handle/${h}${c ? `/${c}` : ''}`);"), ['2:url-not-literal']);
  assert.deepEqual(reasons("export const f = (h, c) => request('/handle/' + h + (c ? '/' + c : ''));"), ['2:url-not-literal']);
});

test('#10237 acceptance: against GET /api/funds/:id, no POST or computed method passes as GET', () => {
  const routes = [['GET', '/api/funds/:id']];
  const check = (body) => {
    const r = read(body);
    const { missingRoute, missingMethod } = classifyCalls(r.calls, routes);
    return { missingRoute: [...missingRoute], missingMethod: [...missingMethod], unresolved: r.unresolved.map((u) => u.reason) };
  };
  assert.deepEqual(check("const o = { method: 'POST' };\nexport const f = (id) => request(`/funds/${id}`, o);"), { missingRoute: [], missingMethod: ['POST /api/funds/:p'], unresolved: [] });
  assert.deepEqual(check("export const f = (id) => { const u = `/funds/${id}`; return request(u, { method: 'POST' }); };"), { missingRoute: [], missingMethod: [], unresolved: ['url-not-literal'] });
  assert.deepEqual(check('export const f = (id, verb) => request(`/funds/${id}`, { method: verb });'), { missingRoute: [], missingMethod: [], unresolved: ['method-not-literal'] });
  assert.deepEqual(check('export const f = (id) => request(`/funds/${id}`);'), { missingRoute: [], missingMethod: [], unresolved: [] }, 'control');
});

// ---------------------------------------------------------------------------
// #10237 adversarial review: each false-negative case once read a call wrongly, or dropped it, without a report.
// Each false-positive control must still be read exactly, and nothing over-reported.
// ---------------------------------------------------------------------------

test('#10237 adversarial (false negatives): the client under another name, or not called directly, is never dropped', () => {
  assert.deepEqual(said("const r = request;\nexport const f = () => r('/x', { method: 'POST' });"), ['POST /x'], 'an alias is followed');
  assert.deepEqual(said("const r = request;\nconst s = r;\nexport const f = () => s('/x', { method: 'DELETE' });"), ['DELETE /x'], 'an alias of an alias');
  // #10237 part 2: the client imported under another name is the client; before, its calls vanished unreported.
  const imported = analyzeClientCalls("import { reportError, request as send } from '../api.js';\nexport const f = () => send('/x', { method: 'PATCH' });", 'fixture.js');
  assert.deepEqual(imported.calls.map((c) => `${c.method} ${c.path}`), ['PATCH /x'], 'an import alias is followed');
  assert.deepEqual(imported.unresolved, []);
  assert.deepEqual(analyzeClientCalls("import { request as send } from '../api.js';\nconst o = { method: 'PUT' };\nexport const f = (u) => send(u, o);", 'fixture.js').unresolved.map((u) => u.reason), ['url-not-literal'], 'an import alias with an unreadable URL is reported');
  for (const body of ["export const f = () => api.request('/x', { method: 'POST' });", "export const f = () => request.call(null, '/x', { method: 'POST' });", "export const f = () => request.apply(null, ['/x']);", 'export const g = () => request;', 'export const h = { client: request };', 'export const k = [request];']) {
    assert.deepEqual(reasons(body), ['2:request-not-direct'], body);
    assert.deepEqual(said(body), [], body);
  }
});

test('#10237 adversarial (false negatives): options changed after they are built are not read as built', () => {
  for (const change of ["o.method = 'DELETE';", "o['method'] = 'DELETE';", "Object.assign(o, { method: 'DELETE' });", 'delete o.method;', "Object.defineProperty(o, 'method', { value: 'DELETE' });", "Reflect.set(o, 'method', 'DELETE');"]) {
    const body = `const o = { method: 'POST' };\n${change}\nexport const f = () => request('/x', o);`;
    assert.deepEqual(said(body), [], change);
    assert.deepEqual(read(body).unresolved.map((u) => u.reason), ['options-not-inline'], change);
  }
  // A change through another name, or by a function the object is handed to, is not seen: so the object is unknown.
  assert.deepEqual(said("const o = { method: 'POST' };\nconst p = o;\np.method = 'DELETE';\nexport const f = () => request('/x', o);"), []);
  assert.deepEqual(said("const o = { method: 'POST' };\nsetDelete(o);\nexport const f = () => request('/x', o);"), []);
  assert.deepEqual(said("const o = { method: 'POST' };\nlet q;\nq = o;\nexport const f = () => request('/x', o);"), []);
  // Control: spreading it, or stringifying it, changes nothing.
  assert.deepEqual(said("const o = { method: 'POST' };\nexport const f = () => request('/x', o);\nexport const g = () => request('/y', { ...o, body: JSON.stringify(o) });"), ['POST /x', 'POST /y']);
  // A change inside a function still changes it before any call that runs after.
  assert.deepEqual(said("const o = { method: 'POST' };\nexport const init = () => { o.method = 'PUT'; };\nexport const f = () => request('/x', o);"), []);
  // A helper that reassigns or changes its own parameter.
  assert.deepEqual(said("const call = (path, o) => { o = { method: 'DELETE' }; return request(path, o); };\nexport const f = () => call('/x', { method: 'POST' });"), []);
  assert.deepEqual(said("const call = (path, o) => { o.method = 'DELETE'; return request(path, o); };\nexport const f = () => call('/x', { method: 'POST' });"), []);
});

test('#10237 adversarial (false negatives): a local name hides the module constant it shares a name with', () => {
  const cases = [
    "const BASE = '/a';\nexport function f() { const BASE = '/b'; return request(`${BASE}/x`); }",
    "const BASE = '/a';\nexport function f() { let BASE = '/b'; return request(`${BASE}/x`); }",
    "const BASE = '/a';\nexport function f() { if (1) { var BASE = '/b'; } return request(`${BASE}/x`); }",
    "const BASE = '/a';\nexport function f(xs) { for (const BASE of xs) request(`${BASE}/x`); }",
    "const BASE = '/a';\nexport function f() { try { g(); } catch (BASE) { return request(`${BASE}/x`); } }",
    "const BASE = '/a';\nexport const f = (BASE) => request(`${BASE}/x`);",
    "const BASE = '/a';\nexport const f = ({ BASE }) => request(`${BASE}/x`);",
    "const BASE = '/a';\nexport function f() { function BASE() {} return request(`${BASE}/x`); }",
    "const BASE = '/a';\n{ const BASE = '/b'; request(`${BASE}/x`); }",
    "const BASE = '/a';\nfor (const BASE of list) request(`${BASE}/x`);",
    "const BASE = '/a';\ntry { g(); } catch (BASE) { request(`${BASE}/x`); }",
  ];
  for (const body of cases) {
    assert.ok(!said(body).includes('GET /a/x'), body);
    assert.deepEqual(read(body).unresolved.map((u) => u.reason), ['url-not-literal'], body);
  }
  // The same for the options: a local `opts` is not the module's.
  assert.deepEqual(said("const opts = { method: 'POST' };\nexport function f() { const opts = { method: 'DELETE' }; return request('/x', opts); }"), []);
  // A helper's own local is not a module constant of the same name.
  assert.deepEqual(said("const p = '/wrong';\nconst at = (id) => { const p = `/right/${id}`; return p; };\nexport const f = (id) => request(at(id));"), []);
});

test('#10237 adversarial (false negatives): a spread argument never lets a parameter fall back to its default', () => {
  assert.deepEqual(said("const call = (path, opts = {}) => request(path, opts);\nexport const f = (a) => call('/x', ...a);"), [], 'opts may be anything');
  assert.deepEqual(reasons("const call = (path, opts = {}) => request(path, opts);\nexport const f = (a) => call('/x', ...a);"), ['3:options-not-inline']);
  assert.deepEqual(said("const call = (path, method = 'GET') => request(path, { method });\nexport const f = (a) => call(...a);"), []);
  // The parameter after the spread is the one that would wrongly fall back: `method` must not read as its default GET.
  assert.deepEqual(said("const call = (id, method = 'GET') => request('/x', { method });\nexport const f = (xs) => call(...xs);"), []);
  assert.deepEqual(reasons("const call = (id, method = 'GET') => request('/x', { method });\nexport const f = (xs) => call(...xs);"), ['3:method-not-literal']);
  assert.deepEqual(said("const call = (path, method = 'PATCH') => request(path, { method });\nexport const f = () => call('/x');"), ['PATCH /x'], 'control: a missing argument does take its default');
});

test('#10237 adversarial (false negatives): an exported wrapper is also read in place, since callers elsewhere are not followed', () => {
  const body = "export const send = (path, method) => request(path, { method });\nexport const f = () => send('/x', 'POST');";
  assert.deepEqual(said(body), ['POST /x'], 'its local call site is read');
  assert.deepEqual(reasons(body), ['2:url-not-literal'], 'and what another module may pass is reported');
  const viaList = "const send = (path, method) => request(path, { method });\nexport const f = () => send('/x', 'POST');\nexport { send };";
  assert.deepEqual(reasons(viaList), ['2:url-not-literal'], 'export { send } counts as exported');
  assert.deepEqual(reasons("const send = (path, method) => request(path, { method });\nexport const f = () => send('/x', 'POST');"), [], 'control: a private wrapper is read through its call sites only');
});

test('#10237 adversarial (false positives): nothing that is not a call to the client is reported, and nothing unrelated taints a call', () => {
  const clean = [
    // The client handed to a factory, read where the factory is defined.
    "const make = (request) => ({ a: () => request('/x', { method: 'POST' }) });\nexport const api2 = make(request);",
    // `request` as a property name, a method name or in text.
    "export const o = { request: 1, request2() { return 2; } };\nexport const v = o.request;\nexport const f = () => request('/x');",
    "// request.call(null, '/y')\nconst s = 'api.request(\"/z\")';\nexport const f = () => request('/x');",
    // Another object's change, a mutated name in a comment, and an unrelated counter.
    "const o = { method: 'POST' };\nconst other = {};\nother.method = 'DELETE';\n// o.method = 'PUT'\nlet i = 0; i++;\nexport const f = () => request('/x', o);",
    // A shadow in a sibling function, or in a block that has ended, does not reach this call.
    "const BASE = '/a';\nexport function g() { const BASE = '/b'; return BASE; }\nexport const f = () => request(`${BASE}/x`);",
    "const BASE = '/a';\n{ const BASE = '/b'; }\nexport const f = () => request(`${BASE}/x`);",
    // The client's usual shape, an object of methods: one method's local must not reach the next one.
    "const BASE = '/a';\nexport const xApi = {\n  g: () => { const BASE = '/b'; return BASE; },\n  f: () => request(`${BASE}/x`),\n};",
  ];
  const expected = [['POST /x'], ['GET /x'], ['GET /x'], ['POST /x'], ['GET /a/x'], ['GET /a/x'], ['GET /a/x']];
  clean.forEach((body, k) => {
    assert.deepEqual(said(body), expected[k], body);
    assert.deepEqual(read(body).unresolved, [], body);
  });
});

test('#10237 adversarial: on the real client the review fixes change nothing; every new rule costs no baseline entry', () => {
  const reasonsSeen = new Set();
  let calls = 0;
  for (const { file, src } of clientSources(REPO)) {
    const r = analyzeClientCalls(src, file);
    calls += r.calls.length;
    for (const u of r.unresolved) reasonsSeen.add(u.reason);
  }
  assert.ok(calls >= 4366, `${calls} calls`);
  assert.ok(!reasonsSeen.has('request-not-direct'), 'the client calls request directly everywhere today');
});

test('#10237 adversarial, end to end: an aliased call to a missing route is drift, and changed options fail as unresolved', (t) => {
  const { root, run } = driftTree(t);
  const target = join(root, API_MODULES_DIR_REL, 'publicHandles.js');
  const original = readFileSync(target, 'utf8');
  writeFileAtomic(target, `${original}\nconst client = request;\nexport const probeA = { save: () => client('/public/no-such-route-10237', { method: 'POST' }) };\n`);
  const alias = run();
  assert.equal(alias.code, 1, alias.out);
  assert.match(alias.out, /POST \/api\/public\/no-such-route-10237/);
  writeFileAtomic(target, `${original}\nconst probeOptions = { method: 'GET' };\nprobeOptions.method = 'DELETE';\nexport const probeB = { drop: () => request('/public/handle/x', probeOptions) };\n`);
  const changed = run();
  assert.equal(changed.code, 1, changed.out);
  assert.match(changed.out, /publicHandles\.js:\d+ options-not-inline/);
  writeFileAtomic(target, original);
  assert.equal(run().code, 0);
});
