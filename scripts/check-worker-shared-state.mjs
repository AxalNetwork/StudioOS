#!/usr/bin/env node
/**
 * D10509 (#10509) — everything in the Worker that outlives one request is listed in
 * `scripts/worker-shared-state-allowlist.json` with what it is keyed by, and a new one fails until it is.
 *
 * WHY. One Worker isolate serves many people. A module-level `let`, a module-level `Map`, a Cache API entry and a
 * Durable Object are all still there for the next request, whoever sends it. State whose key leaves out its owner
 * can hand one person's data to another, and no single-request test shows it.
 *
 * WHAT IS A FINDING, under `cloudflare-worker/src`:
 *   - `let`: a module-scope `let` or `var`.
 *   - `collection`: a module-scope `Map`, `Set`, `WeakMap` or `WeakSet` (or a class's `static` one) that starts
 *     empty, or is written to in its own file. One built from values and never written to there is a constant.
 *   - `cache-api`: `caches.default` or `caches.open(…)`.
 *   - `object-name`: `idFromName(…)`, `getByName(…)` or `getAgentByName(…)`, which choose a Durable Object.
 *
 * HOW ONE IS NAMED. By file, kind and name, never by line, so moving code changes nothing. A cache or object
 * call is named by the function it is in and the text of its key, so a changed key is a new finding to read again.
 *
 * WHAT AN ENTRY SAYS. `keyed_by` is `constant`, `binding` (this deployment's database), `request` (a weak map
 * reached only through one request's own object), or the list of the key's parts. `tenant_data` says whether it
 * holds anything belonging to one user, company or project; if so, `keyed_by` must name an owner or be `request`.
 * `reviewed: false` means nobody has read it yet: its `keyed_by` is `unreviewed`, and the count is printed.
 *
 * WHAT IT DOES NOT SEE: object and array literals used as caches, a collection made by a function call, a constant
 * collection written to from another file, and whether an entry's words are true. A reviewer answers for those.
 * Schema readiness stays with `check-schema-readiness.mjs`.
 *
 *   node scripts/check-worker-shared-state.mjs            check
 *   node scripts/check-worker-shared-state.mjs --write    list new findings as unreviewed and drop stale entries
 *   --src <dir> --allowlist <file>                        read another tree (the test's fixtures)
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Parser } from 'acorn';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const COLLECTIONS = new Set(['Map', 'Set', 'WeakMap', 'WeakSet']);
const WRITES = new Set(['set', 'add', 'delete', 'clear']);
const OBJECT_NAMES = new Set(['idFromName', 'getByName', 'getAgentByName']);
/** The owners a key may name when the state holds somebody's data. */
const OWNER = /\b(user|company|project|tenant)\b/i;
const KEYWORDS = new Set(['constant', 'binding', 'request', 'unreviewed']);

function parse(source) {
  let code = source;
  try { code = stripTypeScriptTypes(source, { mode: 'strip' }); } catch { code = stripTypeScriptTypes(source, { mode: 'transform' }); }
  return { code, ast: Parser.parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true }) };
}

const children = (node) => Object.entries(node).flatMap(([k, v]) => (k === 'loc' ? [] : Array.isArray(v) ? v : [v]))
  .filter((v) => v && typeof v.type === 'string');
const isFunction = (n) => /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(n.type);
const squash = (text) => text.replace(/\s+/g, ' ').trim();
const unwrap = (n) => (n?.type === 'ChainExpression' || n?.type === 'ParenthesizedExpression' ? unwrap(n.expression) : n);
const property = (n) => (n.computed ? (n.property.type === 'Literal' ? String(n.property.value) : null) : n.property.name);

/** Module-scope statements, including those inside a bare block, `if`, `try` or loop at the top of a file. */
function* moduleStatements(body) {
  for (const s of body) {
    if (!s) continue;
    const d = /^Export(Named|Default)Declaration$/.test(s.type) ? s.declaration : s;
    if (!d) continue;
    yield d;
    if (d.type === 'BlockStatement') yield* moduleStatements(d.body);
    if (d.type === 'IfStatement') yield* moduleStatements([d.consequent, d.alternate]);
    if (d.type === 'TryStatement') yield* moduleStatements([d.block, d.handler?.body, d.finalizer]);
  }
}

const boundNames = (p) => !p ? [] : p.type === 'Identifier' ? [p.name]
  : p.type === 'ObjectPattern' ? p.properties.flatMap((x) => boundNames(x.value ?? x.argument))
  : p.type === 'ArrayPattern' ? p.elements.flatMap(boundNames)
  : p.type === 'AssignmentPattern' ? boundNames(p.left) : p.type === 'RestElement' ? boundNames(p.argument) : [];

/** `new Map()` and the like: null when it is not one, else whether it starts empty. */
function collection(init) {
  const n = unwrap(init);
  if (n?.type !== 'NewExpression' || n.callee.type !== 'Identifier' || !COLLECTIONS.has(n.callee.name)) return null;
  const a = n.arguments[0];
  return { empty: !a || (a.type === 'Literal' && a.value === null) || (a.type === 'Identifier' && a.name === 'undefined') || (a.type === 'ArrayExpression' && a.elements.length === 0) };
}

/** Every finding in one source: `{ file, kind, name, line }`. */
export function findingsIn(source, file) {
  const { code, ast } = parse(source);
  const text = (n) => squash(code.slice(n.start, n.end));
  const out = [];
  const constants = new Map(); // collections built from values: a finding only if this file writes to them
  const add = (kind, name, node) => out.push({ file, kind, name, line: node.loc.start.line });

  for (const d of moduleStatements(ast.body)) {
    if (d.type === 'ClassDeclaration') {
      for (const m of d.body.body) {
        if (m.type !== 'PropertyDefinition' || !m.static) continue;
        const c = collection(m.value);
        if (c) add('collection', `${d.id?.name ?? 'default'}.${text(m.key)}`, m);
      }
    }
    if (d.type !== 'VariableDeclaration') continue;
    for (const v of d.declarations) {
      if (d.kind !== 'const') { for (const name of boundNames(v.id)) add('let', name, v); continue; }
      const c = collection(v.init);
      if (!c || v.id.type !== 'Identifier') continue;
      if (c.empty) add('collection', v.id.name, v); else constants.set(v.id.name, v);
    }
  }

  const visit = (node, fn) => {
    let here = fn;
    if (isFunction(node) && node.id) here = node.id.name;
    if (node.type === 'VariableDeclarator' && node.init && isFunction(node.init) && node.id.type === 'Identifier') here = node.id.name;
    if ((node.type === 'MethodDefinition' || node.type === 'Property' || node.type === 'PropertyDefinition') && node.value && isFunction(node.value)) here = text(node.key);
    if (node.type === 'MemberExpression') {
      const object = text(node.object).replace(/^[(\s]+|[)\s]+$/g, '');
      const p = property(node);
      if (/(^|\.)caches$/.test(object) && (p === 'default' || p === 'open')) add('cache-api', `${here}: caches.${p}`, node);
    }
    if (node.type === 'CallExpression') {
      const callee = unwrap(node.callee);
      const called = callee.type === 'MemberExpression' ? property(callee) : callee.type === 'Identifier' ? callee.name : null;
      if (OBJECT_NAMES.has(called)) add('object-name', `${here}: ${called}(${text(node.arguments[called === 'getAgentByName' ? 1 : 0] ?? node)})`, node);
      if (WRITES.has(called) && callee.object?.type === 'Identifier' && constants.has(callee.object.name)) {
        add('collection', callee.object.name, constants.get(callee.object.name));
        constants.delete(callee.object.name);
      }
    }
    // An inline route handler has no name: it is called by its route, `get /rooms/:id`.
    const route = node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && node.arguments[0]?.type === 'Literal' && typeof node.arguments[0].value === 'string'
      ? `${property(node.callee)} ${node.arguments[0].value}` : null;
    for (const c of children(node)) visit(c, route && isFunction(c) && node.arguments.includes(c) ? route : here);
  };
  visit(ast, 'module');
  return out;
}

function sources(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? sources(p) : /\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [p] : [];
  }).sort();
}

export const allFindings = (src) => sources(src).flatMap((p) => findingsIn(readFileSync(p, 'utf8'), relative(src, p).split('\\').join('/')));

const id = (e) => `${e.file} · ${e.kind} · ${e.name}`;

/** What is wrong between the findings and the list, as printable lines. */
export function problems(found, entries) {
  const out = [];
  const listed = new Set();
  for (const e of entries) {
    const at = id(e);
    if (listed.has(at)) out.push(`${at}: listed twice`);
    listed.add(at);
    const parts = Array.isArray(e.keyed_by) ? e.keyed_by : null;
    if (parts ? !parts.length || !parts.every((p) => typeof p === 'string' && p.trim()) : !KEYWORDS.has(e.keyed_by)) {
      out.push(`${at}: keyed_by must be "constant", "binding", "request" or the list of the key's parts`);
      continue;
    }
    if (typeof e.reviewed !== 'boolean') { out.push(`${at}: reviewed must be true or false`); continue; }
    if (!e.reviewed) { if (e.keyed_by !== 'unreviewed') out.push(`${at}: an unreviewed entry says keyed_by "unreviewed"`); continue; }
    if (e.keyed_by === 'unreviewed') out.push(`${at}: a reviewed entry names its key`);
    if (typeof e.reason !== 'string' || !e.reason.trim()) out.push(`${at}: a reviewed entry gives its reason`);
    if (typeof e.tenant_data !== 'boolean') out.push(`${at}: a reviewed entry says whether it holds tenant_data`);
    if (e.tenant_data === true && e.keyed_by !== 'request' && !parts?.some((p) => OWNER.test(p))) out.push(`${at}: it holds tenant data, so keyed_by must name the user, company, project or tenant`);
  }
  const live = new Set(found.map(id));
  for (const f of found) if (!listed.has(id(f))) out.push(`${f.file}:${f.line}  ${f.kind} \`${f.name}\` outlives a request and is not listed`);
  for (const at of listed) if (!live.has(at)) out.push(`${at}: listed, but no longer in the code`);
  return [...new Set(out)];
}

/** The list for these findings: what was written is kept, a new one is unreviewed, a stale one goes. */
export function refreshed(found, entries) {
  const old = new Map(entries.map((e) => [id(e), e]));
  const seen = new Map(found.map((f) => [id(f), f]));
  return [...seen].sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([at, f]) => old.get(at) ?? { file: f.file, kind: f.kind, name: f.name, keyed_by: 'unreviewed', reviewed: false });
}

export const listText = (entries) => `[\n${entries.map((e) => `  ${JSON.stringify(e)}`).join(',\n')}\n]\n`;

function main(argv) {
  const option = (name, fallback) => (argv.includes(name) ? resolve(argv[argv.indexOf(name) + 1]) : fallback);
  const src = option('--src', join(ROOT, 'cloudflare-worker/src'));
  const file = option('--allowlist', join(ROOT, 'scripts/worker-shared-state-allowlist.json'));
  const found = allFindings(src);
  let entries = [];
  try { entries = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT' || !argv.includes('--write')) throw e; }
  if (argv.includes('--write')) { entries = refreshed(found, entries); writeFileSync(file, listText(entries)); }
  const wrong = problems(found, entries);
  const unread = entries.filter((e) => e.reviewed === false).length;
  if (wrong.length) {
    console.error(`✖ check-worker-shared-state: ${wrong.length} problem(s)\n${wrong.map((w) => `  - ${w}`).join('\n')}\n`
      + '  Key it by its owner, then list it: node scripts/check-worker-shared-state.mjs --write, and fill in the entry.\n'
      + '  See documentation/architecture/GOTCHAS.md § State that outlives a request.');
    return 1;
  }
  console.log(`✓ check-worker-shared-state: ${entries.length} pieces of shared state listed; ${entries.length - unread} reviewed, ${unread} not yet.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
