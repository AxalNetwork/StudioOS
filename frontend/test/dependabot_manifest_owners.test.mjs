/**
 * D10420 (#10420, for D10391): every dependency manifest the repository tracks is updated by exactly one entry of
 * `.github/dependabot.yml`, and a bump that needs its own review never rides in a catch-all group.
 *
 *   node --test frontend/test/dependabot_manifest_owners.test.mjs
 *
 * How Dependabot reads a directory, as this test models it:
 *   · an entry reads the manifests in its `directory`, or in each of its `directories` (`*` is one path segment);
 *   · a pip entry also reads the requirements files one folder below (`shared_file_fetcher.rb`, `req_files_for_dir`);
 *   · `exclude-paths` globs are relative to the entry's directory;
 *   · a dependency joins the first group whose patterns match it and whose exclude-patterns do not.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';
import { parse } from 'yaml';

const ROOT = new URL('../../', import.meta.url).pathname;
const CONFIG = parse(readFileSync(`${ROOT}.github/dependabot.yml`, 'utf8'));
const TRACKED = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(Boolean);

/** Manifests nobody updates on purpose, each with the reason. Empty: every one has an owner today. */
const EXCLUDED = new Map([]);
/** Exactly pinned SDKs whose bump needs an adoption review (D10391). */
const REVIEWED_ALONE = [{ ecosystem: 'npm', dir: '/cloudflare-worker', name: 'agents' }];
/** Browser tooling: the packages of one manifest that move together, apart from routine patches. */
const BROWSER = [
  { ecosystem: 'npm', dir: '/', names: ['@playwright/test'] },
  { ecosystem: 'npm', dir: '/frontend', names: ['@playwright/test', '@axe-core/playwright'] },
  { ecosystem: 'npm', dir: '/meeting-bot', names: ['playwright'] },
];

const norm = (d) => `/${String(d).replace(/^\/+|\/+$/g, '')}`;
/** `**` crosses folders, `*` does not. */
function glob(pattern, text) {
  if (!pattern) return !text;
  if (pattern.startsWith('**')) return glob(pattern.slice(2), text) || (!!text && glob(pattern, text.slice(1)));
  if (pattern[0] === '*') return glob(pattern.slice(1), text) || (!!text && text[0] !== '/' && glob(pattern, text.slice(1)));
  return !!text && pattern[0] === text[0] && glob(pattern.slice(1), text.slice(1));
}
/** A dependency pattern's `*` matches any text, a scope's slash included. */
const named = (pattern, name) => glob(pattern.replaceAll('*', '**'), name);
const dirsOf = (u) => [...(u.directories || []), ...(u.directory ? [u.directory] : [])].map(norm);

const isRequirements = (f) => /^(requirements.*|.*-requirements)\.txt$/.test(posix.basename(f));
export function manifestsIn(files) {
  return files.filter((f) => ['package.json', 'bun.lock', 'pyproject.toml', 'Dockerfile'].includes(posix.basename(f)) || isRequirements(f));
}
/** The ecosystems that could update a file. A package.json beside a bun.lock is Bun's, and npm's too if an npm entry reaches it. */
function ecosystemsOf(file, files) {
  const base = posix.basename(file);
  if (base === 'Dockerfile') return ['docker'];
  if (base === 'bun.lock') return ['bun'];
  if (base === 'package.json') return files.includes(posix.join(posix.dirname(file), 'bun.lock')) ? ['bun', 'npm'] : ['npm'];
  return ['pip'];
}
const label = (u) => `${u['package-ecosystem']} ${dirsOf(u).join(', ')}`;
export function ownersOf(file, config, files) {
  const dir = norm(posix.dirname(file) === '.' ? '' : posix.dirname(file));
  const ecosystems = ecosystemsOf(file, files);
  return config.updates.filter((u) => ecosystems.includes(u['package-ecosystem']) && dirsOf(u).some((d) => {
    const reached = glob(d, dir) || (u['package-ecosystem'] === 'pip' && isRequirements(file) && dir !== '/' && glob(d, norm(posix.dirname(dir))));
    const rel = posix.relative(d, `/${file}`);
    return reached && !(u['exclude-paths'] || []).some((x) => glob(x, rel));
  })).map(label);
}
/** The first group a dependency joins, by name, or null when it gets a pull request of its own. */
export function groupOf(entry, name) {
  for (const [group, g] of Object.entries(entry.groups || {})) {
    if ((g.patterns || ['*']).some((p) => named(p, name)) && !(g['exclude-patterns'] || []).some((p) => named(p, name))) return group;
  }
  return null;
}
const entryFor = (ecosystem, dir) => CONFIG.updates.find((u) => u['package-ecosystem'] === ecosystem && dirsOf(u).includes(dir));
const catchAll = (entry, group) => (entry.groups[group].patterns || ['*']).includes('*');

test('the file reads as a version 2 config, and each entry names an ecosystem and a place', () => {
  assert.equal(CONFIG.version, 2);
  for (const u of CONFIG.updates) assert.ok(u['package-ecosystem'] && dirsOf(u).length && u.schedule?.interval, label(u));
});

// Mutation checked: the /scripts/security entry deleted, /frontend added to a second entry, and the root pip entry's
// exclude-paths removed each fail here, naming the manifest.
test('every tracked manifest has exactly one entry that updates it', (t) => {
  const manifests = manifestsIn(TRACKED);
  for (const f of ['package.json', 'pyproject.toml', 'requirements.txt', 'scripts/security/pip-audit-requirements.txt', 'agent-compute/requirements.txt', 'meeting-bot/Dockerfile']) assert.ok(manifests.includes(f), `the walk finds ${f}`);
  const wrong = [];
  for (const f of manifests) {
    const owners = ownersOf(f, CONFIG, TRACKED);
    t.diagnostic(`${f} -> ${EXCLUDED.has(f) ? `excluded: ${EXCLUDED.get(f)}` : owners.join(' AND ') || 'no entry'}`);
    if (EXCLUDED.has(f) ? owners.length : owners.length !== 1) wrong.push(`${f}: ${owners.length ? `${owners.length} entries (${owners.join('; ')})` : 'no entry'}`);
  }
  assert.deepEqual(wrong, []);
  for (const f of EXCLUDED.keys()) assert.ok(manifests.includes(f), `${f} is excluded but no longer tracked`);
});

test('the reach is modelled as Dependabot reads it: pip one folder down, others not, excluded paths out', () => {
  const pip = (extra = {}) => ({ updates: [{ 'package-ecosystem': 'pip', directory: '/', ...extra }] });
  assert.equal(ownersOf('requirements.txt', pip(), []).length, 1);
  assert.equal(ownersOf('a/requirements.txt', pip(), []).length, 1);
  assert.equal(ownersOf('a/b/requirements.txt', pip(), []).length, 0);
  assert.equal(ownersOf('a/requirements.txt', pip({ 'exclude-paths': ['a/**'] }), []).length, 0);
  assert.equal(ownersOf('a/requirements.txt', pip({ 'exclude-paths': ['b/**'] }), []).length, 1);
  assert.equal(ownersOf('a/pyproject.toml', pip(), []).length, 0);
  const npm = { updates: [{ 'package-ecosystem': 'npm', directory: '/' }, { 'package-ecosystem': 'bun', directories: ['/t/*'] }] };
  assert.equal(ownersOf('a/package.json', npm, []).length, 0);
  assert.equal(ownersOf('t/One Two/package.json', npm, ['t/One Two/bun.lock']).length, 1);
  assert.equal(ownersOf('t/a/b/package.json', npm, ['t/a/b/bun.lock']).length, 0);
});

// Mutation checked: `agents` taken out of runtime's exclude-patterns with its own group removed fails here.
test('a compatibility-pinned SDK is alone in its group, never in a catch-all', () => {
  for (const { ecosystem, dir, name } of REVIEWED_ALONE) {
    const manifest = JSON.parse(readFileSync(`${ROOT}${dir}/package.json`, 'utf8'));
    assert.match({ ...manifest.dependencies, ...manifest.devDependencies }[name] ?? '', /^\d/, `${name} is still pinned exactly`);
    const entry = entryFor(ecosystem, dir);
    for (const [group, g] of Object.entries(entry.groups)) {
      if ((g.patterns || ['*']).includes('*')) assert.ok((g['exclude-patterns'] || []).some((p) => named(p, name)), `${dir}: ${name} is not excluded from ${group}`);
    }
    const group = groupOf(entry, name);
    assert.ok(group && !catchAll(entry, group), `${dir}: ${name} is in ${group}`);
    assert.deepEqual(entry.groups[group].patterns, [name]);
  }
});

test('browser tooling moves together, apart from routine patches', () => {
  for (const { ecosystem, dir, names } of BROWSER) {
    const manifest = JSON.parse(readFileSync(`${ROOT}${dir}/package.json`, 'utf8'));
    const all = { ...manifest.dependencies, ...manifest.devDependencies };
    for (const n of names) assert.ok(all[n], `${dir} still uses ${n}`);
    const entry = entryFor(ecosystem, dir);
    const groups = new Set(names.map((n) => groupOf(entry, n)));
    assert.equal(groups.size, 1, `${dir}: ${names.join(' and ')} share a group`);
    const [group] = groups;
    assert.ok(group && !catchAll(entry, group), `${dir}: ${names[0]} is in ${group}`);
    assert.deepEqual([...entry.groups[group].patterns].sort(), [...names].sort());
  }
});

test('no group is shadowed: each named pattern reaches its own group', () => {
  let checked = 0;
  for (const u of CONFIG.updates) for (const [group, g] of Object.entries(u.groups || {})) for (const p of g.patterns || []) {
    if (p === '*') continue;
    checked += 1;
    assert.equal(groupOf(u, p.replaceAll('*', 'x')), group, `${label(u)}: ${p} is taken by an earlier group`);
  }
  assert.ok(checked >= 10);
});
