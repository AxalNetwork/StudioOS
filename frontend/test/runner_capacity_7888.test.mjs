/** D7888: real report code against deterministic GitHub metadata, never a live capacity claim.
 *
 * From frontend/test/README.md (moved by #6472): D7888: bounded read-only capacity metadata,
 * pagination, identity/timing/privacy, failure/cancel/restart and CLI GET-only checks.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { acceptanceInput } from '../../scripts/ci/runners/trace-export-8010/offer-validator.mjs';
import { assessWorkerPilot, collectCapacity, hostedDemand, overlapMetrics, validateManifest } from '../../scripts/ci/runners/verify-capacity.mjs';

import { buildPlan } from '../../scripts/test-drift-parts.mjs';
import { planDigest } from '../../scripts/ci/runner-execution.mjs';

const SOURCE = 'a'.repeat(40); const EXECUTOR = 'b'.repeat(40); const PLAN = 'c'.repeat(64);
const date = (s) => new Date(Date.UTC(2026, 10, 20, 12, 0, s)).toISOString();
function fixture() {
  const spec = { version: 1, repository: 'AxalNetwork/StudioOS', candidate_sha: SOURCE, executor_sha: EXECUTOR, plan_sha: PLAN,
    parent: { run_id: 10, attempt: 1 }, approved_group_id: 7, capability_label: 'studioos-worker-v1',
    requests: [
      { shard: 'worker-1-of-6', generation: 1, run_id: 10, attempt: 1, job_id: 101, profile: 'standard-hosted', test_step: 1 },
      { shard: 'worker-2-of-6', generation: 1, run_id: 20, attempt: 1, job_id: 201, profile: 'macos-arm64', test_step: 1 },
      { shard: 'worker-3-of-6', generation: 1, run_id: 30, attempt: 1, job_id: 301, profile: 'linux-x64', test_step: 1 },
    ], controllers: [{ job_id: 102, wait_steps: [1] }] };
  const run = (id) => ({ id, run_attempt: 1, repository: { full_name: spec.repository }, head_sha: id === 10 ? SOURCE : EXECUTOR, conclusion: 'success' });
  const job = (run_id, id, labels, start, end) => ({ id, run_id, run_attempt: 1, labels, runner_id: id + 1000, runner_name: 'private-node.example.invalid', runner_group_name: 'private group', runner_group_id: labels.includes('self-hosted') ? 7 : null,
    name: 'private account@example.invalid', created_at: date(start - 5), started_at: date(start), completed_at: date(end), conclusion: 'success',
    steps: [{ number: 1, name: 'private step', started_at: date(start), completed_at: date(end), conclusion: 'success' }] });
  const runs = new Map([10, 20, 30].map((id) => [id, run(id)]));
  const jobs = new Map([
    [10, [job(10, 101, ['ubuntu-latest'], 10, 120), job(10, 102, ['ubuntu-latest'], 20, 100)]],
    [20, [job(20, 201, ['self-hosted', 'macOS', 'ARM64', 'studioos-worker-v1'], 20, 110)]],
    [30, [job(30, 301, ['self-hosted', 'Linux', 'X64', 'studioos-worker-v1'], 30, 100)]],
  ]);
  const paths = [];
  const read = (path) => {
    paths.push(path);
    const m = /^repos\/AxalNetwork\/StudioOS\/actions\/runs\/(\d+)\/attempts\/(\d+)(?:\/jobs\?per_page=100&page=(\d+))?$/.exec(path);
    assert.ok(m, 'only fixed read-only paths are requested');
    if (!m[3]) return structuredClone(runs.get(Number(m[1])));
    const all = jobs.get(Number(m[1])); const from = (Number(m[3]) - 1) * 100;
    return { total_count: all.length, jobs: structuredClone(all.slice(from, from + 100)) };
  };
  return { spec, runs, jobs, paths, read, report: () => collectCapacity(read, spec) };
}

test('records exact requested identities separately from observed timing and anonymous assignment; never invents proof or resource figures', () => {
  const f = fixture(); const report = f.report();
  assert.deepEqual([report.requested_candidate_sha, report.requested_executor_sha, report.requested_plan_sha], [SOURCE, EXECUTOR, PLAN]);
  assert.deepEqual(report.attempts.map((r) => [r.logical_shard, r.assignment_profile, r.queue_wait_ms, r.execution_ms]), [
    ['worker-1-of-6', 'standard-hosted', 5000, 110000], ['worker-2-of-6', 'macos-arm64', 5000, 90000], ['worker-3-of-6', 'linux-x64', 5000, 70000],
  ]);
  assert.deepEqual(report.metrics, { peak_completed_job_overlap: 3, peak_completed_test_overlap: 3, three_pool_overlap_ms: 70000, known_controller_wait_overlap_ms: 80000, resource_headroom: null, provider_metered_cost: null, controller_availability: null });
  assert.deepEqual(report.controllers, [{ job_id: 102, execution_ms: 80000, declared_wait_ms: 80000, non_wait_execution_ms: 0 }]);
  assert.equal(report.live_capacity_proof, 'not_verified');
  assert.ok(report.logical_results.every((r) => r.authoritative_result === null));
  assert.ok(report.attempts.every((r) => /^runner-[a-f0-9]{16}$/.test(r.runner_ref)));
  assert.doesNotMatch(JSON.stringify(report), /private-node|private group|account@|private step|runner_name|runner_group_name/);
  f.spec.requests.push({ ...f.spec.requests[2], shard: 'worker-4-of-6', job_id: 302 });
  f.jobs.get(30).push({ ...f.jobs.get(30)[0], id: 302, runner_id: 1302 });
  const extended = f.report();
  assert.equal(extended.attempts[3].assignment_profile, 'linux-x64', 'another compatible node needs no per-host report configuration');
  assert.notEqual(extended.attempts[3].runner_ref, extended.attempts[2].runner_ref);
  assert.equal(extended.metrics.peak_completed_job_overlap, 4, 'profile equality does not collapse distinct executing nodes');
});

test('completes paginated jobs with a shared request budget and refuses truncated, failed or conflicting pages', () => {
  const f = fixture(); const original = f.jobs.get(10)[0];
  f.jobs.set(10, [...f.jobs.get(10), ...Array.from({ length: 99 }, (_, i) => ({ ...original, id: 10000 + i }))]);
  const report = f.report(); assert.equal(report.attempts.length, f.spec.requests.length);
  assert.ok(f.paths.some((p) => p.endsWith('page=2')));
  assert.throws(() => collectCapacity(f.read, f.spec, { requestCap: 1 }), /github_request_cap/);
  assert.throws(() => collectCapacity((p) => p.endsWith('page=2') ? { total_count: 101, jobs: [] } : f.read(p), f.spec), /incomplete_job_pages/);
  assert.throws(() => collectCapacity((p) => { if (p.endsWith('page=2')) throw Error('private credential'); return f.read(p); }, f.spec), /github_read_unavailable/);
});

test('measures test-step overlap separately from setup and refuses missing or out-of-job test times', () => {
  const f = fixture();
  f.jobs.get(10)[0].steps[0].completed_at = date(20);
  f.jobs.get(20)[0].steps[0].started_at = date(20);
  f.jobs.get(20)[0].steps[0].completed_at = date(30);
  f.jobs.get(30)[0].steps[0].started_at = date(40);
  f.jobs.get(30)[0].steps[0].completed_at = date(90);
  const setupOnly = f.report();
  assert.deepEqual([setupOnly.metrics.peak_completed_job_overlap, setupOnly.metrics.peak_completed_test_overlap,
    setupOnly.metrics.three_pool_overlap_ms, setupOnly.metrics.known_controller_wait_overlap_ms], [3, 1, 0, 60000]);
  const linux = f.jobs.get(30)[0];
  assert.deepEqual([setupOnly.attempts[2].test_started_at, setupOnly.attempts[2].test_completed_at,
    setupOnly.attempts[2].test_execution_ms], [date(40), date(90), 50000]);
  for (const [start, end] of [[null, date(100)], [date(10), date(100)], [date(30), date(121)], [date(100), date(30)]]) {
    linux.steps[0].started_at = start; linux.steps[0].completed_at = end;
    const unavailable = f.report();
    assert.deepEqual([unavailable.attempts[2].test_started_at, unavailable.attempts[2].test_completed_at,
      unavailable.attempts[2].test_execution_ms, unavailable.metrics.three_pool_overlap_ms], [null, null, null, 0]);
  }
  const noTestOverlap = fixture();
  for (const id of [20, 30]) {
    noTestOverlap.jobs.get(id)[0].steps[0].started_at = date(100);
    noTestOverlap.jobs.get(id)[0].steps[0].completed_at = date(100);
  }
  assert.equal(noTestOverlap.report().metrics.known_controller_wait_overlap_ms, 0);
  const missing = fixture(); const epochJob = missing.jobs.get(30)[0];
  // A missing timestamp must not be coerced to Unix zero by numeric comparisons.
  epochJob.started_at = '1970-01-01T00:00:00Z'; epochJob.completed_at = '1970-01-01T00:00:01Z';
  epochJob.steps[0].started_at = null; epochJob.steps[0].completed_at = epochJob.completed_at;
  assert.equal(missing.report().attempts[2].test_execution_ms, null);
});

test('uses separate reviewed group/capability contracts for Linux and Mac, rejecting malformed or unknown profile contracts', () => {
  const f = fixture();
  f.spec.profile_contracts = {
    'linux-x64': { group_id: 8, capability_label: 'studioos-linux-v1' },
    'macos-arm64': { group_id: 9, capability_label: 'studioos-mac-v1' },
  };
  for (const [id, group, label] of [[20, 9, 'studioos-mac-v1'], [30, 8, 'studioos-linux-v1']]) {
    f.jobs.get(id)[0].runner_group_id = group;
    f.jobs.get(id)[0].labels.splice(3, 1, label);
  }
  assert.deepEqual(f.report().attempts.map((r) => r.assignment_profile), ['standard-hosted', 'macos-arm64', 'linux-x64']);
  f.jobs.get(30)[0].runner_group_id = 7;
  assert.equal(f.report().attempts[2].assignment_profile, null);
  f.jobs.get(30)[0].runner_group_id = 8; f.jobs.get(30)[0].labels.splice(3, 1, 'studioos-worker-v1');
  assert.equal(f.report().attempts[2].assignment_profile, null);
  for (const profile_contracts of [null, [], 1, 'text', { 'standard-hosted': { group_id: 8, capability_label: 'studioos-linux-v1' } },
    { 'linux-x64': { group_id: 0, capability_label: 'studioos-linux-v1' } },
    { 'linux-x64': { group_id: 8, capability_label: 'arbitrary' } },
    { 'linux-x64': { group_id: 8, capability_label: 'studioos-linux-v1', secret: 'private' } }]) {
    assert.throws(() => validateManifest({ ...f.spec, profile_contracts }), /invalid_profile_contracts/);
  }
});

test('queued/offline jobs, wrong scope, missing timing and paid hosted labels never look like measured compatible capacity', () => {
  const f = fixture(); const linux = f.jobs.get(30)[0];
  linux.runner_id = 0; linux.started_at = null; linux.completed_at = null; linux.conclusion = null;
  const queued = f.report(); assert.equal(queued.attempts[2].assignment_profile, null); assert.equal(queued.attempts[2].execution_ms, null);
  assert.equal(queued.metrics.three_pool_overlap_ms, 0);
  linux.runner_id = 1301; linux.runner_group_id = 99;
  assert.equal(f.report().attempts[2].assignment_profile, null);
  f.jobs.get(10)[0].labels = ['ubuntu-8-core'];
  assert.equal(f.report().attempts[0].assignment_profile, null);
  f.jobs.get(10)[0].labels = ['ubuntu-latest']; f.jobs.get(10)[0].created_at = undefined;
  assert.equal(f.report().attempts[0].queue_wait_ms, null);
});

test('duplicate delivery and restart do not double-count a job; a late old success cannot satisfy the newer generation or hide a test failure', () => {
  const f = fixture(); f.spec.requests.push({ ...f.spec.requests[1] });
  assert.equal(f.report().attempts.length, 3);
  assert.deepEqual(f.report(), f.report(), 'read-only restart reproduces the report');
  const newer = { ...f.spec.requests[1], generation: 2, job_id: 202 };
  f.spec.requests.push(newer); f.jobs.get(20).push({ ...f.jobs.get(20)[0], id: 202, conclusion: 'cancelled' });
  assert.equal(f.report().logical_results.find((r) => r.logical_shard === newer.shard).observed_result, 'incomplete');
  f.jobs.get(20)[0].steps[0].conclusion = 'failure';
  assert.equal(f.report().logical_results.find((r) => r.logical_shard === newer.shard).observed_result, 'failure');
});

test('parent cancellation, skipped tests, wrong attempt and changed workflow revision cannot become success', () => {
  const f = fixture(); f.runs.get(10).conclusion = 'cancelled';
  assert.ok(f.report().logical_results.every((r) => r.observed_result === 'cancelled'));
  f.runs.get(10).conclusion = 'success'; f.jobs.get(20)[0].steps[0].conclusion = 'skipped';
  assert.equal(f.report().logical_results[1].observed_result, 'incomplete');
  f.jobs.get(20)[0].run_attempt = 2;
  assert.throws(() => f.report(), /job_identity_mismatch/);
  f.jobs.get(20)[0].run_attempt = 1; f.jobs.get(20)[0].steps[0].conclusion = 'success'; f.runs.get(20).head_sha = SOURCE;
  assert.equal(f.report().logical_results[1].observed_result, 'incomplete');
});

test('unrecorded controller phases and invalid intervals stay unknown; exact interval boundaries are not overlap', () => {
  const f = fixture(); f.spec.controllers[0].wait_steps = null;
  assert.equal(f.report().metrics.known_controller_wait_overlap_ms, null);
  assert.equal(f.report().controllers[0].non_wait_execution_ms, null);
  f.spec.controllers[0].wait_steps = [1]; f.jobs.get(10)[1].steps[0].completed_at = date(121);
  assert.equal(f.report().controllers[0].non_wait_execution_ms, null, 'invalid wait duration cannot become negative overhead');
  assert.equal(f.report().controllers[0].declared_wait_ms, null, 'waits outside the controller job are unavailable evidence');
  f.jobs.get(30)[0].completed_at = date(20);
  assert.equal(f.report().attempts[2].timing_state, 'unavailable');
  assert.equal(f.report().metrics.three_pool_overlap_ms, 0);
  assert.deepEqual(overlapMetrics([{ profile: 'standard-hosted', start: 0, end: 1 }, { profile: 'macos-arm64', start: 1, end: 2 }]), { peak_completed_job_overlap: 1, three_pool_overlap_ms: 0 });
  assert.deepEqual(overlapMetrics([
    { profile: 'standard-hosted', start: 0, end: 5 }, { profile: 'macos-arm64', start: 0, end: 5 },
    { profile: 'linux-x64', start: 0, end: 5 }, { profile: 'linux-x64', start: 4, end: 1 },
  ]), { peak_completed_job_overlap: 3, three_pool_overlap_ms: 5 }, 'an invalid interval cannot subtract actual simultaneous capacity');
});

test('invalid or forged manifest bindings are refused before reads, including private extra fields', () => {
  const f = fixture();
  for (const change of [{ repository: 'other/repo' }, { plan_sha: 'unknown' }, { verified: true }, { parent: { ...f.spec.parent, secret: 'private' } }]) {
    assert.throws(() => validateManifest({ ...f.spec, ...change }));
  }
  assert.throws(() => validateManifest({ ...f.spec, controllers: [f.spec.controllers[0], f.spec.controllers[0]] }), /duplicate_controller_phase/);
  assert.throws(() => validateManifest({ ...f.spec, controllers: [{ job_id: 102, wait_steps: [1, 1] }] }), /duplicate_controller_phase/);
  f.spec.requests.push({ ...f.spec.requests[0], shard: 'worker-6-of-6' });
  assert.throws(() => f.report(), /ambiguous_job_binding/);
  assert.deepEqual(f.paths, []);
});

test('the executable uses only GET and emits no raw private errors or manifest fields', () => {
  const f = fixture(); f.report();
  const map = Object.fromEntries([...f.paths].map((path) => [path, f.read(path)]));
  const dir = mkdtempSync(join(tmpdir(), 'capacity-7888-'));
  try {
    const manifest = join(dir, 'manifest.json'); const data = join(dir, 'responses.json');
    writeFileSync(manifest, JSON.stringify(f.spec)); writeFileSync(data, JSON.stringify(map));
    writeFileSync(join(dir, 'gh'), `#!/usr/bin/env node
import {readFileSync} from 'node:fs';
const [verb,path,flag,method] = process.argv.slice(2);
if(verb!=='api'||flag!=='--method'||method!=='GET') { process.stderr.write('private error@example.invalid'); process.exit(3); }
const data=JSON.parse(readFileSync(process.env.CAPACITY_TEST_FIXTURE,'utf8'));
if(!data[path]) process.exit(4);
console.log(JSON.stringify(data[path]));
`, { mode: 0o700 });
    const script = fileURLToPath(new URL('../../scripts/ci/runners/verify-capacity.mjs', import.meta.url));
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, CAPACITY_TEST_FIXTURE: data };
    const result = spawnSync(process.execPath, [script, '--manifest', manifest], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).live_capacity_proof, 'not_verified');
    writeFileSync(manifest, JSON.stringify({ ...f.spec, parent: { ...f.spec.parent, credential: 'private error@example.invalid' } }));
    const refused = spawnSync(process.execPath, [script, '--manifest', manifest], { env, encoding: 'utf8' });
    assert.equal(refused.status, 1);
    assert.doesNotMatch(refused.stdout + refused.stderr, /private error@/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// D7888-p3: what D8010's contract answers for one Linux part. `offer` is what `selectOffer` returned for it.
const PASSED = { status: 'success', exitCode: 0 };
const ADMITTED = { state: 'admitted', observedTest: PASSED };
const traceAnswer = (offer = ADMITTED, outcome = {}, observedTest = PASSED) => acceptanceInput({ outcome: outcome && { result: 'success', category: 'success', code: 0, cleanupComplete: true, ...outcome }, observedTest, evidence: offer });

function pilotFixture() {
  const f = fixture(); const root = mkdtempSync(join(tmpdir(), 'pilot-7974-'));
  mkdirSync(join(root, 'worker')); mkdirSync(join(root, 'front'));
  for (const [folder, count] of [['worker', 6], ['front', 2]]) for (let i = 0; i < count; i++) writeFileSync(join(root, folder, `${i}.test.mjs`), '');
  const scripts = { 'test:frontend': "node --test 'front/*.test.mjs'", 'test:worker': "node --test 'worker/*.test.mjs'", 'test:drift': 'npm run test:frontend && npm run test:worker' };
  const plan = buildPlan(scripts, {}, root); const planBytes = Buffer.from(JSON.stringify(plan));
  f.spec.plan_sha = planDigest(planBytes).slice(7); f.spec.controllers = [];
  f.spec.requests = Array.from({ length: 6 }, (_, i) => ({ shard: `worker-${i + 1}-of-6`, generation: 1, run_id: i < 2 ? 30 : 10, attempt: 1, job_id: i < 2 ? 301 + i : 101 + i, test_step: 1, profile: i < 2 ? 'linux-x64' : 'standard-hosted' }));
  const linux = f.jobs.get(30)[0]; const hosted = f.jobs.get(10)[0];
  f.jobs.set(30, [linux, { ...structuredClone(linux), id: 302, runner_id: 1302 }]);
  f.jobs.set(10, Array.from({ length: 4 }, (_, i) => ({ ...structuredClone(hosted), id: 103 + i, runner_id: 1103 + i })));
  const levels = () => Object.fromEntries(['job', 'runner', 'provider'].map(level => [level, { state: 'complete', referenceDigest: 'd'.repeat(64) }]));
  const records = f.spec.requests.map((r, i) => ({ logicalShard: r.shard, sourceSha: SOURCE, executorSha: EXECUTOR, planDigest: planDigest(planBytes), runId: r.run_id, jobId: r.job_id, attempt: 1, generation: 1, exitCode: 0, ...(i < 2 ? { traceEvidence: traceAnswer() } : {}), files: plan.parts.find(p => p.name === r.shard).files,
    machineEvidence: { digest: String(i + 1).repeat(64), source: 'provider_inventory', referenceDigest: 'e'.repeat(64) }, exercises: i ? [] : ['cancellation', 'host-loss'].map(kind => ({ kind, ...levels() })) }));
  const context = { root, scripts, planBytes, records, cleanup: records.map(r => ({ logicalShard: r.logicalShard, jobId: r.jobId, ...levels() })), evidenceKind: 'synthetic' };
  return { ...f, context, plan, assess() { return assessWorkerPilot(f.report(), context); }, close() { rmSync(root, { recursive: true, force: true }); } };
}
test('7974: six-part synthetic pilot measures two Linux plus hosted tests without publishing authority', () => {
  const f = pilotFixture(); try {
    assert.deepEqual(f.assess(), { evidence_scope: 'Worker parallel pilot (6 shards)', evidence_kind: 'synthetic', structural_result: 'consistent', reasons: [], linux_linux_hosted_overlap_ms: 70000, live_capacity_proof: 'not_verified', authoritative_result: null,
      authority_blocker: 'Trusted receipt, machine and lifecycle evidence authentication remains with #7909; observations cannot publish a check.' });
    f.context.evidenceKind = 'observed';
    assert.equal(f.assess().live_capacity_proof, 'not_verified', 'even consistent caller observations cannot create live authority');
  } finally { f.close(); }
});
const pilotCases = [
  ['missing hosted test time', f => { f.jobs.get(10)[0].steps[0].started_at = null; }, 'test_interval_unavailable'],
  ['invented evidence kind', f => { f.context.evidenceKind = 'verified'; }, 'evidence_kind_invalid'],
  ['no overlap', f => { f.jobs.get(30)[1].steps[0].started_at = date(100); }, 'no_linux_linux_hosted_test_overlap'],
  ['same runner', f => { f.jobs.get(30)[1].runner_id = 1301; }, 'distinct_runner_ids_required'],
  ['same machine', f => { f.context.records[1].machineEvidence.digest = '1'.repeat(64); }, 'independent_machine_evidence_required'],
  ['unsupported machine claim', f => { f.context.records[0].machineEvidence.source = 'runner_name'; }, 'independent_machine_evidence_required'],
  ['wrong candidate', f => { f.context.records[0].sourceSha = EXECUTOR; }, 'execution_binding_mismatch'],
  ['wrong executor', f => { f.context.records[0].executorSha = SOURCE; }, 'execution_binding_mismatch'],
  ['wrong plan', f => { f.context.planBytes = Buffer.from('{}'); }, 'plan_unavailable_or_invalid'],
  ['wrong record plan', f => { f.context.records[0].planDigest = 'sha256:' + '0'.repeat(64); }, 'execution_binding_mismatch'],
  ['duplicate plan file', f => { f.plan.parts.find(p => p.name === 'worker-2-of-6').files = f.plan.parts.find(p => p.name === 'worker-1-of-6').files; f.context.planBytes = Buffer.from(JSON.stringify(f.plan)); f.spec.plan_sha = planDigest(f.context.planBytes).slice(7); for (const r of f.context.records) r.planDigest = planDigest(f.context.planBytes); }, 'plan_unavailable_or_invalid'],
  ['missing part', f => { f.spec.requests.pop(); }, 'six_authoritative_parts_required'],
  ['duplicate logical result', f => { f.context.records[1].logicalShard = 'worker-1-of-6'; }, 'six_authoritative_parts_required'],
  ['missing executed file', f => { f.context.records[0].files = []; }, 'executed_file_coverage_mismatch'],
  ['skipped', f => { f.jobs.get(30)[0].steps[0].conclusion = 'skipped'; }, 'work_not_successful'],
  ['cancelled', f => { f.runs.get(10).conclusion = 'cancelled'; }, 'parent_not_successful'],
  ['timed out', f => { f.jobs.get(30)[0].conclusion = 'timed_out'; }, 'work_not_successful'],
  ['failed', f => { f.context.records[0].exitCode = 1; }, 'work_not_successful'],
  ['unknown', f => { f.jobs.get(30)[0].steps[0].conclusion = null; }, 'work_not_successful'],
  ...['job', 'runner', 'provider'].map(level => [`missing ${level} cleanup`, f => { delete f.context.cleanup[0][level]; }, 'cleanup_incomplete']),
  ['host-loss cleanup absent', f => { f.context.records[0].exercises.pop(); }, 'recovery_cleanup_unproved'],
  ...[0, 1].flatMap(i => [
    ['no trace evidence', f => { delete f.context.records[i].traceEvidence; }, 'trace_evidence_unavailable'],
    ['an absent offer', f => { f.context.records[i].traceEvidence = traceAnswer({ state: 'unavailable', reason: 'evidence_unavailable' }); }, 'trace_evidence_unavailable'],
    ['an incomplete offer', f => { f.context.records[i].traceEvidence = traceAnswer({ state: 'incomplete', reason: 'evidence_incomplete' }); }, 'trace_evidence_unavailable'],
    ['a refused offer', f => { f.context.records[i].traceEvidence = traceAnswer({ state: 'refused', reason: 'offer_digest_mismatch' }); }, 'trace_evidence_unavailable'],
    ['two producers for one part', f => { f.context.records[i].traceEvidence = traceAnswer({ state: 'refused', reason: 'evidence_conflicting' }); }, 'trace_evidence_unavailable'],
    ['a sealed result the supervisor did not see', f => { f.context.records[i].traceEvidence = traceAnswer({ state: 'admitted', observedTest: { status: 'success', exitCode: 1 } }); }, 'trace_evidence_unavailable'],
    ['a lost host', f => { f.context.records[i].traceEvidence = traceAnswer(ADMITTED, null); }, 'trace_evidence_unavailable'],
    ['evidence whose cleanup is unproved', f => { f.context.records[i].traceEvidence = traceAnswer(ADMITTED, { cleanupComplete: false }); }, 'trace_evidence_unavailable'],
    ['a bare yes', f => { f.context.records[i].traceEvidence = { acceptable: true }; }, 'trace_evidence_unavailable'],
    ['a truthy string for yes', f => { f.context.records[i].traceEvidence.acceptable = 'true'; }, 'trace_evidence_unavailable'],
    ['a yes that carries a refusal', f => { f.context.records[i].traceEvidence.evidenceReason = 'offer_truncated'; }, 'trace_evidence_contradictory'],
    ['a yes for a failed test', f => { f.context.records[i].traceEvidence.testResult = 'failure'; }, 'trace_evidence_contradictory'],
    ['a yes in a failure category', f => { f.context.records[i].traceEvidence.category = 'infrastructure'; }, 'trace_evidence_contradictory'],
    ['a yes without cleanup', f => { f.context.records[i].traceEvidence.cleanupComplete = false; }, 'trace_evidence_contradictory'],
    ['a yes with another exit code', f => { f.context.records[i].traceEvidence.exitCode = 1; }, 'trace_evidence_contradictory'],
  ].map(([name, change, reason]) => [`${name} on Linux part ${i + 1}`, change, reason])),
  ['Mac placement', f => { f.spec.requests[0].profile = 'macos-arm64'; }, 'pilot_placement_mismatch'],
];
for (const [name, breakEvidence, reason] of pilotCases) test(`7974 rejects ${name}`, () => {
  const f = pilotFixture(); try { breakEvidence(f); const result = f.assess(); assert.equal(result.structural_result, 'incomplete'); assert.ok(result.reasons.includes(reason), JSON.stringify(result)); } finally { f.close(); }
});

test('D7888: a hosted part needs no trace offer, since D8010 exports only from the self-hosted container', () => {
  const f = pilotFixture(); try {
    assert.ok(f.context.records.slice(2).every(r => !('traceEvidence' in r)));
    assert.deepEqual(f.assess().reasons, []);
  } finally { f.close(); }
});

test('7974: one millisecond is observed overlap, not an invented one-minute threshold', () => {
  const f = pilotFixture(); try {
    f.jobs.get(30)[1].steps[0].started_at = new Date(Date.parse(date(100)) - 1).toISOString();
    assert.equal(f.assess().structural_result, 'consistent');
    assert.equal(f.assess().linux_linux_hosted_overlap_ms, 1);
  } finally { f.close(); }
});

// D7888 hosted demand: what the hosted pool ran in one window, read from job rows a person fetched.
// It measures demand and waits only; it never claims that added capacity exists.
const at = (min) => new Date(Date.UTC(2026, 11, 12, 18, 0, 0) + min * 60000).toISOString();
const hostedJob = (created, started, completed, extra = {}) => ({ created_at: at(created), started_at: at(started), completed_at: completed == null ? null : at(completed), status: completed == null ? 'in_progress' : 'completed', labels: ['ubuntu-latest'], ...extra });
const WINDOW = { from: at(0), to: at(60) };

test('D7888 demand: running levels, peak, median and time at each level come from the job intervals', () => {
  const jobs = [hostedJob(0, 0, 30), hostedJob(5, 10, 20), hostedJob(5, 15, 25), hostedJob(40, 40, 50)];
  const d = hostedDemand(jobs, WINDOW);
  assert.equal(d.peak_running, 3);
  assert.equal(d.peak_at, at(15));
  assert.equal(hostedDemand([...jobs, hostedJob(41, 42, 44), hostedJob(41, 43, 45)], WINDOW).peak_at, at(15)); // three again at 43 (with the 40-50 job): the first time is reported
  assert.deepEqual(d.ms_at_running, { 1: 25 * 60000, 2: 10 * 60000, 3: 5 * 60000 });
  assert.equal(d.median_running, 1); // 20 idle minutes + 25 at one reach half of 60
  assert.equal(d.live_capacity_proof, 'not_verified');
  assert.deepEqual([d.jobs, d.started, d.not_started], [4, 4, 0]);
});

test('D7888 demand: waits are quantiles of start minus creation, and a long wait records how many already ran', () => {
  // Waits 0, 1, 12 and 2 minutes; the second job starts at minute 2, the instant the third is created, so it counts as running then.
  const jobs = [hostedJob(0, 0, 40), hostedJob(1, 2, 40), hostedJob(2, 14, 20), hostedJob(3, 5, 6)];
  const d = hostedDemand(jobs, { ...WINDOW, longWaitMin: 10 });
  assert.deepEqual(d.wait_minutes, { p50: 1, p90: 12, p99: 12, max: 12 }); // nearest rank: p50 of four is the second
  assert.deepEqual(d.long_waits, { threshold_min: 10, count: 1, running_at_creation: { median: 2, min: 2, max: 2 } });
  assert.equal(hostedDemand(jobs, { ...WINDOW, longWaitMin: 13 }).long_waits.count, 0);
});

test('D7888 demand: a job GitHub still shows queued is not started, though GitHub filled its started_at', () => {
  const jobs = [hostedJob(0, 0, 10), { ...hostedJob(20, 20, null), status: 'queued' }];
  const d = hostedDemand(jobs, WINDOW);
  assert.deepEqual([d.started, d.not_started], [1, 1]);
  assert.equal(d.peak_running, 1);
  assert.deepEqual(d.open_waits, { count: 1, max_minutes: 40 });
  assert.equal(d.wait_minutes.max, 0);
});

test('D7888 demand: the window clips intervals and drops jobs created outside it; labels are counted apart', () => {
  const jobs = [hostedJob(-10, -10, 10), hostedJob(50, 55, 90), hostedJob(70, 70, 80),
    hostedJob(1, 1, 2, { labels: [] }), hostedJob(1, 1, 2, { labels: ['self-hosted', 'linux'] })];
  const d = hostedDemand(jobs, WINDOW);
  assert.equal(d.jobs, 3);
  assert.deepEqual([d.hosted_label_jobs, d.other_label_jobs, d.unlabelled_jobs], [1, 1, 1]);
  // 55-60 one job (clipped from 90); 1-2 the unlabelled and the self-hosted job together
  assert.deepEqual(d.ms_at_running, { 1: 5 * 60000, 2: 1 * 60000 });
});

test('D7888 demand: nothing ran means unknown, not zero; bad input is refused by name', () => {
  const d = hostedDemand([], WINDOW);
  assert.equal(d.peak_running, null);
  assert.equal(d.median_running, null);
  assert.deepEqual(d.wait_minutes, { p50: null, p90: null, p99: null, max: null });
  assert.equal(d.long_waits.running_at_creation, null);
  assert.throws(() => hostedDemand([], { from: at(10), to: at(0) }), /invalid_demand_window/);
  assert.throws(() => hostedDemand([], { from: 'not a date', to: at(0) }), /invalid_demand_window/);
  assert.throws(() => hostedDemand({}, WINDOW), /invalid_demand_jobs/);
  assert.throws(() => hostedDemand([], { ...WINDOW, longWaitMin: 0 }), /invalid_long_wait/);
});

test('D7888 demand CLI reads a local file only and reports a missing file by name', () => {
  const dir = mkdtempSync(join(tmpdir(), 'demand-7888-'));
  try {
    const file = join(dir, 'jobs.json');
    writeFileSync(file, JSON.stringify({ jobs: [hostedJob(0, 2, 10)] }));
    const script = fileURLToPath(new URL('../../scripts/ci/runners/verify-capacity.mjs', import.meta.url));
    const env = { ...process.env, PATH: dir }; // no gh on PATH: a network read would fail
    const ok = spawnSync(process.execPath, [script, '--demand', file, '--from', WINDOW.from, '--to', WINDOW.to], { encoding: 'utf8', env });
    assert.equal(ok.status, 0, ok.stderr);
    const out = JSON.parse(ok.stdout);
    assert.deepEqual([out.peak_running, out.wait_minutes.max, out.live_capacity_proof], [1, 2, 'not_verified']);
    const missing = spawnSync(process.execPath, [script, '--demand', join(dir, 'none.json'), '--from', WINDOW.from, '--to', WINDOW.to], { encoding: 'utf8', env });
    assert.equal(missing.status, 1);
    assert.equal(JSON.parse(missing.stderr).reason, 'demand_jobs_unavailable');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
