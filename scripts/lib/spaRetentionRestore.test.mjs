// D10484 (#10484): the retention restore order, its verification, the durable write, and the summary, against fake sources.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SOURCES, assetRefs, fileProblem, isSpaHtml, rebuildFromHosts, restoreRetention, retentionSummary, saveDurable, verifyTree,
} from './spaRetentionRestore.mjs';
import { planAssetRetention } from './assetRetention.mjs';
import { main, r2Store } from '../restore-spa-retention.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHELL = '<!doctype html><html><head><script type="module" src="/assets/index-NEWHASH1.js"></script></head><body><div id="root"></div></body></html>';
const PREV_SHELL = '<!doctype html><html><head><script type="module" crossorigin src="/assets/index-PREVHSH1.js"></script></head><body><div id="root"></div></body></html>';

// The previous generation: an entry whose lazy import (via __vite__mapDeps) must still resolve after a deploy.
const PREV = new Map([
  ['index-PREVHSH1.js', 'const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["assets/Lazy-PREVLAZY.js","assets/index-PREVCSS1.css"])))=>i.map(i=>d[i]);import"./vendor-PREVVND1.js";const L=()=>import("./Lazy-PREVLAZY.js");'],
  ['Lazy-PREVLAZY.js', 'export default function Lazy(){return 1}'],
  ['vendor-PREVVND1.js', 'export const v=1;'],
  ['index-PREVCSS1.css', 'body{background:url(/assets/logo-PREVLOGO.svg)}'],
  ['logo-PREVLOGO.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>'],
]);
const OLDER = new Map([['index-OLDERHS1.js', 'export const o=1;']]);
const LEDGER = {
  version: 2,
  builds: [
    { ts: '2026-12-14T10:00:00Z', deployedAt: '2026-12-14T10:05:00Z', files: [...PREV.keys()] },
    { ts: '2026-12-13T10:00:00Z', deployedAt: '2026-12-13T10:05:00Z', files: [...OLDER.keys()] },
  ],
};
const STORE_FILES = new Map([...PREV, ...OLDER]);
const NOW = '2026-12-15T10:00:00Z';
const fakeStore = (copy) => ({ calls: 0, async read() { this.calls += 1; return typeof copy === 'function' ? copy() : copy; } });
const TYPES = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml' };
const fakeHosts = (files, { html = PREV_SHELL, override = {} } = {}) => ({
  async html() { return html; },
  async fetchAsset(p) {
    const name = p.replace('/assets/', '');
    if (override[name]) return override[name];
    if (!files.has(name)) return { status: 200, contentType: 'text/html; charset=utf-8', body: SHELL };
    return { status: 200, contentType: TYPES[name.split('.').pop()], body: files.get(name) };
  },
});

test('a cache miss restores from the durable store, and the build still keeps the previous generation', async () => {
  const store = fakeStore({ ledger: LEDGER, files: STORE_FILES });
  const r = await restoreRetention({ cache: { hit: false, ledger: null, files: new Map() }, store, hosts: null });
  assert.equal(r.source, 'restored');
  assert.equal(r.via, 'store');
  assert.equal(store.calls, 1);
  assert.deepEqual([...r.files.keys()].sort(), [...STORE_FILES.keys()].sort());
  assert.deepEqual(r.unresolved, []);
  // What build-frontend.mjs then plans: the previous generation must be kept.
  const plan = planAssetRetention({
    prevFiles: [...r.files.keys()], ledgerBuilds: r.ledger.builds, newFiles: ['index-NEWHASH1.js'],
    now: NOW, restoredFromDeploy: true,
  });
  const keep = new Set(plan.keep);
  for (const f of PREV.keys()) assert.ok(keep.has(f), `${f} must stay after the deploy`);
  assert.ok(plan.nextLedger.builds.length >= 2, 'the previous generation is still in the ledger');
  assert.deepEqual(plan.missing, []);
});

test('a miss must not yield an empty previous generation while the store holds one', async () => {
  const r = await restoreRetention({ cache: { hit: false }, store: fakeStore({ ledger: LEDGER, files: STORE_FILES }) });
  assert.notEqual(r.source, 'absent');
  assert.ok(r.ledger.builds[0].files.length > 0);
  const plan = planAssetRetention({ prevFiles: [...r.files.keys()], ledgerBuilds: r.ledger.builds, newFiles: ['index-NEWHASH1.js'], now: NOW, restoredFromDeploy: true });
  assert.ok(plan.keep.includes('index-PREVHSH1.js'));
});

test('a cache hit wins and the store is not read', async () => {
  const store = fakeStore({ ledger: LEDGER, files: STORE_FILES });
  const r = await restoreRetention({ cache: { hit: true, ledger: LEDGER, files: STORE_FILES }, store });
  assert.equal(r.via, 'cache');
  assert.equal(store.calls, 0);
});

test('an old lazy import still resolves after the restore', async () => {
  const r = await restoreRetention({ cache: { hit: false }, store: fakeStore({ ledger: LEDGER, files: STORE_FILES }) });
  const entry = String(r.files.get('index-PREVHSH1.js'));
  for (const ref of assetRefs(entry)) assert.ok(r.files.has(ref), `${ref} must resolve`);
  assert.deepEqual(assetRefs(entry).sort(), ['Lazy-PREVLAZY.js', 'index-PREVCSS1.css', 'vendor-PREVVND1.js']);
  // A store copy missing the lazy chunk says so.
  const partial = new Map(STORE_FILES); partial.delete('Lazy-PREVLAZY.js');
  const p = await restoreRetention({ cache: { hit: false }, store: fakeStore({ ledger: LEDGER, files: partial }) });
  assert.ok(p.rejected.some((x) => x.name === 'Lazy-PREVLAZY.js' && x.problem === 'missing'));
  assert.deepEqual(p.unresolved, ['Lazy-PREVLAZY.js']);
  assert.match(retentionSummary(p), /1 referenced file\(s\) not restored \(Lazy-PREVLAZY\.js\)/);
});

test('a missing previous manifest is absent, and named', async () => {
  const r = await restoreRetention({ cache: { hit: false }, store: fakeStore({ ledger: null, files: STORE_FILES }), hosts: null });
  assert.equal(r.source, 'absent');
  assert.ok(r.tried.includes('store: no previous manifest'));
  assert.match(retentionSummary(r), /^Retention source \(D10484\): absent\..*store: no previous manifest/);
});

test('an unconfigured store and hosts are absent, and each is named', async () => {
  const r = await restoreRetention({ cache: { hit: false } });
  assert.equal(r.source, 'absent');
  assert.deepEqual(r.tried, ['cache: miss', 'store: not configured', 'hosts: not configured']);
  const thrown = await restoreRetention({ cache: { hit: false }, store: { read: async () => { throw new Error('403 Forbidden'); } } });
  assert.match(thrown.tried[1], /^store: unreadable \(403 Forbidden\)/);
});

test('HTML returned for a JavaScript path is rejected on content type and on body, and never seeded', async () => {
  // Content type: text/html for a .js name.
  assert.equal(fileProblem({ name: 'Lazy-PREVLAZY.js', body: SHELL, contentType: 'text/html', fetched: true }), 'content type text/html for .js');
  // Body: the shell, even with a JavaScript content type (a misconfigured fallback).
  assert.equal(fileProblem({ name: 'Lazy-PREVLAZY.js', body: SHELL, contentType: 'text/javascript', fetched: true }), 'the SPA HTML fallback, not the asset');
  // The same for a cached or stored copy, which has no content type.
  assert.equal(fileProblem({ name: 'Lazy-PREVLAZY.js', body: Buffer.from(SHELL) }), 'the SPA HTML fallback, not the asset');
  // In a rebuild, the fallback for the lazy chunk is never seeded.
  const live = new Map(PREV); live.delete('Lazy-PREVLAZY.js');
  const r = await restoreRetention({ cache: { hit: false }, hosts: fakeHosts(live), now: NOW });
  assert.equal(r.source, 'rebuilt');
  assert.ok(!r.files.has('Lazy-PREVLAZY.js'));
  assert.ok(!r.ledger.builds[0].files.includes('Lazy-PREVLAZY.js'));
  assert.deepEqual(r.rejected, [{ name: 'Lazy-PREVLAZY.js', problem: 'content type text/html; charset=utf-8 for .js' }]);
  // In a stored tree, the fallback body is dropped from the ledger too.
  const bad = new Map(STORE_FILES); bad.set('Lazy-PREVLAZY.js', SHELL);
  const s = await restoreRetention({ cache: { hit: false }, store: fakeStore({ ledger: LEDGER, files: bad }) });
  assert.ok(!s.files.has('Lazy-PREVLAZY.js') && !s.ledger.builds[0].files.includes('Lazy-PREVLAZY.js'));
});

test('the live rebuild walks the module graph from index.html and verifies every file', async () => {
  const r = await rebuildFromHosts({ html: PREV_SHELL, fetchAsset: fakeHosts(PREV).fetchAsset, now: NOW });
  assert.equal(r.ok, true);
  assert.deepEqual([...r.files.keys()].sort(), [...PREV.keys()].sort());
  assert.deepEqual(r.ledger.builds, [{ ts: NOW, files: [...PREV.keys()].sort(), deployedAt: null, legacy: true, firstSeenAt: NOW }]);
  assert.equal((await rebuildFromHosts({ html: null, fetchAsset: async () => null })).ok, false);
  assert.equal((await rebuildFromHosts({ html: '<!doctype html><p>no entry</p>', fetchAsset: async () => null })).reason, 'the live index.html names no entry module');
  assert.equal((await rebuildFromHosts({ html: PREV_SHELL, fetchAsset: fakeHosts(PREV).fetchAsset, maxFiles: 2 })).ok, false);
});

test('order: a cache that fails verification falls through to the store, then the hosts', async () => {
  const broken = { hit: true, ledger: { builds: [] }, files: new Map() };
  const viaStore = await restoreRetention({ cache: broken, store: fakeStore({ ledger: LEDGER, files: STORE_FILES }), hosts: fakeHosts(PREV) });
  assert.equal(viaStore.via, 'store');
  assert.deepEqual(viaStore.tried, ['cache: no readable ledger']);
  const viaHosts = await restoreRetention({ cache: { hit: false }, store: fakeStore(null), hosts: fakeHosts(PREV), now: NOW });
  assert.equal(viaHosts.source, 'rebuilt');
  assert.deepEqual(viaHosts.tried, ['cache: miss', 'store: empty']);
});

test('a file name that is unsafe, unhashed or not in the ledger is never seeded', () => {
  const listed = new Set(['index-PREVHSH1.js', 'plain.js']);
  assert.equal(fileProblem({ name: '../x-ABCDEFGH.js', body: 'x', listed }), 'not a safe file name');
  assert.equal(fileProblem({ name: 'other-ABCDEFGH.js', body: 'x', listed }), 'not in the ledger');
  assert.equal(fileProblem({ name: 'plain.js', body: 'x', listed }), 'not a hashed file name');
  assert.equal(fileProblem({ name: 'index-PREVHSH1.js', body: 'x', listed }), null);
  assert.equal(fileProblem({ name: 'a-ABCDEFGH.bin', body: 'x', fetched: true, contentType: 'application/octet-stream' }), 'no known content type for .bin');
  assert.equal(isSpaHtml('export default 1'), false);
  const v = verifyTree({ ledger: { builds: [{ files: ['plain.js'] }] }, files: new Map([['plain.js', 'x']]) });
  assert.equal(v.ok, false);
});

test('the summary names the retention source on every fixture', async () => {
  const fixtures = [
    await restoreRetention({ cache: { hit: true, ledger: LEDGER, files: STORE_FILES } }),
    await restoreRetention({ cache: { hit: false }, store: fakeStore({ ledger: LEDGER, files: STORE_FILES }) }),
    await restoreRetention({ cache: { hit: false }, hosts: fakeHosts(PREV), now: NOW }),
    await restoreRetention({ cache: { hit: false }, store: fakeStore({ ledger: null, files: new Map() }) }),
    await restoreRetention({ cache: { hit: false } }),
  ];
  assert.deepEqual(fixtures.map((f) => f.source), ['restored', 'restored', 'rebuilt', 'absent', 'absent']);
  for (const f of fixtures) {
    assert.ok(SOURCES.includes(f.source));
    assert.match(retentionSummary(f), new RegExp(`^Retention source \\(D10484\\): ${f.source}[ .]`));
  }
});

test('a failed durable write is named and never throws; an unconfirmed publish writes nothing', async () => {
  let wrote = 0;
  const failed = await saveDurable({ published: true, configured: true, write: async () => { wrote += 1; throw new Error('R2 401'); } });
  assert.equal(failed.durable, 'failed');
  assert.match(failed.line, /FAILED \(R2 401\)\. The cache save and this job's outcome are unchanged/);
  assert.equal((await saveDurable({ published: false, configured: true, write: async () => { wrote += 1; } })).durable, 'skipped');
  assert.equal((await saveDurable({ published: true, configured: false, write: async () => { wrote += 1; } })).durable, 'not-configured');
  assert.equal(wrote, 1);
});

// ── The CLIs, in a temporary tree ────────────────────────────────────────
function tree() {
  const dir = mkdtempSync(path.join(tmpdir(), 'spa-retention-10484-'));
  mkdirSync(path.join(dir, 'docs/assets'), { recursive: true });
  return dir;
}

test('restore CLI: a miss restored from the store leaves only verified files, the ledger, the output and the evidence', async () => {
  const dir = tree();
  try {
    writeFileSync(path.join(dir, 'docs/assets/stale-ABCDEFGH.js'), 'x');
    const bad = new Map(STORE_FILES); bad.set('Lazy-PREVLAZY.js', SHELL);
    const out = path.join(dir, 'out'); const sum = path.join(dir, 'sum');
    const { code, result } = await main(['restore', '--cache-hit', ''], {
      docsDir: path.join(dir, 'docs'), env: { GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: sum, RUNNER_TEMP: dir },
      store: fakeStore({ ledger: LEDGER, files: bad }), hostReader: null,
    });
    assert.equal(code, 0);
    assert.equal(result.via, 'store');
    const left = readdirSync(path.join(dir, 'docs/assets')).sort();
    assert.deepEqual(left, [...STORE_FILES.keys()].filter((f) => f !== 'Lazy-PREVLAZY.js').sort());
    const ledger = JSON.parse(readFileSync(path.join(dir, 'docs/.asset-retention.json'), 'utf8'));
    assert.ok(!ledger.builds[0].files.includes('Lazy-PREVLAZY.js'));
    assert.equal(readFileSync(out, 'utf8'), 'source=restored\nvia=store\n');
    assert.match(readFileSync(sum, 'utf8'), /Retention source \(D10484\): restored from the store\..*Lazy-PREVLAZY\.js: the SPA HTML fallback/);
    const ev = JSON.parse(readFileSync(path.join(dir, 'release-evidence/spa-retention.json'), 'utf8'));
    assert.equal(ev.source, 'restored');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('restore CLI: absent warns, writes nothing to docs/ and exits 0', async () => {
  const dir = tree();
  try {
    const out = path.join(dir, 'out');
    const { code, line } = await main(['restore'], { docsDir: path.join(dir, 'docs'), env: { GITHUB_OUTPUT: out }, store: null, hostReader: null });
    assert.equal(code, 0);
    assert.match(line, /absent/);
    assert.equal(readFileSync(out, 'utf8'), 'source=absent\nvia=\n');
    assert.deepEqual(readdirSync(path.join(dir, 'docs')), ['assets'], 'no ledger is written for absent');
    assert.deepEqual(readdirSync(path.join(dir, 'docs/assets')), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('record-asset-deploy: a failed durable write leaves the stamp, the exit and the cache inputs as they were, and names the failure', () => {
  const dir = tree();
  try {
    mkdirSync(path.join(dir, 'scripts/lib'), { recursive: true });
    for (const f of ['record-asset-deploy.mjs', 'restore-spa-retention.mjs', 'lib/assetRetention.mjs', 'lib/assetsIgnore.mjs', 'lib/spaRetentionRestore.mjs', 'lib/spaChunks.mjs']) {
      copyFileSync(path.join(ROOT, 'scripts', f), path.join(dir, 'scripts', f));
    }
    writeFileSync(path.join(dir, 'docs/.asset-retention.json'), JSON.stringify({ builds: [{ ts: NOW, deployedAt: null, files: ['index-PREVHSH1.js'] }] }));
    writeFileSync(path.join(dir, 'docs/assets/index-PREVHSH1.js'), 'export{}');
    const sum = path.join(dir, 'sum');
    // No npx on PATH: the store write cannot succeed.
    const r = spawnSync(process.execPath, [path.join(dir, 'scripts/record-asset-deploy.mjs')], {
      encoding: 'utf8', env: { PATH: '/nonexistent', SPA_RETENTION_BUCKET: 'studioos-spa-retention', GITHUB_SHA: 'a'.repeat(40), GITHUB_STEP_SUMMARY: sum },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /recorded successful deployment: 1 build/);
    assert.match(r.stdout, /Durable retention copy \(D10484\): FAILED/);
    assert.match(readFileSync(sum, 'utf8'), /Durable retention copy \(D10484\): FAILED/);
    const ledger = JSON.parse(readFileSync(path.join(dir, 'docs/.asset-retention.json'), 'utf8'));
    assert.ok(ledger.builds[0].deployedAt, 'the stamp the cache saves is written');
    assert.deepEqual(readdirSync(path.join(dir, 'docs/assets')), ['index-PREVHSH1.js']);
    // Without a bucket, nothing else is loaded and nothing is said about a store.
    const plain = spawnSync(process.execPath, [path.join(dir, 'scripts/record-asset-deploy.mjs')], { encoding: 'utf8', env: { PATH: '/nonexistent' } });
    assert.equal(plain.status, 0);
    assert.doesNotMatch(plain.stdout, /Durable/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('restore CLI: a cache hit keeps the tree but removes a file that fails verification', async () => {
  const dir = tree();
  try {
    writeFileSync(path.join(dir, 'docs/.asset-retention.json'), JSON.stringify(LEDGER));
    for (const [f, b] of STORE_FILES) writeFileSync(path.join(dir, 'docs/assets', f), f === 'vendor-PREVVND1.js' ? SHELL : b);
    const { result } = await main(['restore', '--cache-hit', 'spa-assets-1-1'], { docsDir: path.join(dir, 'docs'), env: {}, store: null, hostReader: null });
    assert.equal(result.via, 'cache');
    assert.ok(!readdirSync(path.join(dir, 'docs/assets')).includes('vendor-PREVVND1.js'));
    assert.equal(readdirSync(path.join(dir, 'docs/assets')).length, STORE_FILES.size - 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('record-asset-deploy: a store module that cannot even load is reported, and the exit stays 0', () => {
  const dir = tree();
  try {
    mkdirSync(path.join(dir, 'scripts/lib'), { recursive: true });
    for (const f of ['record-asset-deploy.mjs', 'lib/assetRetention.mjs', 'lib/assetsIgnore.mjs']) copyFileSync(path.join(ROOT, 'scripts', f), path.join(dir, 'scripts', f));
    writeFileSync(path.join(dir, 'docs/.asset-retention.json'), JSON.stringify({ builds: [{ ts: NOW, deployedAt: null, files: ['index-PREVHSH1.js'] }] }));
    const r = spawnSync(process.execPath, [path.join(dir, 'scripts/record-asset-deploy.mjs')], { encoding: 'utf8', env: { PATH: '/nonexistent', SPA_RETENTION_BUCKET: 'studioos-spa-retention' } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Durable retention copy \(D10484\): FAILED/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('capture-spa-previous: a store restore or a live rebuild counts as restored', () => {
  const dir = tree();
  try {
    writeFileSync(path.join(dir, 'docs/.asset-retention.json'), JSON.stringify(LEDGER));
    for (const [f, b] of STORE_FILES) writeFileSync(path.join(dir, 'docs/assets', f), b);
    const out = path.join(dir, 'prev.json');
    const run = (env) => {
      spawnSync(process.execPath, [path.join(ROOT, 'scripts/capture-spa-previous.mjs'), out], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
      return JSON.parse(readFileSync(out, 'utf8'));
    };
    for (const source of ['restored', 'rebuilt']) assert.deepEqual(run({ SPA_RETENTION_SOURCE: source }), { entries: ['/assets/index-PREVHSH1.js'], reason: null });
    assert.deepEqual(run({ SPA_RETENTION_SOURCE: 'absent' }), { entries: [], reason: 'cache-miss' });
    assert.deepEqual(run({}), { entries: [], reason: 'cache-miss' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('r2Store writes the commit copy under commits/ and keeps latest outside the lifecycle prefix', async () => {
  const calls = [];
  const run = (cmd, args) => { calls.push([cmd, ...args]); return ''; };
  const store = r2Store({ bucket: 'studioos-spa-retention', sha: 'abc123', run });
  await store.write('/nonexistent-docs');
  const puts = calls.filter((c) => c[0] === 'npx').map((c) => c[c.indexOf('put') + 1]);
  assert.deepEqual(puts, [
    'studioos-spa-retention/spa-retention/commits/abc123.tar.gz',
    'studioos-spa-retention/spa-retention/latest.tar.gz',
  ]);
  for (const c of calls.filter((x) => x[0] === 'npx')) assert.equal(c.at(-1), '--remote');
  calls.length = 0;
  await r2Store({ bucket: 'studioos-spa-retention', sha: '', run }).write('/nonexistent-docs');
  assert.deepEqual(calls.filter((c) => c[0] === 'npx').map((c) => c[c.indexOf('put') + 1]), ['studioos-spa-retention/spa-retention/latest.tar.gz']);
  calls.length = 0;
  await r2Store({ bucket: 'studioos-spa-retention', run }).read().catch(() => {});
  const get = calls.find((c) => c[0] === 'npx' && c.includes('get'));
  assert.equal(get[get.indexOf('get') + 1], 'studioos-spa-retention/spa-retention/latest.tar.gz');
  assert.equal(r2Store({ bucket: 'Bad_Name', run }), null);
  assert.equal(r2Store({ bucket: 'Studioos-spa', run }), null);
  assert.equal(r2Store({ bucket: '', run }), null);
  const saved = process.env.SPA_RETENTION_BUCKET;
  delete process.env.SPA_RETENTION_BUCKET;
  try { assert.equal(r2Store({ run }), null); } finally { if (saved !== undefined) process.env.SPA_RETENTION_BUCKET = saved; }
});
