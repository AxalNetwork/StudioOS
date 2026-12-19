/** D5502: identity, missing evidence, archive, cancellation and real runner exit regressions. */
/** D5502: exact-base failure evidence regression cases. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { identity, compareEvidence, failureReport, renderEvidence } from './ciFailures.mjs';
const sha = 'a'.repeat(40), other = 'b'.repeat(40);
const failure = (name = 'refund is idempotent', part = 'worker-1-of-6') => ({ file: 'cloudflare-worker/test/refund.test.ts', test: name, part });
const report = (failures, extra = {}) => ({ version: 1, testedSha: sha, status: 1, complete: true, files: ['cloudflare-worker/test/refund.test.ts'], failures, ...extra });
test('same test across different shards inherits only from the tested base', () => {
  assert.equal(identity(failure()), identity(failure(undefined, 'worker-6-of-6')));
  assert.equal(compareEvidence({ current: [report([failure()])], base: [report([failure(undefined, 'worker-6-of-6')])], baseSha: sha }).verdict, 'inherited_main_failure');
  assert.equal(compareEvidence({ current: [report([failure()])], base: [report([failure()], { testedSha: other })], baseSha: sha }).verdict, 'main_health_unknown');
});
test('different tests in the same shard are independent; mixed retains both', () => {
  const r = compareEvidence({ current: [report([failure(), failure('new defect')])], base: [report([failure()])], baseSha: sha });
  assert.equal(r.verdict, 'pr_failure'); assert.equal(r.shared.length, 1); assert.equal(r.own.length, 1);
});
test('missing, truncated, incomplete or cancelled base evidence is unknown', () => {
  for (const base of [[], [report([], { complete: false })], [report([], { files: [] })], [report([], { status: 'cancelled' })]]) {
    assert.equal(compareEvidence({ current: [report([failure()])], base, baseSha: sha }).verdict, 'main_health_unknown');
  }
});
test('invalid paths, control text and oversized failures never enter public reports', () => {
  const r = failureReport({ failures: [failure('bad\n::error::x'), { file: '../private', test: 'bad' }, ...Array.from({ length: 210 }, () => failure())] });
  assert.ok(r.failures.length <= 200); assert.ok(r.failures.every(f => !f.file.includes('..') && !f.test.includes('\n')));
  assert.ok(!renderEvidence({ verdict: 'main_health_unknown', shared: [], own: [], unknown: r.failures }).includes('\n::error'));
});

import { deflateRawSync, crc32 } from 'node:zlib';
import { readFailureArchive, collectEvidence, boundedBody } from './ciFailureCollector.mjs';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runPart, partsOf } from '../test-drift-parts.mjs';
function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const data = Buffer.from(e.data ?? '');
    const method = e.method ?? 8;
    const body = method === 8 ? deflateRawSync(data) : data;
    const name = Buffer.from(e.name, 'utf8');
    const localName = Buffer.from(e.localName ?? e.name, 'utf8');
    const crc = e.crc ?? (crc32(data) >>> 0);
    const size = e.size ?? data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(e.flags ?? 0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(localName.length, 26);
    locals.push(local, localName, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(e.flags ?? 0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    const mode = e.mode ?? (e.name.endsWith('/') ? 0o040755 : 0o100644);
    central.writeUInt32LE(((mode << 16) | (e.name.endsWith("/") ? 0x10 : 0)) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + localName.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}
const archive = rows => zip([{ name: 'failures.json', data: JSON.stringify(rows) }]);
test('archive refuses corruption, traversal, multiple files, oversize and malformed JSON', () => {
  assert.deepEqual(readFailureArchive(archive([])), []);
  assert.throws(() => readFailureArchive(zip([{ name: 'failures.json', data: JSON.stringify(['x'.repeat(2100000)]) }])));
  for (const buf of [Buffer.from('truncated'), zip([{ name: '../failures.json', data: '[]' }]), zip([{ name: 'failures.json', data: 'x' }]), zip([{ name: 'failures.json', crc: 42, data: '[]' }]), zip([{ name: 'failures.json', size: 3000000, data: '[]' }])]) assert.throws(() => readFailureArchive(buf));
});
function fixture({ baseReport = report([failure()]), currentReport = report([failure()]), failArtifacts = false, jobs = null, attempt = 1 } = {}) {
  const run = { id: 10, head_sha: other, workflow_id: 5, run_attempt: attempt };
  const base = { id: 20, head_sha: sha, workflow_id: 5, run_attempt: 1, head_branch: 'main', event: 'push', conclusion: 'failure' };
  const artifact = r => ({ id: r.id, name: `ci-failures-worker-1-of-6-attempt-${r.run_attempt}`, workflow_run: { id: r.id, head_sha: r.head_sha }, size_in_bytes: 50 });
  return { runId: 10, baseSha: sha,
    api: async path => {
      if (path === '/actions/runs/10') return run;
      if (path.includes('/jobs?')) return { jobs: jobs || [{ name: 'suite (worker-1-of-6)', conclusion: 'failure' }] };
      if (path.includes('/artifacts?')) { if (failArtifacts) throw new Error('offline'); return { artifacts: [artifact(path.includes('/10/') ? run : base)] }; }
      if (path.startsWith('/actions/workflows/5/runs?')) { assert.ok(path.includes(`head_sha=${sha}`)); return { workflow_runs: [base] }; }
      throw new Error('unexpected API request');
    },
    download: async path => archive([{ ...(path.includes('/10/') ? currentReport : baseReport), testedSha: path.includes('/10/') ? other : baseReport.testedSha, runId: path.includes('/10/') ? '10' : '20', attempt: path.includes('/10/') ? String(attempt) : '1', part: 'worker-1-of-6' }]),
  };
}
test('collector reads exact base and propagates missing API/artifact evidence as unknown', async () => {
  assert.equal((await collectEvidence(fixture())).verdict, 'inherited_main_failure');
  assert.equal((await collectEvidence(fixture({ baseReport: report([failure()], { testedSha: other }) }))).verdict, 'main_health_unknown');
  const missing = await collectEvidence(fixture({ failArtifacts: true }));
  assert.equal(missing.verdict, 'main_health_unknown'); assert.ok(missing.warnings.length);
  assert.equal((await collectEvidence(fixture({ baseReport: report([]) }))).verdict, 'pr_failure');
});
test('failed setup and cancelled legs cannot disappear behind an inherited test', async () => {
  const jobs = [{ name: 'suite (worker-1-of-6)', conclusion: 'failure' }, { name: 'suite (worker-2-of-6)', conclusion: 'cancelled' }];
  const result = await collectEvidence(fixture({ jobs }));
  assert.equal(result.verdict, 'main_health_unknown'); assert.equal(result.shared.length, 1); assert.equal(result.unknown.length, 1);
  const infra = await collectEvidence(fixture({ jobs: [{ name: 'worker', conclusion: 'failure', steps: [{ name: 'Install worker', conclusion: 'failure' }] }] }));
  assert.equal(infra.verdict, 'infra_failure'); assert.equal(infra.infraFingerprint, 'worker/Install worker');
});
test('download cap applies while streaming, before JSON parsing', async () => {
  await assert.rejects(() => boundedBody(new Response('x'.repeat(2100000))), /too large/);
});
test('real node reporter preserves exit code, test identity, coverage and bounded safe repro on every event', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'ci5502-'));
  const file = 'refund.test.mjs';
  try {
    symlinkSync(resolve('scripts'), resolve(dir, 'scripts'), 'dir');
    writeFileSync(resolve(dir, file), "import { test } from 'node:test'; import assert from 'node:assert/strict'; test('refund is idempotent', () => assert.equal(1, 2));");
    for (const event of ['pull_request', 'merge_group', 'push']) {
      const lines = [];
      const status = runPart({ commands: [`node --test ${file}`], env: { GITHUB_EVENT_NAME: event, CI_FAILURE_DIR: dir, GITHUB_SHA: other, GITHUB_RUN_ID: '10', GITHUB_RUN_ATTEMPT: '1', CI_FAILURE_PART: 'rest' }, root: dir, sh: cmd => { const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; const r = spawnSync('sh', ['-c', cmd], { encoding: 'utf8', env, cwd: dir }); assert.notEqual(r.status, 0, r.stdout + r.stderr); return r; }, flakyList: () => [], changedFiles: () => [], log: line => lines.push(line), error() {} });
      assert.equal(status, 1);
      const rows = JSON.parse(readFileSync(resolve(dir, 'failures.json'), 'utf8'));
      assert.equal(rows[0].complete, true); assert.equal(rows[0].failures[0].file, file); assert.equal(rows[0].failures[0].test, 'refund is idempotent'); assert.ok(rows[0].failures[0].repro.startsWith('npm run build && node'));
      if (event === 'merge_group') assert.ok(lines.some(l => l.startsWith('::error title=ci-failure-id::') && l.includes('refund is idempotent')));
    }
    const status = runPart({ commands: ['npm run nonexistent'], env: { CI_FAILURE_DIR: dir }, sh: () => ({ status: 7 }), log() {}, error() {} });
    assert.equal(status, 7); assert.equal(JSON.parse(readFileSync(resolve(dir, 'failures.json'), 'utf8'))[0].complete, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
import reporter from './ciFailureReporter.mjs';
async function reported(events) { const rows = []; for await (const line of reporter((async function* () { yield* events; })())) rows.push(JSON.parse(line)); return rows; }
test('reporter marks cancelled and overflow incomplete, nested and over-long titles uncertain per file; assertion values are absent', async () => {
  const event = { type: 'test:fail', data: { file: 'scripts/lib/refund.test.mjs', name: 'refund', nesting: 0, details: { type: 'test', error: { code: 'ERR_ASSERTION', message: 'private-value', actual: 'private-value' } } } };
  const rows = await reported([event]); assert.equal(rows.at(-1).complete, true); assert.deepEqual(rows.at(-1).uncertainFiles, []); assert.ok(!JSON.stringify(rows).includes('private-value'));
  for (const events of [[event, { type: 'test:summary', data: { counts: { cancelled: 1 } } }], Array.from({ length: 201 }, () => event)]) {
    assert.equal((await reported(events)).at(-1).complete, false);
  }
  // D10229 (was a whole-stream rule under D5502): only the file with the nested or over-long result is uncertain.
  for (const events of [[{ ...event, data: { ...event.data, nesting: 1 } }], [{ ...event, data: { ...event.data, name: 'x'.repeat(241) } }]]) {
    const end = (await reported(events)).at(-1);
    assert.equal(end.complete, true); assert.deepEqual(end.uncertainFiles, ['scripts/lib/refund.test.mjs']);
  }
});
test('public rendering neutralizes markdown, tokens and forged links, and is bounded', () => {
  const r = failureReport({ failures: [failure('[click](https://evil.test) `x`\n::error:: sk-secretvalue')], complete: true });
  assert.equal(r.complete, false); assert.ok(!JSON.stringify(r).includes('sk-secretvalue'));
  const output = renderEvidence({ verdict: 'main_health_unknown', own: [], shared: [], unknown: [{ ...r.failures[0], jobUrl: 'https://evil.test' }] });
  assert.ok(!output.includes('[click]')); assert.ok(!output.includes('Job: https://evil'));
  assert.ok(renderEvidence({ verdict: 'main_health_unknown', own: [], shared: [], unknown: Array(1000).fill(r.failures[0]) }).length <= 20000);
});
test('wrong attempt and missing run identity cannot provide inherited evidence', async () => {
  const f = fixture(); const api = f.api;
  f.api = async path => { const data = await api(path); return path.includes('/10/artifacts?') ? { artifacts: data.artifacts.map(a => ({ ...a, name: 'ci-failures-worker-1-of-6-attempt-2' })) } : data; };
  assert.equal((await collectEvidence(f)).verdict, 'main_health_unknown');
});
test('an API failure on a later inventory page is unknown, never a partial inherited verdict', async () => {
  const f = fixture(); const api = f.api;
  f.api = async path => {
    if (path.includes('/20/artifacts?') && path.includes('page=1')) return { artifacts: Array(100).fill({ name: 'other' }) };
    if (path.includes('/20/artifacts?')) throw new Error('page 2 failed');
    return api(path);
  };
  const result = await collectEvidence(f); assert.equal(result.verdict, 'main_health_unknown'); assert.ok(result.warnings.some(w => w.includes('Exact-base')));
});
import { artifactForDigest, digestClients } from '../ci-digest.mjs';
test('digest evidence maps setup to its real job and preserves a supplied artifact when collection fails', () => {
  const previous = { headSha: sha, failures: [{ job: 'worker (typecheck)', id: 'legacy', excerpt: 'preserved' }] };
  assert.equal(artifactForDigest(null, sha, previous), previous);
  const artifact = artifactForDigest({ shared: [], own: [], unknown: [{ kind: 'step', job: 'worker (typecheck)', part: 'Not recorded', test: 'Install worker' }] }, sha);
  assert.equal(artifact.failures[0].job, 'worker (typecheck)');
});
test('artifact reads have a separate bounded budget from digest publication', async () => {
  const { api, evidenceApi } = digestClients({ repo: 'AxalNetwork/StudioOS', token: 'fixture', maxRequests: 2, fetcher: async () => new Response('{}') });
  await evidenceApi('GET', 'one'); await evidenceApi('GET', 'two');
  await assert.rejects(() => evidenceApi('GET', 'three'), /cap/);
  await api('GET', 'comments'); await api('POST', 'comment', { body: 'fixture' });
});
test('successful non-test commands add no incomplete test report', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'ci5502-command-'));
  try {
    assert.equal(runPart({ commands: ['npm run guard'], env: { CI_FAILURE_DIR: dir }, sh: () => ({ status: 0 }), log() {}, error() {} }), 0);
    assert.throws(() => readFileSync(resolve(dir, 'failures.json')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('collector accepts every real planned part name, excluding no shard when counts change', async () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  for (const part of partsOf(scripts)) {
    const f = fixture(), api = f.api;
    f.api = async path => {
      const data = await api(path);
      return data.artifacts ? { artifacts: data.artifacts.map(a => ({ ...a, name: `ci-failures-${part.name}-attempt-1` })) } : data;
    };
    assert.equal((await collectEvidence(f)).verdict, 'inherited_main_failure', part.name);
  }
});
test('missing exact-base run remains unknown rather than falling back to another ancestor', async () => {
  const f = fixture(), api = f.api;
  f.api = async path => path.startsWith('/actions/workflows/') ? { workflow_runs: [] } : api(path);
  const result = await collectEvidence(f);
  assert.equal(result.verdict, 'main_health_unknown');
  assert.ok(result.warnings.some(w => w.includes('No completed main run')));
});

const mergeSha = 'c'.repeat(40);
function mergeFixture({ parents = [sha, other], head = other, apiUnavailable = false, copies = 2 } = {}) {
  const f = fixture(), api = f.api, download = f.download; let reads = 0;
  f.api = async path => {
    if (path === '/actions/runs/10') return { ...await api(path), event: 'pull_request' };
    if (path === `/git/commits/${mergeSha}`) { reads++; if (apiUnavailable) throw new Error('offline'); return { sha: mergeSha, parents: parents.map(sha => ({ sha })) }; }
    return api(path);
  };
  f.download = async path => path.includes('/10/') ? archive(Array.from({ length: copies }, () => ({ ...report([failure()]), testedSha: mergeSha, headSha: head, runId: '10', attempt: '1', part: 'worker-1-of-6' }))) : download(path);
  f.reads = () => reads;
  return f;
}
test('PR evidence binds the run head separately from the tested merge and verifies both exact parents', async () => {
  const f = mergeFixture(); const r = await collectEvidence(f);
  assert.equal(r.verdict, 'inherited_main_failure'); assert.equal(r.testedSha, mergeSha); assert.equal(r.headSha, other); assert.equal(f.reads(), 1);
});
test('wrong head, wrong merge parents and missing commit proof stay unknown', async () => {
  for (const f of [mergeFixture({ head: 'd'.repeat(40) }), mergeFixture({ head: null }), mergeFixture({ parents: [sha, other, 'd'.repeat(40)] }), mergeFixture({ parents: [sha, other, other] }), mergeFixture({ parents: [sha, 'd'.repeat(40)] }), mergeFixture({ parents: [other, 'd'.repeat(40)] }), mergeFixture({ apiUnavailable: true })]) assert.equal((await collectEvidence(f)).verdict, 'main_health_unknown');
});

test('an unidentified failed command beside a shared guard or test cannot be called inherited', async () => {
  const f = fixture(), download = f.download;
  f.download = async path => {
    const rows = readFailureArchive(await download(path));
    return path.includes('/10/') ? archive([...rows, { ...rows[0], complete: false, failures: [], files: [] }]) : archive(rows);
  };
  const r = await collectEvidence(f); assert.equal(r.shared.length, 1); assert.equal(r.verdict, 'main_health_unknown'); assert.ok(r.unknown.length);
});
test('a malformed record invalidates its whole artifact rather than retaining a partial inherited result', async () => {
  const f = fixture(), download = f.download;
  f.download = async path => {
    const rows = readFailureArchive(await download(path));
    return path.includes('/10/') ? archive([...rows, null]) : archive(rows);
  };
  const r = await collectEvidence(f); assert.equal(r.verdict, 'main_health_unknown'); assert.equal(r.shared.length, 0);
});
test('two conflicting tested merges in one attempt remain unknown even with valid parents', async () => {
  const f = mergeFixture({ copies: 1 }), api = f.api, download = f.download, second = 'd'.repeat(40);
  f.api = async path => path === `/git/commits/${second}` ? { sha: second, parents: [{ sha }, { sha: other }] } : api(path);
  f.download = async path => {
    const rows = readFailureArchive(await download(path));
    return path.includes('/10/') ? archive([...rows, { ...rows[0], testedSha: second }]) : archive(rows);
  };
  const r = await collectEvidence(f); assert.equal(r.verdict, 'main_health_unknown'); assert.equal(r.testedSha, null);
});

// D5610 part 4 (#5610): the merge-queue run for the exact base SHA answers when the main push run has no evidence.
function queueFixture({ pushRuns = null, pushReport = null, currentReport = report([failure()]), pushAttempt = 1, pushArtifactAttempt = pushAttempt, queue = {}, queueReport = report([failure()]) } = {}) {
  const run = { id: 10, head_sha: other, workflow_id: 5, run_attempt: 1, event: 'pull_request' };
  const push = { id: 20, head_sha: sha, workflow_id: 5, run_attempt: pushAttempt, head_branch: 'main', event: 'push', conclusion: 'success', html_url: 'push-url' };
  const group = { id: 30, head_sha: sha, workflow_id: 5, run_attempt: 1, head_branch: `gh-readonly-queue/main/pr-1-${'e'.repeat(40)}`, event: 'merge_group', conclusion: 'failure', html_url: 'queue-url', ...queue };
  const runs = { 10: run, 20: push, 30: group };
  const artifact = r => ({ id: r.id, name: `ci-failures-worker-1-of-6-attempt-${r.run_attempt}`, workflow_run: { id: r.id, head_sha: r.head_sha }, size_in_bytes: 50 });
  const queries = [];
  return { queries, runId: 10, baseSha: sha,
    api: async path => {
      if (path === '/actions/runs/10') return run;
      if (path.includes('/jobs?')) return { jobs: [{ name: 'suite (worker-1-of-6)', conclusion: 'failure' }] };
      const m = /^\/actions\/runs\/(\d+)\/artifacts\?/.exec(path);
      if (m) {
        if (m[1] === '20') return { artifacts: pushReport ? [artifact({ ...push, run_attempt: pushArtifactAttempt })] : [] };
        return { artifacts: [artifact(runs[m[1]])] };
      }
      if (path.startsWith('/actions/workflows/5/runs?')) {
        assert.ok(path.includes(`head_sha=${sha}`)); queries.push(path);
        return { workflow_runs: path.includes('event=merge_group') ? [group] : (pushRuns ?? [push]) };
      }
      throw new Error('unexpected API request');
    },
    download: async path => {
      const id = /\/artifacts\/(\d+)\//.exec(path)[1];
      const row = id === '10' ? currentReport : id === '30' ? queueReport : pushReport;
      return archive([{ ...row, testedSha: runs[id].head_sha, runId: id, attempt: String(id === '20' ? pushArtifactAttempt : runs[id].run_attempt), part: 'worker-1-of-6' }]);
    },
  };
}
test('a push run without evidence falls back to the merge-queue run for the exact base SHA', async () => {
  const f = queueFixture(); const r = await collectEvidence(f);
  assert.equal(r.verdict, 'inherited_main_failure'); assert.equal(r.baseSource, 'merge_group'); assert.equal(r.baseRunUrl, 'queue-url');
  assert.ok(f.queries.some(q => q.includes('event=merge_group')));
  const clean = await collectEvidence(queueFixture({ queueReport: report([]) }));
  assert.equal(clean.verdict, 'pr_failure'); assert.equal(clean.baseSource, 'merge_group');
});
test('no push run at all still reads the merge-queue run', async () => {
  const r = await collectEvidence(queueFixture({ pushRuns: [] }));
  assert.equal(r.verdict, 'inherited_main_failure'); assert.equal(r.baseSource, 'merge_group');
  assert.ok(!r.warnings.some(w => w.includes('No completed main run')));
});
test('complete push evidence is preferred when both sources agree', async () => {
  const r = await collectEvidence(queueFixture({ pushReport: report([]), queueReport: report([]) }));
  assert.equal(r.baseSource, 'push');
  assert.equal(r.baseRunUrl, 'push-url');
  assert.deepEqual(r.own[0].baseEvidence, [{ source: 'push', runId: 20, attempt: 1 }]);
});

test('unrelated and incomplete push reports leave the exact queue run to resolve each test', async () => {
  for (const pushReport of [report([], { files: ['scripts/lib/other.test.mjs'] }), report([], { complete: false })]) {
    const clean = await collectEvidence(queueFixture({ pushReport, queueReport: report([]) }));
    assert.equal(clean.verdict, 'pr_failure');
    assert.equal(clean.own[0].baseSource, 'merge_group');
    const failed = await collectEvidence(queueFixture({ pushReport }));
    assert.equal(failed.verdict, 'inherited_main_failure');
    assert.equal(failed.shared[0].baseSource, 'merge_group');
  }
});

test('push and queue each cover different failed identities, including a guard', async () => {
  const guard = { kind: 'guard', file: 'scripts/check-guards.mjs', test: 'check-guards',
    command: ['node', 'scripts/check-guards.mjs'], guardStatus: 'failed', exitCode: 1 };
  const f = queueFixture({ pushReport: report([]), currentReport: report([failure()]),
    queueReport: report([guard], { files: [guard.file], scope: 'guards', coverageIds: [identity(guard)] }) });
  const download = f.download;
  f.download = async path => {
    const rows = readFailureArchive(await download(path));
    if (path.includes('/10/')) rows.push({ ...rows[0], failures: [guard], files: [guard.file], scope: 'guards' });
    return archive(rows);
  };
  const r = await collectEvidence(f);
  assert.equal(r.baseSource, 'mixed');
  assert.deepEqual(r.own.map(f => [f.kind, f.baseSource]), [['test', 'push']]);
  assert.deepEqual(r.shared.map(f => [f.kind, f.baseSource]), [['guard', 'merge_group']]);
});

test('disagreement at the exact base stays unknown even when push covers the whole failure', async () => {
  for (const [pushReport, queueReport] of [[report([]), report([failure()])], [report([failure()]), report([])]]) {
    const r = await collectEvidence(queueFixture({ pushReport, queueReport }));
    assert.equal(r.verdict, 'main_health_unknown');
    assert.equal(r.unknown[0].baseSource, 'mixed');
    assert.deepEqual(r.unknown[0].baseEvidence.map(e => e.runId), [20, 30]);
    assert.ok(r.warnings.some(w => w.includes('disagrees')));
  }
});

test('an old base attempt cannot contradict evidence on the exact queue run', async () => {
  const r = await collectEvidence(queueFixture({ pushReport: report([]), pushAttempt: 3, pushArtifactAttempt: 2 }));
  assert.equal(r.verdict, 'inherited_main_failure');
  assert.equal(r.shared[0].baseSource, 'merge_group');
});
test('a merge-queue run for another SHA, branch, workflow or an unfinished one is not used', async () => {
  for (const queue of [{ head_sha: 'd'.repeat(40) }, { head_branch: 'gh-readonly-queue/release/pr-1' }, { head_branch: 'main' }, { workflow_id: 6 }, { conclusion: 'cancelled' }, { conclusion: null }, { event: 'push' }]) {
    const r = await collectEvidence(queueFixture({ pushRuns: [], queue }));
    assert.equal(r.verdict, 'main_health_unknown', JSON.stringify(queue)); assert.equal(r.baseSource, null);
    assert.ok(r.warnings.some(w => w.includes('No completed main run')));
  }
});

function artifactInventoryFixture({ catalogs, missing = [] }) {
  const f = fixture({ attempt: 4 });
  const api = f.api;
  const reads = [];
  f.api = async path => {
    const m = /^\/actions\/runs\/(10|20)\/artifacts\?/.exec(path);
    return m && catalogs[m[1]] ? { artifacts: catalogs[m[1]] } : api(path);
  };
  f.download = async path => {
    const id = Number(/\/artifacts\/(\d+)\//.exec(path)[1]);
    reads.push(id);
    if (missing.includes(id)) throw new Error('The listed artifact is missing');
    const runId = id >= 200 ? 20 : 10;
    return archive([{ ...report([failure()]), runId, attempt: runId === 10 ? 4 : 1,
      testedSha: runId === 10 ? other : sha, part: 'worker-1-of-6' }]);
  };
  return { ...f, reads };
}
const listedArtifact = (id, runId = 10, attempt = 4) => ({
  id, name: `ci-failures-worker-1-of-6-attempt-${attempt}`, size_in_bytes: 100,
  workflow_run: { id: runId, head_sha: runId === 10 ? other : sha },
});

test('D10255: stale and mismatched artifacts cannot crowd out the current failure', async () => {
  const stale = Array.from({ length: 30 }, (_, i) => listedArtifact(i + 11, 10, i % 3 + 1));
  const invalid = [
    { ...listedArtifact(99), workflow_run: { id: 111, head_sha: other } },
    { ...listedArtifact(100), workflow_run: { id: 10, head_sha: sha } },
    { ...listedArtifact(101), size_in_bytes: 2 * 1024 * 1024 + 1 },
    listedArtifact(0),
    { ...listedArtifact(102), expired: true },
  ];
  for (const position of [0, 7, 19, stale.length]) {
    const artifacts = [...stale.slice(0, position), listedArtifact(45), ...stale.slice(position), ...invalid];
    const f = artifactInventoryFixture({ catalogs: { 10: artifacts, 20: [listedArtifact(201, 20, 1)] } });
    const r = await collectEvidence(f);
    assert.equal(r.shared[0].test, failure().test);
    assert.deepEqual(f.reads, [45, 201]);
    assert.deepEqual(r.artifactTruncation, []);
  }
});

test('D10255: duplicate inventory entries do not consume additional read slots', async () => {
  const duplicate = listedArtifact(46);
  const f = artifactInventoryFixture({ catalogs: { 10: [...Array(30).fill(duplicate), listedArtifact(47)], 20: [listedArtifact(201, 20, 1)] } });
  const r = await collectEvidence(f);
  assert.deepEqual(f.reads, [46, 47, 201]);
  assert.equal(r.verdict, 'inherited_main_failure');
  assert.deepEqual(r.artifactTruncation, []);
});

test('D10255: truncation on the current or base attempt is visible, bounded and never inherited', async () => {
  for (const [runId, attempt] of [[10, 4], [20, 1]]) {
    const catalogs = { 10: [listedArtifact(45)], 20: [listedArtifact(201, 20, 1)] };
    catalogs[runId] = Array.from({ length: 31 }, (_, i) => listedArtifact((runId === 10 ? 50 : 220) + i, runId, attempt));
    const f = artifactInventoryFixture({ catalogs });
    const r = await collectEvidence(f);
    assert.equal(r.verdict, 'main_health_unknown');
    assert.equal(r.unknown[0].test, failure().test);
    assert.deepEqual(f.reads.filter(id => catalogs[runId].some(a => a.id === id)), catalogs[runId].slice(0, 30).map(a => a.id));
    assert.deepEqual(r.artifactTruncation, [{ runId, attempt, eligible: 31, readLimit: 30 }]);
    assert.ok(r.warnings.some(w => w.includes('Failure artifacts exceeded the read limit; attribution is unknown.') && w.includes(`Run ${runId}, attempt ${attempt}`)));
  }
});

test('D10255: a listed artifact missing at download still names the affected attempt', async () => {
  const f = artifactInventoryFixture({ catalogs: { 10: [listedArtifact(45)], 20: [listedArtifact(201, 20, 1)] }, missing: [45] });
  const r = await collectEvidence(f);
  assert.equal(r.verdict, 'main_health_unknown');
  assert.ok(r.warnings.some(w => w.includes('artifact 45') && w.includes('run 10, attempt 4')));
});

test('D10255: a complete queue report cannot make a truncated evidence collection inherited', async () => {
  const f = artifactInventoryFixture({ catalogs: {
    10: [listedArtifact(45)], 20: Array.from({ length: 31 }, (_, i) => listedArtifact(220 + i, 20, 1)),
  } });
  const { api, download } = f;
  f.api = async path => {
    if (path.includes('event=merge_group')) return { workflow_runs: [{
      id: 30, head_sha: sha, workflow_id: 5, run_attempt: 1, event: 'merge_group',
      head_branch: 'gh-readonly-queue/main/pr-1', conclusion: 'failure',
    }] };
    if (path.includes('/runs/30/artifacts?')) return { artifacts: [listedArtifact(301, 30, 1)] };
    return api(path);
  };
  f.download = async path => path.includes('/301/') ? archive([{ ...report([failure()]), runId: 30, attempt: 1 }]) : download(path);
  const r = await collectEvidence(f);
  assert.equal(r.shared[0].baseSource, 'merge_group');
  assert.equal(r.verdict, 'main_health_unknown');
});

test('D10229: the collector reads version 2 records with their per-file list and refuses one without it', async () => {
  const v2 = (failures, uncertainFiles = []) => ({ ...report(failures), version: 2, uncertainFiles });
  assert.equal((await collectEvidence(fixture({ baseReport: v2([failure()]), currentReport: v2([failure()]) }))).verdict, 'inherited_main_failure');
  assert.equal((await collectEvidence(fixture({ baseReport: v2([]), currentReport: v2([failure()]) }))).verdict, 'pr_failure');
  assert.equal((await collectEvidence(fixture({ baseReport: v2([]), currentReport: v2([failure()], ['cloudflare-worker/test/refund.test.ts']) }))).verdict, 'main_health_unknown');
  const { uncertainFiles, ...noList } = v2([]);
  const missing = await collectEvidence(fixture({ baseReport: noList, currentReport: v2([failure()]) }));
  assert.equal(missing.verdict, 'main_health_unknown'); assert.ok(missing.warnings.length);
  assert.equal((await collectEvidence(fixture({ baseReport: v2([]), currentReport: v2([failure()], ['../private.test.ts']) }))).verdict, 'main_health_unknown');
});
