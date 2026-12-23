#!/usr/bin/env node
/**
 * D10507 (#10507): the connector isolation inventory. Every integration module
 * has a row in connector-inventory-ledger.json saying whose data it acts for,
 * where its stored credential is decrypted, what permission check runs when it
 * is invoked, which hosts it calls and what audit row it writes.
 *
 *   node scripts/build-connector-inventory.mjs             prints the inventory as a table
 *   node scripts/build-connector-inventory.mjs --check     the guard (in `npm run test:guards`)
 *   node scripts/build-connector-inventory.mjs --relocate  moves cited lines after an edit above them;
 *                                                          prints what it cannot place, and marks nothing reviewed
 *
 * WHICH MODULES. Everything under integrations/providers/; every feed, OAuth
 * and MCP module directly under integrations/; and any other module there that
 * decrypts a credential, sends a request, looks up a provider or imports one.
 *
 * A ROW is one of:
 *   { "status": "unreviewed" }                     nobody has confirmed it. It says nothing else, on purpose:
 *                                                  this file is public, and a finding goes to the owner through
 *                                                  the private route in SECURITY.md.
 *   { "status": "reviewed", "handles": "nothing" } data or pure functions. --check proves it: nothing asynchronous,
 *                                                  no environment, no request, no provider host.
 *   { "status": "reviewed", scope, credential, check, hosts, links, audit }
 *                                                  each citation is { file, line, call, in }: the line holds that
 *                                                  call, in that function or route.
 *
 * It reads the syntax tree, never the text, so a comment satisfies nothing.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Parser } from 'acorn';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = 'cloudflare-worker/src';
const DIR = `${SRC}/integrations`;
const LEDGER = 'scripts/connector-inventory-ledger.json';

export const SCOPES = ['user', 'company', 'project'];
/** The decrypt functions: secrets.ts's exports, and the cipher it is built on. */
export const DECRYPTS = ['decryptCredentials', 'decryptWebhookSecret', 'decryptChannelCredentials', 'decryptColumn'];
/** What sends a request. `providerFetch` is the shared bounded one. */
const REQUESTS = ['fetch', 'providerFetch'];
const FIELDS = ['status', 'scope', 'credential', 'check', 'hosts', 'links', 'audit'];
/** A host the member supplies when they add a server, checked at run time by customMcp.ts. */
export const MEMBER_SUPPLIED = 'member-supplied';

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (
  e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.ts') && !e.name.endsWith('.d.ts') ? [join(dir, e.name)] : []));

const nameOf = (n) => (n?.type === 'Identifier' ? n.name : n?.type === 'Literal' ? String(n.value) : null);
const VERBS = ['get', 'post', 'put', 'patch', 'delete', 'use', 'all'];
const HOLDS_CODE = ['ArrowFunctionExpression', 'FunctionExpression', 'ObjectExpression', 'ClassExpression'];

/** What `n` names, for the functions and routes around a call: `impl.sync`, `post /:uid/sync`. */
function named(n) {
  if (n.type === 'FunctionDeclaration' || n.type === 'ClassDeclaration') return nameOf(n.id);
  if (n.type === 'MethodDefinition') return nameOf(n.key);
  if (n.type === 'Property' && HOLDS_CODE.includes(n.value?.type)) return nameOf(n.key);
  if (n.type === 'VariableDeclarator' && HOLDS_CODE.includes(n.init?.type)) return nameOf(n.id);
  if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && VERBS.includes(n.callee.property.name)
    && n.arguments.length > 1 && typeof n.arguments[0].value === 'string') return `${n.callee.property.name} ${n.arguments[0].value}`;
  return null;
}

/**
 * Every call and string of one file, each with its line and what encloses it,
 * and whether the file is pure: nothing asynchronous, no environment, no fetch.
 * Node strips the types to spaces, so every line stays where it was.
 */
export function readSource(text) {
  const tree = Parser.parse(stripTypeScriptTypes(text), { ecmaVersion: 'latest', sourceType: 'module', locations: true });
  const calls = [], strings = [], imports = [];
  let pure = true;
  const visit = (n, names) => {
    const within = names.join('.') || '(module)';
    if (n.type === 'CallExpression') {
      const at = n.callee.type === 'MemberExpression' ? n.callee.property : n.callee;
      if (at.type === 'Identifier') calls.push({ call: `${at.name}(`, line: at.loc.start.line, in: within });
    } else if (n.type === 'TemplateElement' || (n.type === 'Literal' && typeof n.value === 'string')) {
      const raw = n.type === 'TemplateElement' ? n.value.raw : n.value;
      raw.split(n.type === 'TemplateElement' ? '\n' : /$^/).forEach((t, i) => strings.push({ text: t, line: n.loc.start.line + i, in: within }));
    }
    if (n.type === 'ImportDeclaration') imports.push(n.source.value);
    if (n.type === 'AwaitExpression' || n.async === true || (n.type === 'Identifier' && ['env', 'fetch', 'fetcher', 'Promise'].includes(n.name))) pure = false;
    const name = named(n);
    const inner = name ? [...names, name] : names;
    for (const v of Object.values(n)) {
      for (const child of Array.isArray(v) ? v : [v]) if (child && typeof child.type === 'string') visit(child, inner);
    }
  };
  visit(tree, []);
  return { calls, strings, imports, pure };
}

export function reader(root) {
  const seen = new Map();
  return (path) => {
    if (!seen.has(path)) seen.set(path, existsSync(join(root, path)) ? readSource(readFileSync(join(root, path), 'utf8')) : null);
    return seen.get(path);
  };
}

const callsAny = (s, names) => s.calls.some((c) => names.includes(c.call.slice(0, -1)));
const NAMED = /(Feeds|oauth|OAuth)\.ts$|mcp/i;

/** The modules that need a row, relative to integrations/. */
export function connectorModules(root = ROOT, read = reader(root)) {
  const base = join(root, DIR);
  return walk(base).map((p) => relative(base, p).split('\\').join('/')).filter((m) => {
    if (m.startsWith('providers/')) return true;
    if (m === 'secrets.ts' || m.includes('/')) return false;
    if (NAMED.test(m)) return true;
    const source = read(`${DIR}/${m}`);
    return callsAny(source, [...DECRYPTS, ...REQUESTS, 'getProviderImpl']) || source.imports.some((i) => i.startsWith('./providers/'));
  }).sort();
}

/** The places in `source` that hold what a citation cites: a call, or the words of a SQL statement. */
function places(source, call) {
  return call.endsWith('(') ? source.calls.filter((c) => c.call === call) : source.strings.filter((s) => s.text.includes(call));
}

const hostsIn = (source) => new Set(source.strings.flatMap((s) => [...s.text.matchAll(/https:\/\/([a-z0-9][a-z0-9.-]*\.[a-z]{2,})(?=[/'"`?:$]|$)/gi)].map((m) => m[1].toLowerCase())));
const PUBLIC_HOST = /^(\*\.)?([a-z0-9-]+\.)+[a-z]{2,}$/;
const OWN_HOST = /(^|\.)axal\.vc$|\.workers\.dev$|\.(internal|local|localhost|test|example)$|^example\.com$/;

/** Everything wrong with the ledger; empty when it is sound. */
export function inventoryProblems(rows, root = ROOT) {
  const read = reader(root);
  const modules = connectorModules(root, read);
  const problems = [];
  for (const m of modules) if (!rows[m]) problems.push(`${m}: no ledger row. Review it and add one, or add { "status": "unreviewed" }.`);
  const cited = (m, field, list) => {
    if (!Array.isArray(list) || !list.length) { problems.push(`${m}: ${field} needs at least one citation, or the row is unreviewed.`); return; }
    for (const c of list) {
      const where = `${m}: ${field} ${c?.file}:${c?.line}`;
      const source = typeof c?.file === 'string' && !c.file.includes('..') ? read(`${SRC}/${c.file}`) : null;
      if (!source) { problems.push(`${where} names a file that does not exist.`); continue; }
      const fn = typeof c.call === 'string' && /^[A-Za-z_$][\w$]*\($/.test(c.call);
      // A check made in SQL is cited by its condition, an audit row by its insert.
      const sql = typeof c.call === 'string' && ({ check: /\w+ = \?/, audit: /^INSERT INTO \w+$/ })[field]?.test(c.call);
      if (field === 'credential' ? !(fn && DECRYPTS.includes(c.call.slice(0, -1))) : !fn && !sql) {
        problems.push(`${where} cites ${JSON.stringify(c.call)}, which is not ${field === 'credential' ? 'a decrypt call' : 'a call'}.`); continue;
      }
      if (!places(source, c.call).some((p) => p.line === c.line && p.in === c.in)) {
        problems.push(`${where} does not hold ${c.call} in ${c.in}. If only lines moved, run node scripts/build-connector-inventory.mjs --relocate; if the call changed, review the module again.`);
      }
    }
  };
  for (const [m, r] of Object.entries(rows)) {
    if (!modules.includes(m)) { problems.push(`${m}: the ledger names a module that no longer exists or needs no row. Remove it.`); continue; }
    const keys = Object.keys(r);
    if (r.status === 'unreviewed') {
      if (keys.length !== 1) problems.push(`${m}: an unreviewed row says nothing but its status. Report what is missing privately (SECURITY.md).`);
      continue;
    }
    if (r.status !== 'reviewed') { problems.push(`${m}: status must be reviewed or unreviewed.`); continue; }
    const source = read(`${DIR}/${m}`);
    if ('handles' in r) {
      if (r.handles !== 'nothing' || keys.length !== 2) problems.push(`${m}: handles is "nothing" and stands alone with the status.`);
      if (!source.pure || callsAny(source, ['registerProvider', 'prepare'])) problems.push(`${m}: the ledger says it handles nothing, but it is asynchronous, reads the environment or registers a provider.`);
      for (const h of hostsIn(source)) if (!OWN_HOST.test(h)) problems.push(`${m}: the ledger says it handles nothing, but it names ${h}. Give it a full row.`);
      continue;
    }
    for (const k of keys) if (!FIELDS.includes(k)) problems.push(`${m}: unknown field ${k}.`);
    if (!SCOPES.includes(r.scope)) problems.push(`${m}: scope must be one of ${SCOPES.join(', ')}.`);
    const own = source.calls.filter((c) => DECRYPTS.includes(c.call.slice(0, -1)));
    if (r.credential === 'none') {
      if (own.length) problems.push(`${m}: the ledger says it holds no credential, but it decrypts one.`);
    } else {
      cited(m, 'credential', r.credential);
      for (const c of own) {
        if (!(Array.isArray(r.credential) && r.credential.some((x) => x.file === `integrations/${m}` && x.line === c.line))) {
          problems.push(`${m}: decrypts a credential at line ${c.line}, in ${c.in}, that the row does not cite.`);
        }
      }
    }
    cited(m, 'check', r.check);
    cited(m, 'audit', r.audit);
    const hosts = Array.isArray(r.hosts) ? r.hosts : null, links = Array.isArray(r.links) ? r.links : null;
    if (!hosts || !links) { problems.push(`${m}: hosts and links are lists; either may be empty.`); continue; }
    for (const h of [...hosts, ...links]) {
      if (h !== MEMBER_SUPPLIED && (!PUBLIC_HOST.test(h) || OWN_HOST.test(h))) problems.push(`${m}: ${h} is not a provider's public host.`);
    }
    for (const h of hostsIn(source)) {
      if (!OWN_HOST.test(h) && !hosts.includes(h) && !links.includes(h)) problems.push(`${m}: names ${h}, which is in neither hosts nor links.`);
    }
  }
  return problems;
}

/** Give every citation the line and enclosing name it has now. Returns what could not be placed. */
export function relocate(rows, root = ROOT) {
  const read = reader(root);
  const lost = [];
  let moved = 0;
  for (const [m, r] of Object.entries(rows)) {
    for (const field of ['credential', 'check', 'audit']) {
      if (!Array.isArray(r[field])) continue;
      const taken = new Set();
      for (const c of r[field]) {
        const source = read(`${SRC}/${c.file}`);
        const here = source ? places(source, c.call) : [];
        const same = c.in === undefined ? here.filter((p) => p.line === c.line) : here.filter((p) => p.in === c.in);
        const free = same.filter((p) => !taken.has(`${c.file}:${p.line}:${c.call}`));
        const best = free.sort((a, b) => Math.abs(a.line - c.line) - Math.abs(b.line - c.line))[0];
        if (!best) { lost.push(`${m}: ${field} ${c.call} in ${c.in ?? '?'} (${c.file}:${c.line})`); continue; }
        taken.add(`${c.file}:${best.line}:${c.call}`);
        if (best.line !== c.line || best.in !== c.in) moved += 1;
        c.line = best.line; c.in = best.in;
      }
    }
  }
  return { moved, lost };
}

const readLedger = (root) => JSON.parse(readFileSync(join(root, LEDGER), 'utf8'));

function main() {
  const at = process.argv.indexOf('--root');
  const root = at > 0 ? process.argv[at + 1] : ROOT;
  const ledger = readLedger(root);
  if (process.argv.includes('--relocate')) {
    const { moved, lost } = relocate(ledger.modules, root);
    writeFileSync(join(root, LEDGER), `${JSON.stringify(ledger, null, 1)}\n`);
    console.log(`connector inventory: ${moved} citation${moved === 1 ? '' : 's'} moved.`);
    for (const l of lost) console.error(`  - not found, review again: ${l}`);
    process.exit(lost.length ? 1 : 0);
  }
  if (process.argv.includes('--check')) {
    const problems = inventoryProblems(ledger.modules, root);
    if (problems.length) {
      console.error(`✖ connector inventory (#10507): ${problems.length} problem${problems.length === 1 ? '' : 's'}`);
      for (const p of problems) console.error(`  - ${p}`);
      process.exit(1);
    }
    const rows = Object.values(ledger.modules);
    const n = (s) => rows.filter((r) => r.status === s).length;
    console.log(`✓ connector inventory: ${rows.length} modules, ${n('reviewed')} reviewed (${rows.filter((r) => r.handles).length} handle nothing), ${n('unreviewed')} unreviewed.`);
    return;
  }
  const cite = (l) => (Array.isArray(l) ? l.map((c) => `${c.file}:${c.line}`).join('<br>') : l ?? '');
  console.log('| Module | Status | Scope | Credential | Check | Hosts | Audit |\n| --- | --- | --- | --- | --- | --- | --- |');
  for (const [m, r] of Object.entries(ledger.modules)) {
    console.log(`| ${m} | ${r.status} | ${r.handles ? 'handles nothing' : r.scope ?? ''} | ${cite(r.credential)} | ${cite(r.check)} | ${(r.hosts ?? []).join(', ')} | ${cite(r.audit)} |`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
