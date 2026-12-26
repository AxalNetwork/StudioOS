/** D10489 (#10489): each deploy run gets one classified outcome, and missing evidence is never a pass or a failure. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ADMISSION_JOB, DEPLOY_JOB, NO_PREVIOUS_BUILD_STEP, OUTCOMES, PUBLISH_STEP, RECORD_JOBS, REQUIRED_FOLLOW_UPS, STATUSES,
  decisionFromLog, lastPublished, publishedAt, recordMarkdown, releaseRecord, runPublished, unmetRequirements } from './releaseRecord.mjs';
import { readRelease } from '../release-record.mjs';

// The shapes GitHub returned for runs 51059171851 (published) and 51044931060 (cancelled before a runner took it),
// 2026-12-22, trimmed to the fields that are read. Ids and SHAs are made up.
const SHA = 'a'.repeat(40);
const VERSION = '11111111-2222-4333-8444-555555555555';
const at = (hhmmss) => `2026-12-22T${hhmmss}Z`;
const run = (patch = {}) => ({ id: 7, run_attempt: 1, head_branch: 'main', head_sha: SHA, path: '.github/workflows/cloudflare-worker-deploy.yml', created_at: at('12:36:56'), ...patch });
const job = (name, conclusion, patch = {}) => ({ id: 1, name, run_attempt: 1, status: 'completed', conclusion, runner_id: 9,
  created_at: at('13:38:42'), started_at: at('13:50:24'), completed_at: at('13:51:30'), steps: [{ name: 'Set up job', conclusion: 'success', started_at: at('13:50:25') }], ...patch });
const step = (name, conclusion, patch = {}) => ({ name, status: 'completed', conclusion, started_at: at('13:38:17'), completed_at: at('13:38:36'), ...patch });
const admission = (conclusion = 'success', patch = {}) => job(ADMISSION_JOB, conclusion, { id: 2, created_at: at('12:36:57'), ...patch });
const deploy = (conclusion, publish, patch = {}) => job(DEPLOY_JOB, conclusion, { id: 3, created_at: at('12:40:50'), started_at: at('13:35:10'), completed_at: at('13:38:41'),
  steps: [step('Set up job', 'success', { started_at: at('13:35:11') }), step(NO_PREVIOUS_BUILD_STEP, 'skipped'), step(PUBLISH_STEP, publish)], ...patch });
/** A job no runner ever took: runner id 0, no steps, and a start time equal to its creation. */
const unrun = (conclusion, patch = {}) => job(DEPLOY_JOB, conclusion, { runner_id: 0, steps: [], created_at: at('11:36:50'), started_at: at('11:36:50'), completed_at: at('12:40:50'), ...patch });
const follow = (key, conclusion = 'success', patch = {}) => job(RECORD_JOBS[key].job, conclusion, {
  steps: [step('Set up job', 'success'), step(RECORD_JOBS[key].step, conclusion)], ...patch });
const follows = (patch = {}) => Object.keys(RECORD_JOBS).map((key) => patch[key] ?? follow(key)).filter((row) => row !== 'absent');
const shipped = (patch) => [admission(), deploy('success', 'success'), ...follows(patch)];
const evidence = (patch = {}) => [{ name: `production-release-${SHA}-1`, expired: false, created_at: at('13:38:38'), ...patch }];
const record = (jobs, patch = {}) => releaseRecord({ run: run(), jobs, artifacts: evidence(), decision: null, ...patch });
const statuses = (r) => Object.fromEntries(Object.entries(r.followUps).map(([key, row]) => [key, row.reason ? `${row.status}: ${row.reason}` : row.status]));

test('a published release with its follow-ups verified is a pass, with the times and version it was given', () => {
  const r = record(shipped(), { versionId: VERSION });
  assert.deepEqual([r.outcome, r.verdict, r.versionId, r.candidate, r.publisherExecuted], ['published', 'pass', VERSION, SHA, true]);
  assert.deepEqual(statuses(r), { publication: 'verified', smoke: 'verified', schema: 'verified', branches: 'verified', evidence: 'verified' });
  assert.deepEqual([r.followUps.publication.startedAt, r.followUps.publication.completedAt], [at('13:38:17'), at('13:38:36')]);
  assert.equal(r.queueMs, (54 * 60 + 21) * 1000, 'from the job being created to its first step');
  assert.equal(record(shipped()).versionId, null);
});

test('each of the six outcomes is produced, and a run still moving is not classified', () => {
  const waiting = (status) => unrun(null, { status, completed_at: null });
  const cases = [
    ['published', null, shipped()],
    ['superseded', 'newer_commit_on_main', [admission(), unrun('skipped')], 'superseded'],
    ['superseded', 'older_than_production', [admission(), unrun('skipped')], 'stale'],
    ['admission_failed', 'admission_failure', [admission('failure'), unrun('skipped')]],
    ['admission_failed', 'admission_cancelled', [admission('cancelled'), unrun('skipped')]],
    ['superseded', 'cancelled_before_admission', [admission('cancelled', { runner_id: 0, steps: [] }), unrun('skipped')]],
    ['verified_awaiting_execution', 'awaiting_approval', [admission(), waiting('waiting')]],
    ['verified_awaiting_execution', 'awaiting_runner', [admission(), waiting('queued')]],
    ['verified_then_cancelled', 'no_publisher_execution', [admission(), unrun('cancelled')]],
    ['verified_then_cancelled', 'cancelled_while_running', [admission(), deploy('cancelled', 'skipped')]],
    ['rejected', 'refused_before_execution', [admission(), unrun('failure')]],
    ['rejected', 'stopped_before_publish', [admission(), deploy('failure', 'skipped')]],
    ['rejected', 'publish_failed', [admission(), deploy('failure', 'failure')]],
    [null, 'admission_not_finished', [admission(null, { status: 'in_progress' })]],
    [null, 'admission_missing', []],
    [null, 'publisher_running', [admission(), deploy(null, null, { status: 'in_progress' })]],
    [null, 'decision_unreadable', [admission(), unrun('skipped')]],
  ];
  for (const [outcome, reason, jobs, decision = null] of cases) {
    const r = record(jobs, { decision });
    assert.deepEqual([r.outcome, r.reason], [outcome, reason], String(reason));
    assert.ok(Object.values(r.followUps).every((row) => STATUSES.includes(row.status)));
    if (outcome !== 'published') assert.notEqual(r.verdict, 'pass');
  }
  assert.deepEqual([...new Set(cases.map(([o]) => o).filter(Boolean))].sort(), [...OUTCOMES].sort());
});

test('nothing is published unless the publish step concluded success', () => {
  for (const conclusion of ['skipped', 'failure', 'cancelled', null]) {
    const jobs = [admission(), deploy('success', conclusion), ...follows()];
    assert.equal(runPublished(jobs), false, String(conclusion));
    assert.notEqual(record(jobs).outcome, 'published', String(conclusion));
  }
  const green = record([admission(), unrun('skipped')], { run: run({ conclusion: 'success' }), decision: 'superseded' });
  assert.deepEqual([green.outcome, statuses(green).publication], ['superseded', 'not_applicable: newer_commit_on_main'], 'a green run that skipped its deploy');
  assert.equal(record([admission(), deploy('failure', 'success'), ...follows()]).outcome, 'published', 'a later step failing does not undo the publish');
  assert.equal(statuses(record([admission(), deploy('failure', 'failure')])).publication, 'failed: publish_failed');
  assert.equal(statuses(record([admission(), deploy('cancelled', 'cancelled')])).publication, 'unavailable: publish_interrupted', 'the provider may have taken it');
});

test('approved, never picked up, then cancelled is queue time and no publisher execution', () => {
  const r = record([admission(), unrun('cancelled')], { artifacts: [] });
  assert.deepEqual([r.outcome, r.publisherExecuted, r.queueMs, r.verdict], ['verified_then_cancelled', false, 64 * 60_000, 'not_published']);
  assert.deepEqual(statuses(r), { publication: 'not_applicable: no_publisher_execution', smoke: 'not_applicable: not_published', schema: 'not_applicable: not_published',
    branches: 'not_applicable: not_published', evidence: 'not_applicable: not_published' }, 'nothing ran, so nothing failed and no evidence is missing');
});

test('evidence that is gone is evidence_missing, never a pass or a failure', () => {
  const failed = shipped({ smoke: follow('smoke', 'failure') });
  for (const artifacts of [[], null, evidence({ expired: true }), evidence({ name: `production-release-${'b'.repeat(40)}-1` }),
    ...[`production-release-${SHA}-`, `production-release-${SHA}-1x`, `x-production-release-${SHA}-1`].map((name) => evidence({ name }))]) {
    for (const jobs of [shipped(), failed]) {
      const r = record(jobs, { artifacts });
      assert.deepEqual([r.outcome, r.verdict, statuses(r).evidence], ['published', 'evidence_missing', 'unavailable: evidence_missing']);
    }
  }
  assert.equal(record([admission(), deploy('failure', 'skipped')], { artifacts: [] }).verdict, 'evidence_missing', 'a publisher that ran left evidence too');
  assert.equal(record(shipped(), { artifacts: evidence({ name: `production-release-${SHA}-2` }) }).verdict, 'pass', 'any attempt of this commit');
});

test('a follow-up is failed only when its own check failed', () => {
  const smoke = (row) => { const r = record(shipped({ smoke: row })); return [statuses(r).smoke, r.verdict]; };
  assert.deepEqual(REQUIRED_FOLLOW_UPS, ['publication', 'smoke']);
  assert.deepEqual(smoke(follow('smoke', 'failure')), ['failed: check_failed', 'fail']);
  assert.deepEqual(smoke(follow('smoke', 'failure', { steps: [step('Set up job', 'failure')] })), ['unavailable: check_not_run', 'incomplete']);
  assert.deepEqual(smoke(follow('smoke', 'cancelled')), ['unavailable: cancelled', 'incomplete']);
  assert.deepEqual(smoke(follow('smoke', null, { status: 'queued', completed_at: null })), ['unavailable: not_finished', 'incomplete']);
  assert.deepEqual(smoke('absent'), ['unavailable: missing', 'incomplete']);
  const noPrevious = shipped();
  noPrevious[1].steps[1] = step(NO_PREVIOUS_BUILD_STEP, 'success');
  assert.equal(statuses(record(noPrevious)).smoke, 'unavailable: previous_build_unavailable');
  // Not required: a failed schema check is on the record, and does not decide the verdict; an unfinished one does.
  const schema = record(shipped({ schema: follow('schema', 'failure') }));
  assert.deepEqual([statuses(schema).schema, schema.verdict], ['failed: check_failed', 'pass']);
  assert.equal(record(shipped({ schema: follow('schema', null, { status: 'pending' }) })).verdict, 'incomplete');
});

test('attempts: any attempt may have published, and a follow-up must come after that publish', () => {
  const again = { run_attempt: 2, created_at: at('15:00:00') };
  const rerunSmoke = [admission(), deploy('success', 'success'), follow('smoke', 'failure'), follow('smoke', 'success', again), follow('schema'), follow('branches')];
  assert.equal(record(rerunSmoke).verdict, 'pass', 'the re-run smoke is the one that counts');
  const failedAgain = [...shipped(), deploy('failure', 'skipped', { run_attempt: 2, created_at: at('15:00:00') })];
  assert.equal(record(failedAgain).outcome, 'published');
  const late = [step(PUBLISH_STEP, 'success', { completed_at: at('15:10:00') })];
  const republished = [...shipped(), deploy('success', 'success', { ...again, steps: late })];
  assert.deepEqual([publishedAt(republished), statuses(record(republished)).smoke], [at('15:10:00'), 'unavailable: missing'], 'the first attempt’s smoke says nothing about the second publish');
  assert.deepEqual(unmetRequirements(republished).map((row) => row.key), ['smoke']);
});

test('unread input is unavailable and never classified', () => {
  for (const input of [{ run: run(), jobs: null }, { run: null, jobs: shipped() }]) {
    const r = releaseRecord(input);
    assert.deepEqual([r.outcome, r.verdict, r.publisherExecuted], [null, 'unavailable', null]);
    assert.ok(Object.values(r.followUps).every((row) => row.status === 'unavailable'));
  }
  assert.equal(record([admission(), unrun('skipped')], { decision: 'nonsense' }).reason, 'decision_unreadable');
  assert.deepEqual([runPublished(null), publishedAt(null), unmetRequirements(null)], [null, null, []]);
});

test('the last published commit: a newer green run whose publisher was skipped, superseded or cancelled is not it', () => {
  const sha = (n) => String(n).repeat(40);
  const listed = (id, patch = {}) => run({ id, head_sha: sha(id), created_at: at(`1${id}:00:00`), conclusion: 'success', ...patch });
  const runs = [listed(1), listed(4), listed(3, { conclusion: 'cancelled' }), listed(2), listed(5, { head_branch: 'other' })];
  const jobsByRun = { 5: shipped(), 4: [admission(), unrun('skipped')], 3: [admission(), unrun('cancelled')], 2: shipped(), 1: shipped() };
  const last = lastPublished({ runs, jobsByRun });
  assert.deepEqual([last.state, last.run.id, last.sha, last.publishedAt], ['found', 2, sha(2), at('13:38:36')]);
  assert.equal(lastPublished({ runs, jobsByRun: { ...jobsByRun, 3: null } }).state, 'unreadable', 'an unread newer run may have been the one');
  assert.equal(lastPublished({ runs: runs.slice(1, 3), jobsByRun }).state, 'none');
  assert.equal(lastPublished({ runs: null }).state, 'unreadable');
});

test('the names it reads are the deploy workflow’s own', () => {
  const yml = readFileSync(new URL('../../.github/workflows/cloudflare-worker-deploy.yml', import.meta.url), 'utf8');
  for (const { job: name, step: check } of [{ job: ADMISSION_JOB, step: 'Wait for all six required checks' }, { job: DEPLOY_JOB, step: PUBLISH_STEP },
    { job: DEPLOY_JOB, step: NO_PREVIOUS_BUILD_STEP }, ...Object.values(RECORD_JOBS)]) {
    assert.ok(yml.includes(`\n    name: ${name}\n`), name);
    assert.ok(yml.includes(`\n      - name: ${check}\n`), check);
  }
  assert.ok(yml.includes('name: production-release-${{ github.sha }}-${{ github.run_attempt }}'));
  assert.match(yml, /- name: Say when retention restarted\n\s+if: steps\.retention\.outputs\.cache-matched-key == ''/);
});

test('the reader pages its listings, takes the decision and version from the logs, and turns a failed read into unavailable', async () => {
  const report = (status) => `2026-12-22T11:36:46Z {"candidate":"${SHA}","status":"${status}","main":"${'c'.repeat(40)}"}\n`;
  assert.equal(decisionFromLog(report('superseded'), SHA), 'superseded');
  assert.equal(decisionFromLog(report('superseded'), 'd'.repeat(40)), null, 'another candidate’s report');
  assert.equal(decisionFromLog('node verify --wait-for-decision', SHA), null);

  const reader = ({ jobs, artifacts = evidence(), logs = {}, row = run(), fail = () => false }) => {
    const read = [];
    const page = (rows, key, path) => { const n = Number(/&page=(\d+)/.exec(path)[1]); return { total_count: rows.length, [key]: rows.slice((n - 1) * 2, n * 2) }; };
    const go = (path) => { read.push(path); if (fail(path)) throw new Error('403'); };
    return { read, runId: 7, get: async (path) => { go(path); return path.includes('/jobs?') ? page(jobs, 'jobs', path) : path.includes('/artifacts') ? page(artifacts, 'artifacts', path) : row; },
      getText: async (path) => { go(path); return logs[path] ?? ''; } };
  };
  const ok = reader({ jobs: shipped(), logs: { '/actions/jobs/3/logs': `Current Version ID: ${VERSION}` } });
  const published = await readRelease(ok);
  assert.deepEqual([published.outcome, published.verdict, published.versionId], ['published', 'pass', VERSION]);
  assert.ok(ok.read.some((path) => path.includes('/jobs?filter=all&per_page=100&page=3')), 'five jobs, two to a page');
  assert.ok(!ok.read.includes('/actions/jobs/2/logs'), 'the decision is not needed once it published');

  const skipped = { jobs: [admission(), unrun('skipped')], logs: { '/actions/jobs/2/logs': report('stale') } };
  assert.equal((await readRelease(reader(skipped))).reason, 'older_than_production');
  const given = reader(skipped);
  assert.equal((await readRelease({ ...given, decision: 'superseded' })).reason, 'newer_commit_on_main');
  assert.ok(!given.read.some((path) => path.endsWith('/logs')));
  assert.equal((await readRelease(reader({ ...skipped, fail: (path) => path.endsWith('/logs') }))).reason, 'decision_unreadable');

  assert.equal((await readRelease(reader({ jobs: shipped(), fail: (path) => path.includes('page=2') }))).reason, 'jobs_unreadable', 'half a listing is not a listing');
  assert.equal((await readRelease(reader({ jobs: shipped(), fail: (path) => path.includes('/artifacts') }))).verdict, 'evidence_missing');
  assert.equal((await readRelease(reader({ jobs: shipped(), row: run({ path: '.github/workflows/ci.yml' }) }))).reason, 'run_unreadable');
});

test('the summary names the outcome and every follow-up', () => {
  const text = recordMarkdown(record(shipped({ smoke: 'absent' }), { versionId: VERSION }));
  assert.match(text, /\*\*Outcome:\*\* published · \*\*Verdict:\*\* incomplete/);
  assert.match(text, /\| smoke \| unavailable \| missing \|/);
  assert.ok(text.includes(SHA) && text.includes(VERSION) && text.includes('waited 54 min'));
  assert.match(recordMarkdown(releaseRecord({ run: null, jobs: null })), /not classified \(run_unreadable\)/);
});
