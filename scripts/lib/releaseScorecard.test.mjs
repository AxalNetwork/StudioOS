/** D10497 (#10497): the release scorecard counts what reached traffic, and an empty or unread denominator is `unavailable`. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ADMISSION_JOB, DEPLOY_JOB, NO_PREVIOUS_BUILD_STEP, PUBLISH_STEP, RECORD_JOBS, releaseRecord } from './releaseRecord.mjs';
import { MIGRATE_STEP, firstD1Write, publicationHistory, rangeKey, rangesNeeded, releaseEntry, releaseScorecard, scorecardMarkdown } from './releaseScorecard.mjs';
import { LOOKBACK_MS, MAX_REQUESTS, WINDOW_MS, readScorecard } from '../release-scorecard.mjs';

// A synthetic week, in the shapes GitHub returns. Times are hours from the start of the window.
const HOUR = 60 * 60_000;
const MIN = 60_000;
const FROM = Date.UTC(2026, 11, 14);
const NOW = FROM + WINDOW_MS;
const window = { from: FROM, to: NOW };
const at = (hours) => new Date(FROM + hours * HOUR).toISOString();
const sha = (n) => String(n).padStart(40, '0');
const U = 'unavailable';

const step = (name, hours, conclusion) => ({ name, conclusion, started_at: at(hours - 0.05), completed_at: at(hours) });
const job = (id, name, hours, conclusion, steps, patch = {}) => ({ id, name, run_attempt: 1, status: 'completed', conclusion, runner_id: 9, created_at: at(hours), started_at: at(hours), completed_at: at(hours + 0.2), steps, ...patch });
const admission = (id, hours, conclusion = 'success') => job(id * 10 + 1, ADMISSION_JOB, hours, conclusion, []);
/** The deploy job: created at `hours`, migrated at +0.1, published at +0.2. */
const deploy = (id, hours, publish, migrate = 'success', patch = {}) => job(id * 10 + 2, DEPLOY_JOB, hours, publish === 'success' ? 'success' : 'failure',
  [step('Set up job', hours + 0.05, 'success'), step(MIGRATE_STEP, hours + 0.1, migrate), step(PUBLISH_STEP, hours + 0.2, publish)], patch);
/** The smoke: created at +0.3 of the deploy, finished at +0.5. */
const smoke = (id, hours, conclusion = 'success') => job(id * 10 + 3, RECORD_JOBS.smoke.job, hours + 0.3, conclusion, [step('Set up job', hours + 0.35, 'success'), step(RECORD_JOBS.smoke.step, hours + 0.45, conclusion)]);
const unrun = (id, hours, conclusion) => job(id * 10 + 2, DEPLOY_JOB, hours, conclusion, [], { runner_id: 0 });

const line = (hours, text) => `${at(hours)} [migrate-d1] ${text}\n`;
const wrote = (hours) => line(hours, '  applying 202612010000_1_a.sql ...') + line(hours + 0.01, '  applying 202612010001_1_b.sql ...');
const marker = (n) => [{ name: `release-rolled-back-${sha(n)}`, expired: false }];

const entry = (id, commit, hours, jobs, patch = {}) => {
  const run = { id, run_attempt: 1, head_sha: sha(commit), head_branch: 'main', created_at: at(hours) };
  const { decision = null, artifacts = [], ...rest } = patch;
  return releaseEntry({ run, jobs, artifacts, record: releaseRecord({ run, jobs, artifacts, decision }), deployLog: wrote(hours + 0.08), approvedAt: Date.parse(at(hours)), smokeRuns: [], now: NOW, ...rest });
};
const shipped = (id, commit, hours, patch = {}) => entry(id, commit, hours, [admission(id, hours), deploy(id, hours, 'success'), ...('smoke' in patch ? patch.smoke : [smoke(id, hours)])], patch);
/** Published three days before the window: what production served when the week began. */
const before = shipped(1, 1, -72);
/** Green runs that shipped nothing: their publisher was skipped. */
const greenSkipped = (id, commit, hours, decision = 'superseded') => entry(id, commit, hours, [admission(id, hours), unrun(id, hours, 'skipped')], { decision });
const admissionFailed = (id, commit, hours) => entry(id, commit, hours, [admission(id, hours, 'failure'), unrun(id, hours, 'skipped')]);

const landed = (n, hours) => ({ sha: sha(n), landedAt: hours === null ? null : FROM + hours * HOUR });
const ahead = (from, to, ...commits) => ({ [rangeKey(sha(from), sha(to))]: { status: 'ahead', commits } });
const behind = (from, to) => ({ [rangeKey(sha(from), sha(to))]: { status: 'behind', commits: [] } });
const card = (releases, ranges = {}, patch = {}) => releaseScorecard({ window, releases, ranges, tip: sha(1), smokeRuns: [], ...patch });

const PUBLICATION_MEASURES = ['deployments', 'changesShipped', 'leadTime', 'changesNotVerified', 'changeFailureRate', 'deploymentsUndecided', 'rollbacks', 'repeatDeployments'];

test('a week of many green runs with one publication is one deployment, with its changes, lead times and what is left on main', () => {
  const green = Array.from({ length: 12 }, (_, i) => greenSkipped(20 + i, 5 + i, 100 + i));
  const c = card([before, shipped(2, 4, 48), ...green],
    { ...ahead(1, 4, landed(2, 10), landed(3, 20), landed(4, 40)), ...ahead(4, 16, landed(5, 100), landed(6, 101)) }, { tip: sha(16) });
  assert.deepEqual([c.deployments, c.changesShipped, c.changesNotVerified], [1, 3, 0]);
  assert.deepEqual(c.candidates, { total: 13, published: 1, verified_awaiting_execution: 0, verified_then_cancelled: 0, rejected: 0, admission_failed: 0, superseded: 12, not_classified: 0 });
  // Verified serving is the end of the smoke, 48.5 h: 8.5, 28.5 and 38.5 h after the three landings.
  assert.deepEqual(c.leadTime, { n: 3, p50: 28.5 * HOUR, p90: 38.5 * HOUR });
  assert.deepEqual(c.unshipped, { count: 2, oldestAge: (7 * 24 - 100) * HOUR });
  assert.deepEqual(c.changeFailureRate, { share: 0, failed: 0, of: 1 });
  assert.deepEqual(c.hostsConfirmed, { share: 1, confirmed: 1, of: 1 });
  assert.deepEqual(c.window, { from: at(0), to: at(168) });
});

test('a week with no publication has no failure rate, no lead time and no confirmed share, and says so', () => {
  const c = card([before, greenSkipped(2, 2, 10), admissionFailed(3, 3, 20)]);
  assert.deepEqual([c.deployments, c.changesShipped, c.rollbacks, c.repeatDeployments, c.failedD1Writes], [0, 0, 0, 0, 0], 'every run was read, so these are counts');
  assert.deepEqual([c.changeFailureRate, c.leadTime, c.hostsConfirmed, c.firstWriteToPublish, c.timings.publishToFirstCheck], [U, U, U, U, U]);
  assert.deepEqual(c.unshipped, { count: 0, oldestAge: U });
  const text = scorecardMarkdown(c);
  assert.match(text, /\| Change failure rate \| unavailable \|/);
  assert.match(text, /\| Publication to first check \| unavailable \| unavailable \| unavailable \|/);
  assert.doesNotMatch(text, /0%|100%|NaN|undefined|null/);
});

test('candidates that never published stay out of the failure-rate denominator', () => {
  const ranges = ahead(1, 4, landed(4, 40));
  const never = [greenSkipped(10, 5, 60), greenSkipped(11, 6, 61, 'stale'), admissionFailed(12, 7, 62),
    entry(13, 8, 63, [admission(13, 63), deploy(13, 63, 'failure')]), // the publish step itself failed
    entry(14, 9, 64, [admission(14, 64), deploy(14, 64, 'skipped', 'failure')]), // stopped at the migrations
    entry(15, 10, 65, [admission(15, 65), unrun(15, 65, 'cancelled')])];
  const alone = card([before, ...never], {}, { tip: sha(1) });
  assert.equal(alone.changeFailureRate, U, 'a week of nothing but failed candidates has no failed change');
  const c = card([before, shipped(2, 4, 48), ...never], ranges, { tip: sha(4) });
  assert.deepEqual(c.changeFailureRate, { share: 0, failed: 0, of: 1 });
  assert.deepEqual([c.deployments, c.failedD1Writes], [1, 1], 'the failed D1 write is an incident, not a failed change');
  assert.deepEqual([c.candidates.rejected, c.candidates.superseded, c.candidates.admission_failed, c.candidates.verified_then_cancelled], [2, 2, 1, 1]);
});

test('a release whose required check failed is a failed change; one no check judged is neither, and is counted apart', () => {
  const ranges = { ...ahead(1, 2, landed(2, 1)), ...ahead(2, 3, landed(3, 2)), ...ahead(3, 4, landed(4, 3)) };
  const c = card([before, shipped(2, 2, 10), shipped(3, 3, 20, { smoke: [smoke(3, 20, 'failure')] }), shipped(4, 4, 30, { smoke: [] })], ranges, { tip: sha(4) });
  assert.deepEqual([c.changeFailureRate, c.deploymentsUndecided], [{ share: 0.5, failed: 1, of: 2 }, 1]);
  assert.deepEqual(c.hostsConfirmed, { share: 1 / 3, confirmed: 1, of: 3 }, 'the share counts every release');
  assert.deepEqual([c.leadTime.n, c.changesNotVerified], [1, 2]);
  const onlyUndecided = card([before, shipped(2, 2, 10, { smoke: [] })], ranges, { tip: sha(2) });
  assert.deepEqual([onlyUndecided.changeFailureRate, onlyUndecided.deploymentsUndecided, onlyUndecided.leadTime], [U, 1, U]);
  assert.deepEqual(onlyUndecided.hostsConfirmed, { share: 0, confirmed: 0, of: 1 });
});

test('a smoke with no previous build to check still confirmed both hosts on the new one', () => {
  const jobs = [admission(2, 10), deploy(2, 10, 'success'), smoke(2, 10)];
  jobs[1].steps.unshift(step('Set up job', 10.01, 'success'), step(NO_PREVIOUS_BUILD_STEP, 10.02, 'success'));
  const c = card([before, entry(2, 2, 10, jobs)], ahead(1, 2, landed(2, 1)), { tip: sha(2) });
  assert.deepEqual([c.hostsConfirmed.confirmed, c.changeFailureRate.of, c.leadTime.p50], [1, 1, 9.5 * HOUR]);
});

test('changes of a release that was not verified count from the next one that was', () => {
  const ranges = { ...ahead(1, 2, landed(2, 1)), ...ahead(2, 3, landed(3, 2)) };
  const c = card([before, shipped(2, 2, 10, { smoke: [smoke(2, 10, 'failure')] }), shipped(3, 3, 20)], ranges, { tip: sha(3) });
  assert.deepEqual([c.changesShipped, c.changesNotVerified, c.leadTime], [2, 0, { n: 2, p50: 18.5 * HOUR, p90: 19.5 * HOUR }]);
});

test('a rollback and a repeat deployment of the same commit are counted apart, and neither is a deployment', () => {
  // 1 → 2 → 2 again → back to 1 by hand.
  const c = card([before, shipped(2, 2, 10), shipped(3, 2, 20), shipped(4, 1, 30)], { ...ahead(1, 2, landed(2, 1)), ...behind(2, 1) }, { tip: sha(2) });
  assert.deepEqual([c.deployments, c.repeatDeployments, c.rollbacks, c.changesShipped], [1, 1, 1, 1]);
  assert.deepEqual(c.changeFailureRate, { share: 1, failed: 1, of: 1 }, 'the release it took back failed');
  assert.deepEqual(c.unshipped, { count: 1, oldestAge: 167 * HOUR }, 'production serves commit 1 again');
  const again = [admission(2, 10), deploy(2, 10, 'success'), smoke(2, 10), deploy(2, 12, 'success', 'success', { run_attempt: 2 }), smoke(2, 12)];
  const rerun = card([before, entry(2, 2, 10, again)], ahead(1, 2, landed(2, 1)), { tip: sha(2) });
  assert.deepEqual([rerun.deployments, rerun.repeatDeployments, rerun.leadTime.p50], [1, 1, 11.5 * HOUR], 'a re-run of the whole release is a repeat');
});

test('a change taken back by hand waits for the release that serves it again, and counts in the window that first shipped it', () => {
  const both = { ...ahead(1, 2, landed(2, 1)), ...behind(2, 1) };
  const unverified = card([before, shipped(2, 2, 10, { smoke: [] }), shipped(3, 1, 20)], both, { tip: sha(2) });
  assert.deepEqual([unverified.leadTime, unverified.changesNotVerified], [U, 1], 'the smoke of the older commit does not verify it');
  const twice = card([before, shipped(2, 2, 10), shipped(3, 1, 20), shipped(4, 2, 30)], both, { tip: sha(2) });
  assert.deepEqual([twice.leadTime, twice.repeatDeployments], [{ n: 1, p50: 9.5 * HOUR, p90: 9.5 * HOUR }, 1], 'served first at 10.5 h');
  const lastWeek = card([before, shipped(2, 2, -10), shipped(3, 1, 20), shipped(4, 2, 30)], both, { tip: sha(2) });
  assert.deepEqual([lastWeek.deployments, lastWeek.changesShipped, lastWeek.changesNotVerified, lastWeek.leadTime, lastWeek.repeatDeployments], [0, 0, 0, U, 1]);
});

test('a run that published twice is judged by its last publication only', () => {
  const twice = entry(2, 2, 10, [admission(2, 10), deploy(2, 10, 'success'), deploy(2, 30, 'success', 'success', { run_attempt: 2 }), smoke(2, 30)]);
  const c = card([before, twice, shipped(3, 3, 20)], { ...ahead(1, 2, landed(2, 1)), ...ahead(2, 3, landed(3, 2)), ...behind(3, 2) }, { tip: sha(3) });
  assert.deepEqual(c.leadTime, { n: 2, p50: 18.5 * HOUR, p90: 19.5 * HOUR }, 'commit 2 was first verified by the release after it');
});

test('an automatic rollback is a rollback and a failed change, and puts the release before it back', () => {
  const taken = shipped(2, 2, 10, { artifacts: marker(2), smoke: [smoke(2, 10, 'failure')] });
  const ranges = { ...ahead(1, 2, landed(2, 1)), ...ahead(1, 3, landed(2, 1), landed(3, 15)) };
  const alone = card([before, taken], ranges, { tip: sha(2) });
  assert.deepEqual([alone.deployments, alone.rollbacks, alone.changeFailureRate.failed, alone.unshipped.count, alone.changesNotVerified], [1, 1, 1, 1, 1]);
  const smokedGreen = card([before, shipped(2, 2, 10, { artifacts: marker(2) })], ranges, { tip: sha(2) });
  assert.deepEqual([smokedGreen.changeFailureRate.failed, smokedGreen.leadTime], [1, U], 'taken back is failed and not served, whatever its last smoke said');
  assert.equal(card([before, shipped(2, 2, 10, { artifacts: marker(3) })], ranges, { tip: sha(2) }).rollbacks, 0, 'another commit’s marker');

  const fixed = card([before, taken, shipped(3, 3, 20)], ranges, { tip: sha(3) });
  assert.deepEqual([fixed.deployments, fixed.changesShipped, fixed.leadTime], [2, 2, { n: 2, p50: 5.5 * HOUR, p90: 19.5 * HOUR }], 'the change taken back is counted once, from its first landing');
  const republished = card([before, taken, shipped(3, 2, 20)], ranges, { tip: sha(2) });
  assert.deepEqual([republished.deployments, republished.repeatDeployments, republished.leadTime], [1, 1, { n: 1, p50: 19.5 * HOUR, p90: 19.5 * HOUR }]);
});

test('unread or partial input makes the measures that need it unavailable, never smaller', () => {
  const ranges = { ...ahead(1, 2, landed(2, 1)), ...ahead(2, 5, landed(5, 100)) };
  const good = [before, shipped(2, 2, 10)];
  const run = { id: 9, head_sha: sha(4), created_at: at(50) };
  const unread = releaseEntry({ run, jobs: null, record: releaseRecord({ run, jobs: null }), now: NOW });
  assert.equal(card(good, ranges, { tip: sha(5) }).deployments, 1);

  for (const [label, c] of [['a run whose jobs were not read', card([...good, unread], ranges, { tip: sha(5) })], ['no publication found before the window', card(good, ranges, { tip: sha(5), complete: false })], ['no listing', card(null)]]) {
    for (const key of [...PUBLICATION_MEASURES, 'failedD1Writes', 'firstWriteToPublish', 'hostsConfirmed', 'unshipped', 'approvedWithoutRunner']) assert.equal(c[key], U, `${label}: ${key}`);
    for (const [key, row] of Object.entries(c.timings)) assert.equal(row, U, `${label}: ${key}`);
  }
  assert.equal(card([...good, unread], ranges).candidates.not_classified, 1);
  assert.equal(card(null).candidates, U);

  const noRange = card(good, {}, { tip: sha(2) });
  for (const key of PUBLICATION_MEASURES) assert.equal(noRange[key], U, `an unread commit range: ${key}`);
  assert.deepEqual([noRange.hostsConfirmed.of, noRange.failedD1Writes, noRange.unshipped.count], [1, 0, 0], 'what does not need the range is still measured');
  assert.equal(card(good, { ...ranges, [rangeKey(sha(1), sha(2))]: { status: 'diverged', commits: [] } }).deployments, U);

  const noArtifacts = card([before, shipped(2, 2, 10, { artifacts: null })], ranges, { tip: sha(5) });
  assert.deepEqual([noArtifacts.rollbacks, noArtifacts.changeFailureRate, noArtifacts.unshipped, noArtifacts.failedD1Writes], [U, U, U, 0], 'a rollback marker could not be looked for');

  assert.equal(card(good, ahead(1, 2, landed(3, 1), landed(2, null)), { tip: sha(2) }).leadTime, U, 'one landing time unread');
  assert.equal(card(good, ranges, { tip: null }).unshipped, U);
  assert.equal(card(good, ahead(1, 2, landed(2, 1)), { tip: sha(5) }).unshipped, U);
  assert.deepEqual(card(good, { ...ranges, ...ahead(2, 5, landed(5, null)) }, { tip: sha(5) }).unshipped, { count: 1, oldestAge: U });
});

test('only what happened in the window is counted', () => {
  const old = shipped(2, 2, -10);
  const straddling = entry(3, 3, -2, [admission(3, -2), deploy(3, 1, 'success'), smoke(3, 1)]);
  const failedEarlier = entry(4, 9, -20, [admission(4, -20), deploy(4, -20, 'skipped', 'failure')]);
  const c = card([before, failedEarlier, old, straddling], { ...ahead(1, 2, landed(2, -30)), ...ahead(2, 3, landed(3, -3)) }, { tip: sha(3) });
  assert.deepEqual([c.deployments, c.changesShipped, c.leadTime.n, c.hostsConfirmed.of, c.failedD1Writes, c.candidates.total], [1, 1, 1, 1, 0, 0]);
  assert.equal(c.timings.approvalToRunner.n, 1, 'the run that started before the window and published in it');
});

test('the timings are each release’s own, with n', () => {
  const c = card([before, shipped(2, 2, 10), shipped(3, 3, 20, { approvedAt: Date.parse(at(19.9)) }), greenSkipped(4, 4, 30)], { ...ahead(1, 2, landed(2, 1)), ...ahead(2, 3, landed(3, 2)) },
    { tip: sha(3), smokeRuns: [{ event: 'schedule', status: 'completed', conclusion: 'success', updated_at: at(166) }] });
  assert.deepEqual([c.timings.approvalToRunner.n, c.timings.publishToChecksComplete.n, c.timings.approvalWait.n], [2, 2, 2]);
  assert.equal(c.timings.scheduledSmokeAge, U, 'no scheduled smoke was read before the releases');
  assert.deepEqual([c.scheduledSmokeAgeNow, c.approvedWithoutRunner], [2 * HOUR, 0]);
  const queued = entry(5, 5, 40, [admission(5, 40), unrun(5, 40, null)].map((row) => (row.name === DEPLOY_JOB ? { ...row, status: 'queued' } : row)));
  assert.equal(card([before, queued]).approvedWithoutRunner, 1);
});

test('the first D1 write is the runner’s first applied file, and a release that wrote nothing has no such interval', () => {
  const audit = line(1, 'remote (prod): 3 migration(s), 1 already applied, 2 pending (mode=apply).');
  assert.equal(firstD1Write(audit + wrote(2)), Date.parse(at(2)));
  assert.equal(firstD1Write(audit + line(2, '✓ Nothing to do — schema is up to date.')), null);
  for (const log of [null, '', audit]) assert.equal(firstD1Write(log), U);
  const source = readFileSync(new URL('../migrate-d1.mjs', import.meta.url), 'utf8');
  assert.ok(source.includes('`[migrate-d1]   applying ${file.name} ...`') && source.includes("'[migrate-d1] \\u2713 Nothing to do"), 'the runner still prints these lines');
  assert.ok(readFileSync(new URL('../../.github/workflows/cloudflare-worker-deploy.yml', import.meta.url), 'utf8').includes(`\n      - name: ${MIGRATE_STEP}\n`));

  const ranges = { ...ahead(1, 2, landed(2, 1)), ...ahead(2, 3, landed(3, 2)) };
  const nothing = line(20, '✓ Nothing to do — schema is up to date.');
  const c = card([before, shipped(2, 2, 10), shipped(3, 3, 20, { deployLog: nothing })], ranges);
  assert.deepEqual([c.firstWriteToPublish.n, Math.round(c.firstWriteToPublish.p50 / 1000)], [1, 432], '0.12 h from 10.08 to 10.2');
  assert.equal(card([before, shipped(2, 2, 10), shipped(3, 3, 20, { deployLog: null })], ranges).firstWriteToPublish, U);
});

test('an interrupted D1 write is an incident too, and each failed step counts once', () => {
  const jobs = [admission(2, 10), deploy(2, 10, 'skipped', 'cancelled'), deploy(2, 12, 'skipped', 'failure', { run_attempt: 2 })];
  assert.equal(card([before, entry(2, 2, 10, jobs)]).failedD1Writes, 2);
  assert.equal(card([before, entry(2, 2, 10, [...jobs, { ...jobs[2], run_attempt: 3 }])]).failedD1Writes, 2, 'a copy GitHub lists under a later attempt');
  assert.equal(card([before, entry(2, 2, 10, [admission(2, 10), deploy(2, 10, 'skipped', 'skipped')])]).failedD1Writes, 0);
});

test('the ranges asked for are the window’s publications and main’s tip, each once', () => {
  const releases = [before, shipped(2, 2, 10), shipped(3, 2, 20), shipped(4, 3, 30)];
  assert.deepEqual(rangesNeeded({ window, releases, tip: sha(5) }), [[sha(1), sha(2)], [sha(2), sha(3)], [sha(3), sha(5)]]);
  assert.deepEqual(rangesNeeded({ window, releases, tip: sha(3) }).length, 2);
  assert.deepEqual(rangesNeeded({ window, releases: [before, shipped(2, 2, -10), shipped(3, 3, 10)], tip: null }), [[sha(2), sha(3)]], 'not one from before the window');
  assert.equal(publicationHistory([...releases].reverse()).serving, sha(3), 'time order, not list order');
});

/** GitHub as the reader sees it: `runs` newest first, each `{ run, jobs, artifacts, logs, deployments, statuses }`. */
function github({ rows, smoke: smokes = [], tip, compare = {}, fail = () => false, total = null }) {
  const paths = [];
  const page = (list, key, path, totalKey = 'total_count') => { const n = Number(/&page=(\d+)/.exec(path)[1]); return { [totalKey]: total?.(path) ?? list.length, [key]: list.slice((n - 1) * 100, n * 100) }; };
  const byId = (path) => rows.find((row) => path.startsWith(`/actions/runs/${row.run.id}/`));
  const read = (path) => { paths.push(path); if (fail(path)) throw new Error('403'); };
  return { paths, now: NOW,
    getText: async (path) => { read(path); return rows.map((row) => row.logs?.[path]).find(Boolean) ?? ''; },
    get: async (path) => {
      read(path);
      if (path.startsWith('/actions/workflows/')) {
        const [, from, to] = /created=([^.]+)\.\.([^&]+)/.exec(path);
        const event = /event=(\w+)/.exec(path)?.[1];
        const list = (path.includes('post-deploy-smoke') ? smokes : rows.map((row) => row.run)).filter((run) => !event || run.event === event);
        return page(list.filter((run) => run.created_at >= from && Date.parse(run.created_at) <= Date.parse(to)), 'workflow_runs', path);
      }
      if (path === '/commits/main') return { sha: tip };
      if (path.startsWith('/compare/')) { const found = compare[/compare\/([^?]+)/.exec(path)[1]]; return { status: found.status ?? 'ahead', ...page(found.commits ?? [], 'commits', path, 'total_commits') }; }
      if (path.startsWith('/deployments?')) return rows.find((row) => path.includes(row.run.head_sha))?.deployments ?? [];
      if (path.startsWith('/deployments/')) return rows.map((row) => row.statuses?.[path.split('/')[2]]).find(Boolean);
      return path.includes('/jobs?') ? page(byId(path).jobs, 'jobs', path) : page(byId(path).artifacts ?? [], 'artifacts', path);
    } };
}
const PATH = '.github/workflows/cloudflare-worker-deploy.yml';
const runRow = (id, commit, hours, patch = {}) => ({ id, run_attempt: 1, event: 'push', path: PATH, head_branch: 'main', head_sha: sha(commit), created_at: at(hours), ...patch });
const status = (state, hours, jobId) => ({ state, created_at: at(hours), log_url: `https://github.com/o/r/actions/runs/1/job/${jobId}` });
const commit = (n, parent, ...others) => ({ sha: sha(n), parents: [sha(parent), ...others.map(sha)].map((value) => ({ sha: value })) });

/** One publication (run 2, commit 4) on top of run 1's, a superseded green run and a failed migration since. */
const week = () => ({
  rows: [
    { run: runRow(4, 6, 60), jobs: [admission(4, 60), deploy(4, 60, 'skipped', 'failure')], deployments: [], statuses: {} },
    { run: runRow(3, 5, 50), jobs: [admission(3, 50), unrun(3, 50, 'skipped')],
      logs: { '/actions/jobs/31/logs': `x {"candidate":"${sha(5)}","status":"superseded"}\n` } },
    { run: runRow(2, 4, 40), jobs: [admission(2, 40), deploy(2, 48, 'success'), smoke(2, 48)], logs: { '/actions/jobs/22/logs': wrote(48.08) },
      deployments: [{ id: 91, created_at: at(48.3) }, { id: 90, created_at: at(48) }],
      statuses: { 90: [status('queued', 48.02, 22), status('waiting', 48.01, 22)], 91: [status('queued', 49, 23)] } },
    { run: runRow(8, 3, 20), jobs: [admission(8, 20, 'failure')] },
    { run: runRow(9, 9, -30), jobs: [admission(9, -30, 'failure')] },
    { run: runRow(1, 1, -72), jobs: [admission(1, -72), deploy(1, -72, 'success'), smoke(1, -72)] },
    { run: runRow(7, 7, -90), jobs: [] },
  ],
  smoke: [{ event: 'schedule', status: 'completed', conclusion: 'success', created_at: at(-1), updated_at: at(-0.5) }],
  tip: sha(6),
  compare: {
    // 99 and 98 are a pull request's own commits: on main it is one landing, 3. Commit 2 was pushed together with 3.
    [`${sha(1)}...${sha(4)}`]: { commits: [commit(99, 1), commit(98, 99), commit(2, 1), commit(3, 2, 98), commit(4, 3)] },
    [`${sha(4)}...${sha(6)}`]: { commits: [commit(5, 4), commit(6, 5)] },
  },
});

test('the reader builds the week from GitHub’s records with GETs alone, back to the last publication before it', async () => {
  const api = github(week());
  const c = await readScorecard(api);
  assert.deepEqual([c.deployments, c.changesShipped, c.failedD1Writes, c.rollbacks, c.repeatDeployments], [1, 3, 1, 0, 0]);
  assert.deepEqual(c.leadTime, { n: 3, p50: 28.5 * HOUR, p90: 28.5 * HOUR }, 'landed at 20, 20 and 40 h, served at 48.5 h');
  assert.deepEqual(c.unshipped, { count: 2, oldestAge: (168 - 50) * HOUR });
  assert.deepEqual([c.candidates.total, c.candidates.superseded, c.candidates.rejected], [4, 1, 1]);
  assert.deepEqual(c.changeFailureRate, { share: 0, failed: 0, of: 1 });
  assert.equal(c.firstWriteToPublish.n, 1);
  assert.equal(c.timings.scheduledSmokeAge.p50, Math.round(48.7 * HOUR));
  assert.ok(!api.paths.some((path) => path.startsWith('/actions/runs/7/')), 'nothing older than that publication is read');
  assert.equal(new Set(api.paths).size, api.paths.length, 'no path is read twice');
  const spared = ['/actions/runs/4/artifacts', '/actions/runs/1/artifacts?', '/actions/jobs/11/logs', `/deployments?environment=production&sha=${sha(5)}`, '/deployments/91/', '/actions/jobs/12/logs'];
  assert.deepEqual(spared.map((path) => api.paths.some((asked) => asked.startsWith(path))), [false, true, false, false, false, false], 'only what a run’s class needs is read');
  const source = readFileSync(new URL('../release-scorecard.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /method:|POST|PATCH|PUT|DELETE/);
});

test('the reader follows a run that straddles the window, a base that was rolled back, a dispatch and a rollback by hand', async () => {
  const w = week();
  const base = w.rows[5];
  const straddling = { run: runRow(10, 10, -2), jobs: [admission(10, -2), deploy(10, 1, 'success'), smoke(10, 1)], logs: { '/actions/jobs/102/logs': wrote(1.08) } };
  const rolledBack = { run: runRow(11, 11, -48), jobs: [admission(11, -48), deploy(11, -48, 'success')], artifacts: marker(11) };
  const dispatched = { run: runRow(12, 12, 0.5, { event: 'workflow_dispatch' }), jobs: [admission(12, 0.5, 'failure')] };
  const byHand = { run: runRow(13, 1, 90, { event: 'workflow_dispatch' }), jobs: [admission(13, 90), deploy(13, 90, 'success'), smoke(13, 90)], logs: { '/actions/jobs/132/logs': wrote(90.08) } };
  const compare = { [`${sha(1)}...${sha(10)}`]: { commits: [commit(12, 1), commit(10, 12)] }, [`${sha(10)}...${sha(1)}`]: { status: 'behind' } };
  const c = await readScorecard(github({ ...w, tip: sha(10), compare, rows: [byHand, dispatched, straddling, rolledBack, base] }));
  assert.deepEqual([c.deployments, c.changesShipped, c.rollbacks, c.firstWriteToPublish.n], [1, 2, 1, 2]);
  assert.deepEqual(c.leadTime, { n: 2, p50: 3.5 * HOUR, p90: 3.5 * HOUR }, 'commit 12 landed with 10’s push at -2 h; its dispatch is not a landing');
  assert.equal(c.unshipped.count, 2);
});

test('the approval time is the one of the deployment that names the deploy job', async () => {
  const w = week();
  w.rows[0] = { ...w.rows[0], deployments: [{ id: 80, created_at: at(60) }], statuses: { 80: [status('in_progress', 60.01, 42)] } };
  const c = await readScorecard(github(w));
  assert.deepEqual([c.timings.approvalToRunner.n, c.timings.approvalWait.n], [2, 2]);
  assert.equal(Math.round(c.timings.approvalWait.p95 / 1000), 72, 'queued at 48.02 h, 0.02 h after the job; not the smoke’s deployment');
  assert.equal((await readScorecard(github(week()))).timings.approvalToRunner, U, 'a job that ran with no deployment found');
  for (const bad of ['/deployments?', '/deployments/90/']) {
    const lost = await readScorecard(github({ ...w, fail: (path) => path.startsWith(bad) }));
    assert.deepEqual([lost.timings.approvalToRunner, lost.timings.publishToFirstCheck.n], [U, 1], bad);
  }
  const other = { ...w, rows: w.rows.map((row) => (row.run.id === 2 ? { ...row, deployments: [...row.deployments, { id: 70, created_at: at(47) }], statuses: { ...row.statuses, 70: [status('queued', 48.04, 99)] } } : row)) };
  assert.equal(Math.round((await readScorecard(github(other))).timings.approvalWait.p95 / 1000), 72, 'an older deployment that is another job’s');
  const longHistory = Array.from({ length: 100 }, () => status('queued', 48.02, 22));
  const cutStatuses = { ...w, rows: w.rows.map((row) => (row.run.id === 2 ? { ...row, statuses: { ...row.statuses, 90: longHistory } } : row)) };
  assert.equal((await readScorecard(github(cutStatuses))).timings.approvalToRunner, U, 'a full page of statuses');
  const held = { run: runRow(5, 8, 70), jobs: [admission(5, 70), unrun(5, 70, 'cancelled')] };
  const withHeld = { ...w, rows: [held, ...w.rows] };
  assert.equal((await readScorecard(github(withHeld))).timings.approvalWait.n, 2, 'cancelled behind the lock: never asked for approval');
  assert.equal((await readScorecard(github({ ...withHeld, fail: (path) => path.startsWith('/deployments?') && path.includes(sha(8)) }))).timings.approvalWait, U);
  const others = Array.from({ length: 100 }, (_, i) => ({ id: 200 + i, created_at: at(70) }));
  const full = [{ ...held, deployments: others, statuses: Object.fromEntries(others.map(({ id }) => [id, [status('queued', 71, 99)]])) }, ...w.rows];
  assert.equal((await readScorecard(github({ ...w, rows: full }))).timings.approvalWait, U, 'a full page may be a cut one');
});

test('a capped, short or failed read is unavailable where it matters, never a smaller number', async () => {
  const read = (patch) => readScorecard(github({ ...week(), ...patch }));
  const created = (path) => path.includes('cloudflare-worker-deploy') && path.includes(`created=${at(0).slice(0, 19)}Z`);
  for (const [label, patch] of [['failed', { fail: created }], ['capped at 1,000', { total: (path) => (created(path) ? 1000 : null) }], ['short of its total', { total: (path) => (created(path) ? 5 : null) }]]) {
    const c = await read(patch);
    assert.deepEqual([c.candidates, c.deployments, c.failedD1Writes, c.unshipped], [U, U, U, U], label);
  }
  for (const [label, patch] of [['a run’s jobs', { fail: (path) => path.startsWith('/actions/runs/8/jobs') }], ['half a run’s jobs', { total: (path) => (path.startsWith('/actions/runs/8/jobs') ? 3 : null) }],
    ['the older runs', { fail: (path) => path.includes('cloudflare-worker-deploy') && !created(path) }], ['an older run’s jobs', { fail: (path) => path.startsWith('/actions/runs/9/jobs') }],
    ['no older publication', { rows: week().rows.slice(0, 5) }]]) {
    const c = await read(patch);
    assert.deepEqual([c.candidates.total, c.deployments, c.changeFailureRate, c.failedD1Writes, c.hostsConfirmed, c.unshipped], [4, U, U, U, U, U], label);
  }
  const thousand = Array.from({ length: 1000 }, (_, i) => ({ run: runRow(1000 + i, 1000 + i, 100), jobs: [] }));
  assert.equal((await read({ rows: thousand })).candidates, U, 'ten full pages may be a cut list');
  const odd = github({ ...week(), tip: 'nonsense' });
  assert.equal((await readScorecard(odd)).unshipped, U);
  assert.ok(!odd.paths.some((path) => path.includes('nonsense')), 'only a commit id goes into a path');
  const range = await read({ fail: (path) => path.startsWith(`/compare/${sha(1)}`) });
  assert.deepEqual([range.deployments, range.leadTime, range.hostsConfirmed.of, range.unshipped.count], [U, U, 1, 2]);
  const cut = await read({ total: (path) => (path.startsWith(`/compare/${sha(4)}`) ? 250 : null) });
  assert.deepEqual([cut.deployments, cut.unshipped], [1, U], 'a range short of its own total');
  const off = await read({ compare: { ...week().compare, [`${sha(4)}...${sha(6)}`]: { commits: [commit(6, 5)] } } });
  assert.equal(off.unshipped, U, 'a first-parent line that does not reach the served commit');
  assert.equal((await read({ fail: (path) => path === '/commits/main' })).unshipped, U);
  assert.equal((await read({ fail: (path) => path.includes('post-deploy-smoke') })).scheduledSmokeAgeNow, U);
  assert.equal((await read({ fail: (path) => path.endsWith('/22/logs') })).firstWriteToPublish, U);
  assert.equal((await read({ fail: (path) => path.startsWith('/actions/runs/2/artifacts') })).rollbacks, U);
});

test('the reader stops at its request budget, and says unavailable for what it did not read', async () => {
  const w = week();
  const many = Array.from({ length: 950 }, (_, i) => ({ run: runRow(1000 + i, 1000 + i, 100), jobs: [admission(1000 + i, 100, 'failure')] }));
  const api = github({ ...w, rows: [...many, ...w.rows] });
  const c = await readScorecard(api);
  assert.equal(api.paths.length, MAX_REQUESTS);
  assert.deepEqual([c.candidates.total, c.deployments, c.changeFailureRate], [954, U, U]);
});

test('the reader looks back a bounded time for the last publication', async () => {
  const api = github(week());
  await readScorecard(api);
  const second = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
  assert.ok(api.paths.some((path) => path.includes(`created=${second(FROM - LOOKBACK_MS)}..${second(FROM - 1000)}`)));
});

test('the Markdown shows each measure once, with n beside a rate or a percentile', () => {
  const c = card([before, shipped(2, 4, 48)], ahead(1, 4, landed(2, 10), landed(3, 20), landed(4, 40)), { tip: sha(4) });
  const text = scorecardMarkdown(c);
  for (const row of ['| Deployments | 1 |', '| Changes that reached traffic | 3 |', '| Lead time, landing on main to verified serving | p50 28.5 h, p90 38.5 h (n=3) |', '| Change failure rate | 0% (0 of 1) |',
    '| Both hosts confirmed on the published commit | 100% (1 of 1) |', '| First D1 write to publication | p50 7.2 min, p95 7.2 min (n=1) |', '| Publication to all required checks | 18.0 min | 18.0 min | 1 |',
    '| Age of the oldest change not shipped | unavailable |', '| Deploy runs started | 1: published 1 |']) assert.ok(text.includes(`\n${row}\n`), row);
  assert.ok(text.includes('`unavailable` is not zero (D10497).'));
  assert.equal(MIN * 18, c.timings.publishToChecksComplete.p50);
});
