/**
 * D10424 (#10424): a visual spec whose route handler awaits `route.fetch()` must unroute in a `test.afterEach`.
 * If a test ends while that fetch is in flight, the await throws "route.fetch: Test ended" and fails a passing test,
 * or the next one in the worker (#7247). `page.unrouteAll({ behavior: 'ignoreErrors' })` stops waiting on the handler
 * and drops what it throws. This guard reads every `frontend/tests/visual/*.spec.mjs` and fails one that awaits
 * `route.fetch()` with no afterEach reaching `unrouteAll`, in its own body or in a function of the same file that it
 * calls, or whose reached `unrouteAll` calls do not all pass `{ behavior: 'ignoreErrors' }`. There is no allow-list.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { Parser } from 'acorn';

const DIR = new URL('../tests/visual/', import.meta.url);

function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) for (const child of value) walk(child, visit);
    else if (value && typeof value.type === 'string') walk(value, visit);
  }
}
const isMember = (node, object, property) => node?.type === 'MemberExpression' && !node.computed
  && (object === null || (node.object.type === 'Identifier' && node.object.name === object)) && node.property.name === property;

/** Every `x.unrouteAll(...)` call inside `node`, each with whether it passes `{ behavior: 'ignoreErrors' }`. */
function unrouteCalls(node) {
  const calls = [];
  walk(node, (n) => {
    if (n.type !== 'CallExpression' || !isMember(n.callee, null, 'unrouteAll')) return;
    const options = n.arguments[0];
    calls.push(options?.type === 'ObjectExpression' && options.properties.some((p) => (p.key?.name ?? p.key?.value) === 'behavior' && p.value?.value === 'ignoreErrors'));
  });
  return calls;
}

/** Why `source` breaks the rule, or null. */
export function teardownProblem(source) {
  const ast = Parser.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  let fetches = false;
  const hooks = [];
  const functions = new Map();
  walk(ast, (n) => {
    if (n.type === 'AwaitExpression' && n.argument?.type === 'CallExpression' && isMember(n.argument.callee, null, 'fetch')
      && n.argument.callee.object.type === 'Identifier' && /^route$/i.test(n.argument.callee.object.name)) fetches = true;
    if (n.type === 'CallExpression' && isMember(n.callee, 'test', 'afterEach')) hooks.push(n.arguments.at(-1));
    if (n.type === 'FunctionDeclaration' && n.id) functions.set(n.id.name, n);
  });
  if (!fetches) return null;
  // The unroute calls a hook makes, in its own body and in the same-file functions it calls (transitively).
  const reached = (body, seen = new Set()) => {
    const calls = unrouteCalls(body);
    walk(body, (n) => {
      if (n.type !== 'CallExpression' || n.callee.type !== 'Identifier') return;
      const fn = functions.get(n.callee.name);
      if (fn && !seen.has(fn)) { seen.add(fn); calls.push(...reached(fn.body, seen)); }
    });
    return calls;
  };
  if (!hooks.length) return 'awaits route.fetch() and has no test.afterEach';
  const calls = hooks.flatMap((hook) => reached(hook));
  if (!calls.length) return 'has a test.afterEach that never calls unrouteAll';
  // One unroute that still waits leaves its page's handler able to throw after the test ends.
  if (!calls.every(Boolean)) return "has a test.afterEach whose unrouteAll does not pass { behavior: 'ignoreErrors' }";
  return null;
}

const specs = readdirSync(DIR).filter((name) => name.endsWith('.spec.mjs')).sort();
const read = (name) => readFileSync(new URL(name, DIR), 'utf8');

test('every visual spec that awaits route.fetch() unroutes in an afterEach', () => {
  const fetching = specs.filter((name) => /\broute\.fetch\(/.test(read(name)));
  // The rule must have something to hold: #10424 counted nine such specs on main.
  assert.ok(fetching.length >= 9, `expected at least nine specs awaiting route.fetch(), found ${fetching.length}`);
  assert.deepEqual(specs.map((name) => [name, teardownProblem(read(name))]).filter(([, problem]) => problem), []);
});

/** Drop every top-level `test.afterEach(...)` call, including one that contains braces. */
function withoutAfterEach(source) {
  let out = '';
  let i = 0;
  const mark = 'test.afterEach(';
  while (i < source.length) {
    const at = source.indexOf(mark, i);
    if (at < 0) { out += source.slice(i); break; }
    if (source.slice(source.lastIndexOf('\n', at) + 1, at).trim() !== '') {
      out += source.slice(i, at + mark.length);
      i = at + mark.length;
      continue;
    }
    out += source.slice(i, source.lastIndexOf('\n', at) + 1);
    let depth = 0;
    let j = at + mark.length - 1;
    for (; j < source.length; j++) {
      if (source[j] === '(') depth += 1;
      else if (source[j] === ')' && --depth === 0) { j += 1; break; }
    }
    if (source[j] === ';') j += 1;
    if (source[j] === '\n') j += 1;
    i = j;
  }
  return out;
}

test('the buttons panel spec fails the rule without its afterEach', () => {
  const source = read('pitch_buttons_panel_9789.spec.mjs');
  assert.match(source, /test\.afterEach\(/);
  assert.equal(teardownProblem(source), null);
  // The spec has two afterEach hooks. Both have to go, or the one left still unroutes.
  const stripped = withoutAfterEach(source);
  assert.equal(stripped.includes('test.afterEach'), false);
  assert.equal(teardownProblem(stripped), 'awaits route.fetch() and has no test.afterEach');
});

test('the rule reads the handler, the hook and the unroute options, not words', () => {
  const handler = "test('t', async ({ page }) => { await page.route('**', async (route) => { const r = await route.fetch(); await route.fulfill({ response: r }); }); });\n";
  const cases = [
    ['no fetch, no hook', "test('t', async ({ page }) => { await page.route('**', (r) => r.continue()); });", null],
    ['fetch, no hook', handler, 'awaits route.fetch() and has no test.afterEach'],
    ['a comment is not a teardown', '// test.afterEach page.unrouteAll({ behavior: \'ignoreErrors\' })\n' + handler, 'awaits route.fetch() and has no test.afterEach'],
    ['hook without unroute', "test.afterEach(async ({ page }) => { await page.close(); });\n" + handler, 'has a test.afterEach that never calls unrouteAll'],
    ['unroute that still waits', "test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: 'wait' }); });\n" + handler, "has a test.afterEach whose unrouteAll does not pass { behavior: 'ignoreErrors' }"],
    ['unroute with no options', "test.afterEach(async ({ page }) => { await page.unrouteAll(); });\n" + handler, "has a test.afterEach whose unrouteAll does not pass { behavior: 'ignoreErrors' }"],
    ['one of two unroutes still waits', "async function releaseContext(c) { for (const p of c.pages()) await p.unrouteAll({ behavior: 'wait' }); await c.unrouteAll({ behavior: 'ignoreErrors' }); }\ntest.afterEach(async () => { await releaseContext(x); });\n" + handler, "has a test.afterEach whose unrouteAll does not pass { behavior: 'ignoreErrors' }"],
    ['unroute outside a hook', "async function done(page) { await page.unrouteAll({ behavior: 'ignoreErrors' }); }\n" + handler, 'awaits route.fetch() and has no test.afterEach'],
    ['hook on the page', "test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });\n" + handler, null],
    ['hook through a helper', "async function releaseContext(c) { for (const p of c.pages()) await p.unrouteAll({ behavior: 'ignoreErrors' }); }\ntest.afterEach(async () => { await releaseContext(x); });\n" + handler, null],
  ];
  assert.deepEqual(cases.map(([name, source]) => [name, teardownProblem(source)]), cases.map(([name, , want]) => [name, want]));
});
