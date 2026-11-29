// #7148 (D7148): the staging shadow release's guard, gate, record contract and baseline, each on the committed files and on fixtures.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ACTIVATION, ACTIVE_PATH, CANNOT_PROVE, PRODUCTION_WORKFLOW, STAGED_PATH, STAGING_LOCK,
  activationProblems, artifactName, buildRecord, gateDecision, isoWeek, parseYaml, productionCallProblems,
  releaseFromRun, renderSummary, summarize, validateRecord, workflowProblems,
} from './stagingShadow.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const TOML = read('wrangler.toml');
const STAGED = read(STAGED_PATH);
const PROD = read(PRODUCTION_WORKFLOW);
const SHA = 'a'.repeat(40);
const RUN = 'stg20261201';

/** Replace exactly one occurrence, so a fixture that no longer matches fails loudly instead of testing nothing. */
function mutate(src, from, to) {
  assert.equal(src.split(from).length, 2, `fixture anchor not found exactly once: ${from}`);
  return src.replace(from, to);
}
const tenth = (x) => (Math.round(x * 10) / 10).toFixed(1);
const problemsOf = (src) => workflowProblems(src, TOML);
const expectProblem = (src, re) => {
  const p = problemsOf(src);
  assert.ok(p.some((x) => re.test(x)), `expected a problem matching ${re}, got:\n${p.join('\n') || '(none)'}`);
};

test('the committed staging workflow passes the guard and sits where GitHub does not load it', () => {
  assert.deepEqual(problemsOf(STAGED), []);
  assert.ok(!existsSync(new URL(`../../${ACTIVE_PATH}`, import.meta.url)), 'activation moves it (D7148 §6); until then it stays staged');
  assert.equal(execFileSync(process.execPath, ['scripts/staging-shadow.mjs', 'check'], { cwd: ROOT, encoding: 'utf8' }).startsWith('✓'), true);
});

test('it stays disabled until #7147 verifies the staging resources (D7148 §6)', () => {
  // The activation PR changes this line, with #7147's evidence, in the same PR that moves the file.
  assert.equal(ACTIVATION.active, false);
  assert.deepEqual(activationProblems(), []);
  const today = gateDecision({ sha: SHA, fixtureRun: RUN, toml: TOML });
  assert.equal(today.run, false);
  assert.ok(today.reasons.some((r) => /activation record says disabled/.test(r)));
  assert.ok(today.reasons.some((r) => /\[env\.preview\] ids are unprovisioned/.test(r)));
});

test('the gate opens only with activation, evidence, real ids and a clean static preflight', () => {
  let n = 0;
  const provisioned = TOML.replace(/"REPLACE_WITH_[A-Z0-9_]+"/g, (m) => {
    n++;
    return /D1/.test(m) ? `"0000000${n}-0000-4000-8000-00000000000${n}"` : `"${String(n).padStart(32, 'f')}"`;
  });
  assert.ok(n >= 4, 'the fixture provisions every placeholder');
  const evidence = 'https://github.com/AxalNetwork/StudioOS/issues/7147#issuecomment-123';
  assert.deepEqual(gateDecision({ sha: SHA, fixtureRun: RUN, toml: provisioned, activation: { active: true, evidence } }), { run: true, reasons: [] });
  assert.equal(gateDecision({ sha: SHA, fixtureRun: '', toml: provisioned, activation: { active: true, evidence } }).run, false, 'the probes need the #7147 fixture run');
  assert.equal(gateDecision({ sha: SHA, fixtureRun: RUN, toml: TOML, activation: { active: true, evidence } }).run, false, 'placeholders keep it shut');
  const noEvidence = gateDecision({ sha: SHA, fixtureRun: RUN, toml: provisioned, activation: { active: true, evidence: 'https://github.com/AxalNetwork/StudioOS/issues/7148#issuecomment-1' } });
  assert.equal(noEvidence.run, false);
  assert.ok(noEvidence.reasons.some((r) => /without a #7147 comment/.test(r)));
  assert.equal(gateDecision({ sha: 'main', fixtureRun: RUN, toml: provisioned, activation: { active: true, evidence } }).run, false, 'only an exact commit');
  const unsafe = provisioned.replace('database_name = "studioos-db-preview"', 'database_name = "studioos-db"');
  assert.equal(gateDecision({ sha: SHA, fixtureRun: RUN, toml: unsafe, activation: { active: true, evidence } }).run, false, 'a preview naming production D1 is refused');
});

// Each row breaks one rule in a copy of the committed workflow; the guard must name it.
const MUTATIONS = [
  ['a push trigger', ['on:\n  workflow_call:', 'on:\n  push:\n    branches: [main]\n  workflow_call:'], /only trigger must be workflow_call/],
  ['a dispatch trigger', ['on:\n  workflow_call:', 'on:\n  workflow_dispatch:\n  workflow_call:'], /only trigger must be workflow_call/],
  ['the production environment', ['    environment: staging\n', '    environment: production\n'], /environment production|production environment/],
  ['--env production', ['--env preview --var', '--env production --var'], /production environment|without --env preview/],
  ['another environment', ['    environment: staging\n', '    environment: staging-ops\n'], /environment staging-ops \(only staging\)/],
  ['another lock', [`group: ${STAGING_LOCK}`, 'group: some-other-lock'], /concurrency group some-other-lock/],
  ['an untargeted migration', ['node scripts/migrate-d1.mjs --preview | tee', 'node scripts/migrate-d1.mjs | tee'], /migrate-d1\.mjs run without --preview/],
  ['the production lock', [`group: ${STAGING_LOCK}`, 'group: studioos-production-release'], /production lock|only studioos-staging-release/],
  ['no lock', [`    concurrency:\n      group: ${STAGING_LOCK}\n      cancel-in-progress: false\n`, ''], /must hold studioos-staging-release/],
  ['cancel in progress', ['cancel-in-progress: false', 'cancel-in-progress: true'], /cancel-in-progress/],
  ['a production secret', ['CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}\n          CANDIDATE_SHA', 'CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}\n          MAGIC: ${{ secrets.MAGIC_PROBE_EMAIL }}\n          CANDIDATE_SHA'], /reads secret MAGIC_PROBE_EMAIL/],
  ['a secrets file', ['WORKER_DEPLOY_VERSION:${CANDIDATE_SHA}"', 'WORKER_DEPLOY_VERSION:${CANDIDATE_SHA}" --secrets-file s.json'], /secrets file/],
  ['a secret put', ['node scripts/migrate-d1.mjs --preview | tee', 'npx wrangler secret put X --env preview; node scripts/migrate-d1.mjs --preview | tee'], /writes Worker secrets/],
  ['the production D1 id', ['node scripts/migrate-d1.mjs --preview | tee', 'echo 16a23acd-c82e-4ff1-a6c0-408e3eb014c8; node scripts/migrate-d1.mjs --preview | tee'], /production d1_databases:database_id/],
  ['the production D1 name', ['node scripts/migrate-d1.mjs --preview | tee', 'echo studioos-db; node scripts/migrate-d1.mjs --preview | tee'], /production d1_databases:database_name studioos-db/],
  ['a production KV id', ['node scripts/migrate-d1.mjs --preview | tee', 'echo 8dc26ed83d154d0ebbfcbc51f592d67c; node scripts/migrate-d1.mjs --preview | tee'], /production kv_namespaces:id/],
  ['a production queue', ['node scripts/migrate-d1.mjs --preview | tee', 'echo studioos-agent-queue; node scripts/migrate-d1.mjs --preview | tee'], /production .*studioos-agent-queue/],
  ['a production bucket', ['node scripts/migrate-d1.mjs --preview | tee', 'echo studioos-backups; node scripts/migrate-d1.mjs --preview | tee'], /production r2_buckets:bucket_name studioos-backups/],
  ['the production Worker', ['--env preview --var', '--name studioos --env preview --var'], /production worker:name studioos/],
  ['a production host', ['node scripts/migrate-d1.mjs --preview | tee', 'curl https://axal.vc/api/health; node scripts/migrate-d1.mjs --preview | tee'], /production routes:pattern axal\.vc/],
  ['no inference stub', ['--var "AGENT_INFERENCE_STUB:deterministic" ', ''], /inference stub/],
  ['no deploy version', [' --var "WORKER_DEPLOY_VERSION:${CANDIDATE_SHA}"', ''], /WORKER_DEPLOY_VERSION/],
  ['migrations on production', ['node scripts/migrate-d1.mjs --preview | tee', 'node scripts/migrate-d1.mjs --remote | tee'], /without --preview|--remote/],
  ['a branch database', ['node scripts/migrate-d1.mjs --preview | tee', 'node scripts/migrate-d1.mjs --preview --branch fr | tee'], /--branch/],
  ['D1 by hand', ['node scripts/migrate-d1.mjs --preview | tee', 'npx wrangler d1 execute x --file a.sql; node scripts/migrate-d1.mjs --preview | tee'], /other than through migrate-d1/],
  ['a write permission', ['    environment: staging\n    runs-on: ubuntu-latest\n    timeout-minutes: 30\n    continue-on-error: true\n    permissions:\n      contents: read', '    environment: staging\n    runs-on: ubuntu-latest\n    timeout-minutes: 30\n    continue-on-error: true\n    permissions:\n      contents: write'], /contents: write/],
  ['top-level permissions', ['permissions: {}', 'permissions: read-all'], /top-level permissions/],
  ['an unpinned action', ['actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9', 'actions/upload-artifact@v7'], /not pinned/],
  ['a red shadow', ['    continue-on-error: true\n    permissions:', '    permissions:'], /continue-on-error/],
  ['no gate', ["    if: needs.gate.outputs.run == 'true'\n", ''], /gate job says run == 'true'/],
  ['secrets in the gate', ['          FIXTURE_RUN: ${{ inputs.fixture_run }}\n        run: node scripts/staging-shadow.mjs gate', '          FIXTURE_RUN: ${{ inputs.fixture_run }}\n          T: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n        run: node scripts/staging-shadow.mjs gate'], /gate: reads secrets outside the staging environment/],
  ['probes that can turn the run red', ["        if: steps.record.outputs.outcome == 'published'\n        continue-on-error: true\n", "        if: steps.record.outputs.outcome == 'published'\n"], /probe step must be continue-on-error/],
  ['probes on a failed release', ["        if: steps.record.outputs.outcome == 'published'\n", '        if: always()\n'], /probe step must run only on a published record/],
  ['probes reading something else', ['--release "$RUNNER_TEMP/staging-release/staging-release.json"', '--release other.json'], /read staging-release\.json/],
  ['no probes', ['        run: node scripts/staging-qualification.mjs --release', '        run: echo node --release'], /exactly one staging-qualification\.mjs step/],
];

for (const [name, [from, to], re] of MUTATIONS) {
  test(`the guard refuses ${name}`, () => expectProblem(mutate(STAGED, from, to), re));
}

test('the guard ignores comments that explain production', () => {
  assert.match(STAGED, /studioos-production-release/, 'the header names the lock it must never hold');
  assert.deepEqual(problemsOf(`${STAGED}\n# studioos-db 16a23acd-c82e-4ff1-a6c0-408e3eb014c8 --env production\n`), []);
  // A production name inside a longer name is not production's: `studioos-preview`, `x-studioos-db`.
  const longer = mutate(STAGED, 'node scripts/migrate-d1.mjs --preview | tee', 'echo x-studioos-db x-studioos; node scripts/migrate-d1.mjs --preview | tee');
  assert.deepEqual(problemsOf(longer), []);
});

test('production never waits on the staging shadow', () => {
  assert.deepEqual(productionCallProblems(PROD), [], 'today it calls nothing');
  const wf = parseYaml(PROD);
  assert.ok(wf.jobs.admission && wf.jobs.deploy, 'the production jobs the fixtures attach to');
  const caller = [
    '  staging-shadow:',
    '    needs: admission',
    "    if: needs.admission.outputs.decision == 'verified'",
    '    uses: ./.github/workflows/staging-shadow-release.yml',
    '    with:',
    '      candidate_sha: ${{ github.sha }}',
    '    permissions:',
    '      contents: read',
    '',
  ].join('\n');
  const called = mutate(PROD, '\n  deploy:\n', `\n${caller}  deploy:\n`);
  assert.deepEqual(productionCallProblems(called), [], 'the D7148 §6 shape is clean');
  const gated = mutate(called, '    needs: admission\n    if: needs.admission.outputs.decision == \'verified\'\n    runs-on', '    needs: [admission, staging-shadow]\n    if: needs.admission.outputs.decision == \'verified\'\n    runs-on');
  assert.ok(productionCallProblems(gated).some((p) => /^deploy: waits on the staging shadow/.test(p)));
  assert.ok(productionCallProblems(gated).some((p) => /^spa-smoke: waits/.test(p)), 'transitively');
  assert.ok(productionCallProblems(mutate(called, '      candidate_sha: ${{ github.sha }}\n', '      candidate_sha: ${{ github.sha }}\n    secrets: inherit\n')).some((p) => /passes secrets/.test(p)));
  assert.ok(productionCallProblems(mutate(called, "    if: needs.admission.outputs.decision == 'verified'\n    uses:", '    uses:')).some((p) => /verified candidate/.test(p)));
  assert.ok(productionCallProblems(mutate(called, '    needs: admission\n    if: needs.admission.outputs.decision == \'verified\'\n    uses:', "    if: needs.admission.outputs.decision == 'verified'\n    uses:")).some((p) => /after admission/.test(p)));
});

const DEPLOY_LOG = [
  'Uploaded studioos-preview (4.20 sec)',
  'Deployed studioos-preview triggers (1.10 sec)',
  '  https://studioos-preview.axal-team.workers.dev',
  '  schedule: */5 * * * *',
  'Current Version ID: 0f1e2d3c-4b5a-4968-8776-655443322110',
].join('\n');
const PHASES_OK = { isolation: 'success', plan: 'success', migrations: 'success', publish: 'success' };

test('the record the probes read: published', () => {
  const r = buildRecord({ sha: SHA, runId: 7, runAttempt: 1, startedAt: '2026-12-01T10:00:00Z', finishedAt: '2026-12-01T10:04:30Z', phases: PHASES_OK, deployLog: DEPLOY_LOG, fixtureRun: RUN });
  assert.deepEqual(validateRecord(r), []);
  assert.equal(r.outcome, 'published');
  assert.equal(r.failed_step, null);
  assert.equal(r.duration_seconds, 270);
  assert.equal(r.worker_version_id, '0f1e2d3c-4b5a-4968-8776-655443322110');
  assert.equal(r.base_url, 'https://studioos-preview.axal-team.workers.dev');
  // D7149's input, field for field: { sha, worker_version_id, base_url, d1_name, fixture_run }.
  assert.deepEqual([r.sha, r.d1_name, r.fixture_run], [SHA, 'studioos-db-preview', RUN]);
  assert.ok(validateRecord({ ...r, fixture_run: null }).some((p) => /probes need all three/.test(p)));
  assert.ok(validateRecord({ ...r, base_url: `${r.base_url}/` }).some((p) => /bare staging/.test(p)));
  assert.ok(validateRecord({ ...r, d1_name: 'studioos-db' }).some((p) => /d1_name/.test(p)));
  assert.ok(validateRecord({ ...r, fixture_run: 'BAD RUN' }).some((p) => /fixture run id/.test(p)));
  assert.equal(r.worker_deploy_version, SHA);
  assert.deepEqual(r.cannot_prove, [...CANNOT_PROVE]);
  assert.equal(artifactName(SHA, 1), `staging-release-${SHA}-1`);
  const summary = renderSummary(r);
  for (const line of CANNOT_PROVE) assert.ok(summary.includes(line), 'every summary says what it cannot prove');
  assert.match(summary, /Shadow: production does not wait/);
});

test('the record the probes read: failed, and a production host is a failure', () => {
  const failed = buildRecord({ sha: SHA, startedAt: '2026-12-01T10:00:00Z', finishedAt: '2026-12-01T10:01:00Z', phases: { ...PHASES_OK, migrations: 'failure', publish: '' }, deployLog: '' });
  assert.deepEqual(validateRecord(failed), []);
  assert.equal(failed.outcome, 'failed');
  assert.equal(failed.failed_step, 'migrations');
  assert.equal(failed.phases.publish, 'skipped');
  const cancelled = buildRecord({ sha: SHA, phases: { ...PHASES_OK, publish: 'cancelled' }, deployLog: DEPLOY_LOG });
  assert.deepEqual([cancelled.outcome, cancelled.failed_step], ['failed', 'publish'], 'a cancelled publish is not published');
  const skipped = buildRecord({ sha: SHA, phases: { ...PHASES_OK, plan: undefined }, deployLog: DEPLOY_LOG });
  assert.deepEqual([skipped.outcome, skipped.failed_step], ['failed', 'plan'], 'a skipped phase is not success');
  const hijack = buildRecord({ sha: SHA, startedAt: '2026-12-01T10:00:00Z', finishedAt: '2026-12-01T10:01:00Z', phases: PHASES_OK, deployLog: `${DEPLOY_LOG}\n  axal.vc (custom domain)` });
  assert.equal(hijack.outcome, 'failed');
  assert.equal(hijack.failed_step, 'routes');
  assert.deepEqual(hijack.foreign_hosts, ['axal.vc']);
  assert.match(renderSummary(hijack), /must name only workers\.dev/);
  const route = buildRecord({ sha: SHA, phases: PHASES_OK, deployLog: `${DEPLOY_LOG}\n  studio.example.com/* (zone name: example.com)` });
  assert.deepEqual([route.outcome, route.foreign_hosts], ['failed', ['studio.example.com']], 'any zone route, not only axal.vc');
  assert.deepEqual(validateRecord({ ...hijack, fixture_run: RUN, outcome: 'published', failed_step: null }), ['published with a failed phase or a foreign host'], 'a published record with a foreign host is refused');
  assert.ok(validateRecord({ ...failed, worker: 'studioos' }).some((p) => /not a staging record/.test(p)));
  assert.ok(validateRecord({ ...failed, cannot_prove: [] }).some((p) => /cannot_prove/.test(p)));
  assert.ok(validateRecord({ ...failed, worker_deploy_version: 'b'.repeat(40) }).some((p) => /worker_deploy_version/.test(p)));
});

const step = (name, conclusion, started, completed) => ({ name, conclusion, started_at: started, completed_at: completed });
const run = (id, created, deployConclusion, steps, admitted = created) => ({
  id, head_sha: String(id).padStart(40, '0'), event: 'push', created_at: created,
  jobs: [
    { name: 'Verify the exact main candidate', conclusion: 'success', completed_at: admitted },
    { name: 'build and deploy studioos Worker', conclusion: deployConclusion, completed_at: steps.at(-1)?.completed_at ?? created, steps },
  ],
});

test('a release is a deploy job that reached a runner', () => {
  assert.equal(releaseFromRun(run(1, '2026-11-20T10:00:00Z', 'cancelled', [])), null, 'a cancelled wait is not a release');
  assert.equal(releaseFromRun({ id: 2, jobs: [] }), null);
  const ok = releaseFromRun(run(3, '2026-11-20T10:00:00Z', 'success', [
    step('Set up job', 'success', '2026-11-20T10:02:00Z', '2026-11-20T10:02:01Z'),
    step('Apply pending D1 migrations', 'success', '2026-11-20T10:03:00Z', '2026-11-20T10:03:30Z'),
    step('Deploy to Cloudflare Worker', 'success', '2026-11-20T10:03:30Z', '2026-11-20T10:04:30Z'),
  ], '2026-11-20T10:01:00Z'));
  assert.equal(ok.outcome, 'success');
  assert.equal(ok.live_at, '2026-11-20T10:04:30Z');
  assert.equal(ok.d1_written, true);
  const bad = releaseFromRun(run(4, '2026-11-20T11:00:00Z', 'failure', [
    step('Set up job', 'success', '2026-11-20T11:01:00Z', '2026-11-20T11:01:01Z'),
    step('Verify the production environment branch policy', 'failure', '2026-11-20T11:01:01Z', '2026-11-20T11:01:05Z'),
    step('Apply pending D1 migrations', 'skipped', null, null),
  ]));
  assert.equal(bad.outcome, 'failure');
  assert.equal(bad.failed_step, 'Verify the production environment branch policy');
  assert.equal(bad.d1_written, false);
});

test('summarize: merge to live, failures per week, minutes to healthy', () => {
  const rel = (id, merged, outcome, completed, extra = {}) => ({ run_id: id, merged_at: merged, admitted_at: merged, deploy_started_at: merged, deploy_completed_at: completed, live_at: outcome === 'success' ? completed : null, outcome, failed_step: outcome === 'success' ? null : 'Apply pending D1 migrations', d1_written: outcome !== 'success', ...extra });
  const s = summarize([
    rel(1, '2026-11-16T10:00:00Z', 'success', '2026-11-16T10:04:00Z'),
    rel(2, '2026-11-17T10:00:00Z', 'failure', '2026-11-17T10:03:00Z'),
    rel(3, '2026-11-17T11:00:00Z', 'success', '2026-11-17T11:02:00Z'),
    rel(4, '2026-11-24T10:00:00Z', 'failure', '2026-11-24T10:01:00Z'),
  ], { asOf: '2026-11-24T11:01:00Z' });
  assert.equal(s.releases, 4);
  assert.deepEqual(s.merge_to_live_minutes, { median: 3, p90: 3.8, min: 2, max: 4 });
  assert.deepEqual(s.failed_per_week, { '2026-W47': { releases: 3, failed: 1 }, '2026-W48': { releases: 1, failed: 1 } });
  assert.deepEqual(s.recoveries.map((r) => [r.run_id, r.minutes, r.open]), [[2, 59, false], [4, 60, true]]);
  assert.deepEqual(s.recovery_minutes, { median: 59, max: 59, open: 1 });
  assert.equal(s.failed_after_d1_write, 2);
  assert.equal(isoWeek('2026-11-29T23:59:00Z'), '2026-W48');
  assert.equal(isoWeek('2026-11-30T00:00:00Z'), '2026-W49');
  assert.equal(isoWeek('2027-01-01T00:00:00Z'), '2026-W53');
});

test('the committed 30-release baseline is what summarize computes from its own rows', () => {
  const report = JSON.parse(read('documentation/audits/RELEASE_BASELINE_2026-11-29.json'));
  assert.equal(report.releases.length, 30);
  assert.deepEqual(report.summary, summarize(report.releases, { asOf: report.collected_at }));
  const md = read('documentation/audits/RELEASE_BASELINE_2026-11-29.md');
  const { summary } = report;
  assert.ok(md.includes(`| Went live | ${summary.succeeded} |`) && md.includes(`| Failed | ${summary.failed} |`));
  assert.ok(md.includes(`median **${tenth(summary.merge_to_live_minutes.median)} min**`));
  assert.ok(md.includes(`median **${tenth(summary.recovery_minutes.median)} min**`));
  assert.ok(md.includes(`**${summary.recovery_minutes.open}**, from`));
  for (const [week, { releases, failed }] of Object.entries(summary.failed_per_week)) assert.ok(md.includes(`${week}: ${failed} of ${releases}`), week);
});
