/**
 * D10206 (#10206): `check-spa-live.mjs` with SMOKE_RELEASE_MODE set, run for real against an in-process fake fetch and
 * a throwaway git repository, and `production-expected-sha.mjs` against a fake GitHub API. No network; dummy tokens.
 *   node --test scripts/lib/releaseIdentityCli.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const TOKEN = 'd10206-fixture-token';
const PAIR = 'https://axal.vc https://app.axal.vc';
const DIR = mkdtempSync(join(tmpdir(), 'release-identity-'));
after(() => rmSync(DIR, { recursive: true, force: true }));

// old ── shipped ── newer (origin/main), and `side` off shipped.
const REPO = join(DIR, 'repo');
mkdirSync(REPO);
const git = (...args) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: DIR, GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@example.invalid', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@example.invalid',
  GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' } }).trim();
const commit = (message) => { git('commit', '--quiet', '--allow-empty', '-m', message); return git('rev-parse', 'HEAD'); };
git('init', '--quiet', '-b', 'main');
const [OLD, SHIPPED, NEWER] = ['old', 'shipped', 'newer'].map(commit);
git('update-ref', 'refs/remotes/origin/main', NEWER);
git('checkout', '--quiet', '-b', 'side', SHIPPED);
const SIDE = commit('side');
git('checkout', '--quiet', SHIPPED);

const BUILD = join(DIR, 'build.json');
writeFileSync(BUILD, JSON.stringify({ entries: ['/assets/index-a.js'], reason: null }));
const FAKE = join(DIR, 'fake.mjs');
// A healthy site. SERVES maps a host to the commits it names in turn (the last repeats; null is a 503).
writeFileSync(FAKE, `
import { appendFileSync } from 'node:fs';
const serves = JSON.parse(process.env.SERVES); const asked = {};
const shell = { 'content-type': 'text/html', 'strict-transport-security': 'max-age=1', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin', 'cross-origin-resource-policy': 'same-site', 'content-security-policy': "default-src 'self'; script-src 'self'" };
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(input), p = u.pathname, auth = (init.headers || {}).Authorization || null;
  appendFileSync(process.env.REQUEST_LOG, JSON.stringify({ url: String(input), auth, redirect: init.redirect ?? null }) + '\\n');
  if (p === '/api/public/version') {
    // As fetch does: a followed redirect answers with the body of the host it leads to.
    const to = JSON.parse(process.env.REDIRECTS || '{}')[u.host];
    if (to && init.redirect === 'manual') return new Response('', { status: 302, headers: { location: 'https://' + to + p } });
    if (to) return globalThis.fetch('https://' + to + p, init);
    const list = serves[u.host] || [null]; const i = asked[u.host] = (asked[u.host] ?? -1) + 1; const sha = list[Math.min(i, list.length - 1)];
    const stamps = JSON.parse(process.env.STAMPS || '{}');
    return sha ? Response.json({ sha, ...(stamps[u.host] || stamps['*']) }) : Response.json({}, { status: 503 });
  }
  if (p === '/api/health') return Response.json({ status: 'ok', app: 'StudioOS API', runtime: 'Cloudflare Workers' });
  if (p === '/api/health-detail') return auth ? Response.json({ connectors_oauth: { github: true } }) : Response.json({}, { status: 401 });
  if (p === '/api/auth/google/config') return Response.json({ configured: false, popup: false, client_id: null });
  if (p.startsWith('/api/')) return Response.json({}, { status: 503 });
  if (p.startsWith('/assets/')) return new Response('const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["assets/leaf.js"])))=>i.map(i=>d[i]);',
    { headers: { 'content-type': 'application/javascript', 'cache-control': 'public, max-age=31536000, immutable' } });
  const login = p === '/login';
  return new Response('<html><head><title>' + (login ? 'Sign in' : 'x') + '</title><link rel="canonical" href="https://axal.vc' + p + '"><meta property="og:title" content="Section"></head><div id="root"></div><script type="module" src="/assets/index-a.js"></script></html>',
    { headers: login ? { ...shell, 'x-robots-tag': 'noindex' } : shell });
};`);

let n = 0;
function smoke(serves, env = {}, hosts = PAIR) {
  const log = join(DIR, `requests-${n += 1}.jsonl`);
  writeFileSync(log, '');
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(FAKE).href, join(ROOT, 'scripts/check-spa-live.mjs')], { cwd: REPO, encoding: 'utf8', timeout: 60_000,
    env: { PATH: process.env.PATH, SKIP_LIVE_SMOKE: '0', SMOKE_HOSTS: hosts, SMOKE_RETRIES: '1', SMOKE_RETRY_MS: '1', SMOKE_CURRENT_BUILD: BUILD,
      SERVES: JSON.stringify(Array.isArray(serves) ? { 'axal.vc': [serves[0]].flat(), 'app.axal.vc': [serves[1]].flat() } : { 'axal.vc': [serves], 'app.axal.vc': [serves] }),
      REQUEST_LOG: log, SMOKE_HEALTH_DETAIL_TOKEN: TOKEN, ...env } });
  const requests = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { status: r.status, out: `${r.stdout}\n${r.stderr}`, requests, rows: [...r.stderr.matchAll(/^\[spa-live\] FAIL {2}(.+)$/gm)].map((m) => m[1]) };
}
const release = { SMOKE_RELEASE_MODE: 'release', SMOKE_EXPECT_SHA: SHIPPED };
const monitor = { SMOKE_RELEASE_MODE: 'monitor', SMOKE_EXPECT_SHA: SHIPPED };

test('the expected commit on both hosts passes in both modes; the schedule notes how far main is ahead', () => {
  const r = smoke(SHIPPED, release);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /PASS {2}served release \(release: matching, both hosts serve [0-9a-f]{12}\)/);
  const m = smoke(SHIPPED, monitor);
  assert.equal(m.status, 0, m.out);
  assert.match(m.out, /PASS {2}served release \(monitor: matching, .*; main is 1 commit\(s\) ahead of production\)/);
});

test('a stale build, a split pair, a commit off main and an unknown commit each fail the run, and nothing else does', () => {
  for (const [label, serves, reason] of [
    ['stale', OLD, /it is an older commit/], ['split', [SHIPPED, OLD], /the hosts serve different commits/], ['split the other way', [OLD, SHIPPED], /different commits/],
    ['off main', SIDE, /main does not contain it/], ['unknown to git', 'f'.repeat(40), /does not show that it is newer/],
    ['one host silent', [SHIPPED, null], /https:\/\/app\.axal\.vc named no commit: HTTP 503/],
  ]) {
    for (const env of [release, monitor]) {
      const r = smoke(serves, env);
      assert.equal(r.status, 1, `${label}: ${r.out}`);
      assert.equal(r.rows.length, 1, `${label}: ${r.rows.join(' | ')}`);
      assert.match(r.rows[0], /^served release — /);
      assert.match(r.rows[0], reason, label);
    }
  }
});

test('a newer release on main passes with a warning, and fails when main\'s tip is not known', () => {
  for (const env of [release, monitor]) {
    const r = smoke(NEWER, env);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /::warning title=Served release::.*a newer release that main contains/);
  }
  git('update-ref', '-d', 'refs/remotes/origin/main');
  try {
    const r = smoke(NEWER, release);
    assert.equal(r.status, 1);
    assert.match(r.rows[0], /main's tip is not known/);
    const m = smoke(SHIPPED, monitor);
    assert.equal(m.status, 0, m.out);
    assert.match(m.out, /how far main is ahead of production could not be read/);
  } finally { git('update-ref', 'refs/remotes/origin/main', NEWER); }
});

test('a rolled-back release: the schedule passes with a note and fails if the undone commit is live again', () => {
  const m = smoke(SHIPPED, { ...monitor, SMOKE_ROLLED_BACK: NEWER });
  assert.equal(m.status, 0, m.out);
  assert.match(m.out, /monitor: rolled_back, .*was published later and rolled back/);
  assert.equal(smoke(NEWER, { ...monitor, SMOKE_ROLLED_BACK: NEWER }).status, 1);
});

test('a missing expectation, an unknown mode or a missing host fails as a local input, never as an outage', () => {
  for (const [env, hosts] of [[{ ...release, SMOKE_EXPECT_SHA: '' }], [{ ...monitor, SMOKE_EXPECT_SHA: undefined }], [{ ...release, SMOKE_EXPECT_SHA: 'main' }],
    [{ ...release, SMOKE_RELEASE_MODE: 'exact' }], [release, 'https://axal.vc']]) {
    const r = smoke(SHIPPED, env, hosts);
    assert.equal(r.status, 1, r.out);
    assert.equal(r.rows.length, 1, r.rows.join(' | '));
    assert.match(r.rows[0], /^\[local input\] served release — /);
  }
});

test('a host that only redirects to the other one is not a second host serving the release', () => {
  for (const [from, to] of [['app.axal.vc', 'axal.vc'], ['axal.vc', 'app.axal.vc']]) {
    for (const env of [release, monitor]) {
      const r = smoke(SHIPPED, { ...env, REDIRECTS: JSON.stringify({ [from]: to }) });
      assert.equal(r.status, 1, r.out);
      assert.deepEqual(r.rows, [`served release — https://${from} named no commit: HTTP 302 (expected 200)`]);
    }
  }
});

test('while a deploy propagates the pair is read again, together', () => {
  const r = smoke([[OLD, SHIPPED], [SHIPPED]], { ...release, SMOKE_RETRIES: '2' });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.requests.filter((q) => q.url.endsWith('/api/public/version')).length, 4);
});

test('a blank mode keeps the per-host check: any commit when none is expected, the exact one when it is', () => {
  const shape = smoke([OLD, SHIPPED]);
  assert.equal(shape.status, 0, shape.out);
  assert.equal((shape.out.match(/SMOKE_EXPECT_SHA unset, shape only/g) || []).length, 2);
  assert.doesNotMatch(shape.out, /served release/);
  const exact = smoke([OLD, SHIPPED], { SMOKE_EXPECT_SHA: SHIPPED });
  assert.equal(exact.status, 1);
  assert.match(exact.rows.join(), /^https:\/\/axal\.vc\/api\/public\/version — served sha/);
});

test('the release token reaches both production hosts, on requests that follow no redirect', () => {
  const r = smoke(SHIPPED, release);
  const carried = r.requests.filter((q) => q.auth);
  assert.deepEqual(carried, ['https://axal.vc', 'https://app.axal.vc'].map((h) => ({ url: `${h}/api/health-detail`, auth: `Bearer ${TOKEN}`, redirect: 'error' })));
});

test('no request to any other host carries the release token, and the check says it was not made', () => {
  for (const host of ['http://axal.vc', 'https://axal.vc:8443', 'https://axal.vc.example.test', 'https://axal.vc@example.test', 'https://user@axal.vc', 'https://preview.example.test']) {
    const r = smoke(SHIPPED, {}, host);
    assert.ok(r.requests.length > 10, host);
    assert.deepEqual(r.requests.filter((q) => q.auth || JSON.stringify(q).includes(TOKEN)), [], host);
    assert.match(r.out, /OAuth connectors not checked: the release token is sent to the production hosts only/, host);
    assert.doesNotMatch(r.out, new RegExp(TOKEN), host);
  }
  const strict = smoke(SHIPPED, { SMOKE_CONNECTORS_STRICT: '1' }, 'https://preview.example.test');
  assert.equal(strict.status, 1, 'strict mode still fails a check that was not made');
  assert.match(strict.rows.join(), /strict mode: not checked: the release token is sent to the production hosts only/);
});

// ── the published version id (D10499) ─────────────────────────────────────

const VID = '3f0c7a52-1b7e-4a5d-9c11-0a2b3c4d5e6f';
const OTHER = '99999999-9999-4999-8999-999999999999';
const BUILT = '2026-12-23T10:00:00.000Z';
const good = { version_id: VID, built_at: BUILT };
const published = (stamps) => ({ SMOKE_EXPECT_VERSION_ID: VID, STAMPS: JSON.stringify(stamps) });

test('D10499: each host is held to the published version on its own, with or without a release mode', () => {
  for (const env of [release, { SMOKE_EXPECT_SHA: SHIPPED }]) {
    const ok = smoke(SHIPPED, { ...env, ...published({ '*': good }) });
    assert.equal(ok.status, 0, ok.out);
    assert.equal((ok.out.match(new RegExp(`INFO  https://\\S+ reports version ${VID}, built ${BUILT} \\(held to the published version\\)`, 'g')) || []).length, 2);
    for (const [bad, reason] of [[{ ...good, version_id: null }, /names no version_id$/], [{ ...good, built_at: null }, /names no built_at$/], [{ ...good, version_id: OTHER }, /is not the published version/]]) {
      for (const [host, twin] of [['axal.vc', 'app.axal.vc'], ['app.axal.vc', 'axal.vc']]) {
        const r = smoke(SHIPPED, { ...env, ...published({ [host]: bad, [twin]: good }) });
        assert.equal(r.status, 1, r.out);
        assert.equal(r.rows.length, 1, r.rows.join(' | '));
        assert.match(r.rows[0], reason);
        assert.ok(r.rows[0].includes(`https://${host}: `) && !r.rows[0].includes(`https://${twin}: `), r.rows[0]);
      }
    }
  }
});

test('D10499: a newer release may name another version, and must still name one', () => {
  const r = smoke(NEWER, { ...release, ...published({ '*': { ...good, version_id: OTHER } }) });
  assert.equal(r.status, 0, r.out);
  assert.equal(smoke(NEWER, { ...release, ...published({ '*': { ...good, version_id: null } }) }).status, 1);
});

test('D10499: with no published version the stamps are printed and change nothing', () => {
  for (const env of [{}, { SMOKE_EXPECT_SHA: SHIPPED }, release, { ...release, SMOKE_EXPECT_VERSION_ID: '' }]) {
    const r = smoke(SHIPPED, env);
    assert.equal(r.status, 0, r.out);
    assert.equal((r.out.match(/reports version none, built none \(not judged: no expected version id\)/g) || []).length, 2);
  }
});

test('D10499: an id that cannot be compared fails as a local input, once, and is held against no host', () => {
  for (const env of [{ ...release, SMOKE_EXPECT_VERSION_ID: 'latest' }, { SMOKE_EXPECT_VERSION_ID: VID }]) {
    const r = smoke(SHIPPED, env);
    assert.equal(r.status, 1, r.out);
    assert.equal(r.rows.length, 1, r.rows.join(' | '));
    assert.match(r.rows[0], /^\[local input\] published version — SMOKE_EXPECT_VERSION_ID/);
  }
});

test('D10499: while the new version propagates the hosts are read again', () => {
  const r = smoke([[OLD, SHIPPED], [SHIPPED]], { ...release, ...published({ '*': good }), SMOKE_RETRIES: '2' });
  assert.equal(r.status, 0, r.out);
});

// ── production-expected-sha.mjs ────────────────────────────────────────────

const API = join(DIR, 'api.mjs');
writeFileSync(API, `
import { appendFileSync } from 'node:fs';
globalThis.fetch = async (input, init) => {
  appendFileSync(process.env.REQUEST_LOG, JSON.stringify([new URL(input).origin, init.method ?? 'GET', init.headers.Authorization]) + '\\n');
  const p = new URL(input).pathname;
  if (process.env.API_DOWN && p.includes(process.env.API_DOWN)) return new Response('', { status: 502 });
  if (p.endsWith('/runs')) return Response.json({ workflow_runs: [{ id: 7, head_sha: '${SHIPPED}', head_branch: 'main', created_at: '2026-01-01T00:00:00Z' }] });
  if (p.endsWith('/runs/7/jobs')) return Response.json({ total_count: 1, jobs: [{ name: 'build and deploy studioos Worker', conclusion: 'success', completed_at: '2026-01-01T01:00:00Z', steps: [] }] });
  if (p.endsWith('/actions/artifacts')) return Response.json({ total_count: 0, artifacts: [] });
  return new Response('', { status: 404 });
};`);
function expected(env = {}) {
  const log = join(DIR, 'api.jsonl');
  const output = join(DIR, 'output');
  writeFileSync(log, ''); writeFileSync(output, '');
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(API).href, join(ROOT, 'scripts/production-expected-sha.mjs')], { encoding: 'utf8', timeout: 30_000,
    env: { PATH: process.env.PATH, GH_TOKEN: 'fixture', GITHUB_REPOSITORY: 'o/r', GITHUB_OUTPUT: output, REQUEST_LOG: log, ...env } });
  return { ...r, output: readFileSync(output, 'utf8'), requests: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) };
}

test('production-expected-sha writes the recorded release, from GitHub reads alone', () => {
  const r = expected();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.output, `sha=${SHIPPED}\nrolled_back=\n`);
  assert.equal(r.requests.length, 3);
  for (const q of r.requests) assert.deepEqual(q, ['https://api.github.com', 'GET', 'Bearer fixture']);
});

test('production-expected-sha exits 1 and writes nothing when a read fails or its inputs are missing', () => {
  for (const env of [{ API_DOWN: '/runs' }, { API_DOWN: '/jobs' }, { API_DOWN: '/artifacts' }, { GH_TOKEN: '' }, { GITHUB_REPOSITORY: '' }]) {
    const r = expected(env);
    assert.deepEqual([r.status, r.output], [1, ''], JSON.stringify(env));
    assert.match(r.stderr, /^::error title=Expected release unknown::/);
  }
});
