/** D10258: the D1 recovery-point gap, from the export's start; missed, delayed and slow runs. Timestamps only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { BACKUP_RPO_MS, BACKUP_RPO_WARN_MS, EXPORT_READS, backupRecoveryPoints, exportTimeOf, pointsToRead, recoveryPointGaps } from './backupRecoveryPoints.mjs';

const H = 3_600_000;
const t = (s) => Date.parse(s);
const run = (id, created, patch = {}) => ({ id, head_branch: 'main', event: 'schedule', status: 'completed', conclusion: 'success',
  created_at: created, run_started_at: created, updated_at: created, ...patch });
const jobs = (exportStart, extra = []) => ({ jobs: [{ steps: [
  { name: 'Install wrangler', started_at: '2026-12-08T13:24:50Z', conclusion: 'success' },
  { name: 'Record the Time Travel bookmark before the export', started_at: exportStart, conclusion: 'success' },
  { name: 'Export D1 → SQL', started_at: exportStart, conclusion: 'success' },
  ...extra,
] }] });

// The run records and export steps of 2026-12-04 to 12-08 as GitHub listed them on 2026-12-13 (times only).
const DEC = [
  { created: '2026-12-08T13:04:37Z', exported: '2026-12-08T13:25:13Z', completed: '2026-12-08T13:26:13Z' },
  { created: '2026-12-07T11:24:03Z', exported: '2026-12-07T11:25:47Z', completed: '2026-12-07T11:28:25Z' },
  { created: '2026-12-06T10:13:46Z', exported: '2026-12-06T11:33:16Z', completed: '2026-12-06T11:36:10Z' },
  { created: '2026-12-05T10:32:46Z', exported: '2026-12-05T10:38:47Z', completed: '2026-12-05T10:42:07Z' },
  { created: '2026-12-04T03:03:39Z', exported: '2026-12-04T03:25:50Z', completed: '2026-12-04T03:26:49Z' },
];

test('the export time is the export step\'s start, never the run\'s creation, start or completion', () => {
  assert.equal(exportTimeOf(jobs('2026-12-08T13:25:11Z')), '2026-12-08T13:25:11.000Z');
  assert.equal(exportTimeOf({ jobs: [{ steps: [{ name: 'Export D1 → SQL', started_at: '2026-12-08T13:25:13Z', conclusion: 'success' }] }] }), null,
    'only the step that stamps exported_at counts');
  assert.equal(exportTimeOf({ jobs: [{ steps: [{ name: 'Record the Time Travel bookmark before the export', started_at: '2026-12-08T13:25:11Z', conclusion: 'failure' }] }] }), null);
  assert.equal(exportTimeOf(null), null);
  assert.equal(exportTimeOf({ jobs: [{ steps: [{ name: 'Record the Time Travel bookmark before the export', started_at: 'not a time', conclusion: 'success' }] }] }), null);
});

test('gaps are exact seconds between export starts; completion and upload times never enter them', () => {
  const r = recoveryPointGaps([
    { exportedAt: '2026-12-07T11:25:47Z', completedAt: '2026-12-07T11:28:25Z' },
    { exportedAt: '2026-12-08T13:25:13Z', completedAt: '2026-12-09T02:00:00Z' }, // an upload that finished 12 h later
  ], t('2026-12-08T14:00:00Z'));
  assert.equal(r.intervalSeconds, 93_566); // 25 h 59 min 26 s
  assert.equal(r.intervalHours, 25);
  assert.equal(r.newestAgeSeconds, 2_087);
  assert.equal(r.newestExportedAt, '2026-12-08T13:25:13.000Z');
  assert.deepEqual(r.gaps, [{ from: '2026-12-07T11:25:47.000Z', to: '2026-12-08T13:25:13.000Z', seconds: 93_566 }]);
});

test('5 to 6 December: the run starts were 23 h 41 min apart, the exports 24 h 54 min 29 s; only the second is the RPO', () => {
  const [six, five] = [DEC[2], DEC[3]];
  assert.equal((t(six.created) - t(five.created)) / 1000, 85_260, 'run start to run start: under 24 h');
  const r = recoveryPointGaps([{ exportedAt: five.exported }, { exportedAt: six.exported }], t(six.completed));
  assert.equal(r.intervalSeconds, 89_669);
  assert.ok(r.intervalSeconds * 1000 > BACKUP_RPO_MS, 'the recovery points missed the 24 h RPO');
});

test('the December record: every consecutive gap from export times, in seconds', () => {
  const r = recoveryPointGaps(DEC.map((d) => ({ exportedAt: d.exported, completedAt: d.completed })), t('2026-12-08T14:00:00Z'));
  assert.deepEqual(r.gaps.map((g) => g.seconds), [93_566, 85_951, 89_669, 112_377]);
  assert.equal(r.largestGapSeconds, 112_377); // 4 Dec 03:25:50 to 5 Dec 10:38:47, 31 h 12 min 57 s
  assert.equal(r.gaps.filter((g) => g.seconds * 1000 > BACKUP_RPO_MS).length, 3);
});

const listing = (points) => points.map((p, i) => run(1000 - i, p.created, { updated_at: p.completed ?? p.created }));
const times = (points) => new Map(points.map((p, i) => [1000 - i, p.exported]));
const judge = (points, now) => backupRecoveryPoints(listing(points), times(points), t(now));

test('the issue\'s case: points at 7 Dec 11:25:47 and 8 Dec 13:25:13, now 8 Dec 14:00, exceed the interval by 1 h 59 min', () => {
  const r = judge(DEC.slice(0, 2), '2026-12-08T14:00:00Z');
  assert.deepEqual(r.reasons, ['backup_interval_exceeded']);
  assert.equal(r.recoveryPoint.intervalHours, 25);
  assert.equal(r.recoveryPoint.intervalSeconds, 93_566);
});

test('twice a day on time: points 12 h apart are healthy all day', () => {
  const pts = [
    { created: '2026-12-15T14:10:00Z', exported: '2026-12-15T14:11:30Z' },
    { created: '2026-12-15T02:10:00Z', exported: '2026-12-15T02:11:20Z' },
    { created: '2026-12-14T14:10:00Z', exported: '2026-12-14T14:11:40Z' },
  ];
  for (const now of ['2026-12-15T14:20:00Z', '2026-12-16T02:00:00Z']) assert.deepEqual(judge(pts, now).reasons, [], now);
  assert.equal(judge(pts, '2026-12-15T15:00:00Z').recoveryPoint.intervalSeconds, 43_210);
});

test('a missed run: the newest point ages past 20 h (warning) before the RPO is missed, and the next run closes a gap over 24 h', () => {
  const before = [
    { created: '2026-12-15T02:10:00Z', exported: '2026-12-15T02:11:00Z' },
    { created: '2026-12-14T14:10:00Z', exported: '2026-12-14T14:11:00Z' },
  ];
  // The 15 Dec 14:10 run never arrives.
  assert.deepEqual(judge(before, '2026-12-15T22:00:00Z').reasons, [], '19 h 49 min: not yet');
  assert.deepEqual(judge(before, '2026-12-15T22:12:00Z').reasons, ['backup_rpo_warning'], '20 h 1 min: warned, 4 h before the RPO');
  // The 16 Dec 02:10 run is itself 1 h late: 25 h 9 min after the last point.
  const after = [{ created: '2026-12-16T03:19:00Z', exported: '2026-12-16T03:20:00Z' }, ...before];
  const r = judge(after, '2026-12-16T03:30:00Z');
  assert.deepEqual(r.reasons, ['backup_interval_exceeded']);
  assert.equal(r.recoveryPoint.intervalSeconds, 90_540);
});

test('delayed runs: one cron 16 h late still leaves the other inside the RPO; both late together miss it', () => {
  // 02:10 delivered on time, 14:10 delivered 16 h late (06:10 next day), next 02:10 on time: points 02:11, 02:11, 06:11.
  const oneLate = [
    { created: '2026-12-16T06:10:00Z', exported: '2026-12-16T06:11:00Z' },
    { created: '2026-12-16T02:10:00Z', exported: '2026-12-16T02:11:00Z' },
    { created: '2026-12-15T02:10:00Z', exported: '2026-12-15T02:11:00Z' },
  ];
  assert.deepEqual(judge(oneLate.slice(1), '2026-12-16T02:20:00Z').reasons, [], 'exactly 24 h 0 s is within the RPO');
  assert.deepEqual(judge(oneLate, '2026-12-16T06:20:00Z').reasons, []);
  // Both runs of a day delivered 14 h late: 15 Dec 16:11 then 16 Dec 04:11 then 16:11; the 02:10 cron of the 15th was lost.
  const bothLate = [
    { created: '2026-12-16T04:10:00Z', exported: '2026-12-16T04:11:00Z' },
    { created: '2026-12-15T02:10:00Z', exported: '2026-12-15T02:11:00Z' },
  ];
  assert.deepEqual(judge(bothLate, '2026-12-16T04:20:00Z').reasons, ['backup_interval_exceeded']);
});

test('a slow job (runner queue) moves the point; a slow upload does not', () => {
  const queued = [
    { created: '2026-12-16T02:10:00Z', exported: '2026-12-16T03:29:30Z', completed: '2026-12-16T03:32:00Z' }, // 79 min for a runner
    { created: '2026-12-15T02:10:00Z', exported: '2026-12-15T02:11:00Z', completed: '2026-12-15T02:14:00Z' },
  ];
  assert.deepEqual(judge(queued, '2026-12-16T03:40:00Z').reasons, ['backup_interval_exceeded']);
  const slowUpload = [
    { created: '2026-12-16T02:10:00Z', exported: '2026-12-16T02:11:00Z', completed: '2026-12-16T03:30:00Z' }, // 79 min to upload
    { created: '2026-12-15T02:10:00Z', exported: '2026-12-15T02:11:00Z', completed: '2026-12-15T02:14:00Z' },
  ];
  assert.deepEqual(judge(slowUpload, '2026-12-16T03:40:00Z').reasons, []);
});

test('only main schedule and dispatch successes are points; a failed run leaves the gap open', () => {
  const runs = [
    run(9, '2026-12-16T14:10:00Z', { conclusion: 'failure' }),
    run(8, '2026-12-16T12:00:00Z', { event: 'pull_request' }),
    run(7, '2026-12-16T11:00:00Z', { head_branch: 'feature' }),
    run(6, '2026-12-16T02:10:00Z', { event: 'workflow_dispatch' }),
    run(5, '2026-12-15T02:10:00Z'),
    run(4, '2026-12-14T02:10:00Z'),
    run(3, '2026-12-13T02:10:00Z'),
  ];
  assert.deepEqual(pointsToRead(runs).map((r) => r.id), [6, 5, 4]);
  assert.equal(EXPORT_READS, 3);
  const r = backupRecoveryPoints(runs, new Map([[6, '2026-12-16T02:11:00Z'], [5, '2026-12-15T02:11:00Z'], [4, '2026-12-14T02:11:00Z']]), t('2026-12-16T23:00:00Z'));
  assert.deepEqual(r.reasons, ['backup_rpo_warning'], 'the failed 14:10 run is no recovery point: 20 h 49 min since the last one');
});

test('unread export times are no observation; a caller that reads none is not judged', () => {
  const runs = listing(DEC.slice(0, 2));
  assert.deepEqual(backupRecoveryPoints(runs, undefined, t('2026-12-08T14:00:00Z')), { readable: true, judged: false, reasons: [], recoveryPoint: null });
  const partial = backupRecoveryPoints(runs, new Map([[1000, DEC[0].exported]]), t('2026-12-08T14:00:00Z'));
  assert.equal(partial.readable, false);
  assert.deepEqual(partial.reasons, []);
  assert.equal(backupRecoveryPoints(runs, times(DEC.slice(0, 2)), NaN).readable, false);
  // A plain object of id → time works the same as a Map.
  assert.deepEqual(backupRecoveryPoints(runs, { 1000: DEC[0].exported, 999: DEC[1].exported }, t('2026-12-08T14:00:00Z')).reasons, ['backup_interval_exceeded']);
});

test('the thresholds: RPO 24 h, warning 20 h', () => {
  assert.equal(BACKUP_RPO_MS, 24 * H);
  assert.equal(BACKUP_RPO_WARN_MS, 20 * H);
});

test('a gap of 24 h 54 min (5 to 6 December) is reported though run starts were 23 h 41 min apart; 24 h 0 min 1 s is too', () => {
  assert.deepEqual(judge([DEC[2], DEC[3]], '2026-12-06T12:00:00Z').reasons, ['backup_interval_exceeded']);
  const justOver = [{ created: '2026-12-16T02:10:00Z', exported: '2026-12-16T02:11:01Z' }, { created: '2026-12-15T02:10:00Z', exported: '2026-12-15T02:11:00Z' }];
  assert.deepEqual(judge(justOver, '2026-12-16T02:20:00Z').reasons, ['backup_interval_exceeded']);
});

// Failed uploads: the workflow writes no manifest and no heartbeat unless the upload is read back and matches
// (backup-d1.yml), so the run fails and is no recovery point, even though its export step succeeded.
const failedAtUpload = (id, created, exported) => ({
  run: run(id, created, { conclusion: 'failure', updated_at: created }),
  jobs: jobs(exported, [{ name: 'Upload to R2 (studioos-backups)', started_at: exported, conclusion: 'failure' }]),
});

test('a failed upload is no recovery point: its export step ran, but the gap stays open from the last good point', () => {
  const failed = failedAtUpload(3, '2026-12-16T02:10:00Z', '2026-12-16T02:11:00Z');
  assert.equal(exportTimeOf(failed.jobs), '2026-12-16T02:11:00.000Z', 'the export itself started');
  const runs = [failed.run, run(2, '2026-12-15T14:10:00Z'), run(1, '2026-12-15T02:10:00Z')];
  assert.deepEqual(pointsToRead(runs).map((r) => r.id), [2, 1], 'the failed run is not read as a point');
  const times = new Map([[2, '2026-12-15T14:11:00Z'], [1, '2026-12-15T02:11:00Z']]);
  assert.deepEqual(backupRecoveryPoints(runs, times, t('2026-12-16T09:00:00Z')).reasons, [], '18 h 49 min since the last good point');
  assert.deepEqual(backupRecoveryPoints(runs, times, t('2026-12-16T10:12:00Z')).reasons, ['backup_rpo_warning'], 'past 20 h: warned');
  // Even an export time supplied for the failed run is never used.
  assert.deepEqual(backupRecoveryPoints(runs, new Map([...times, [3, '2026-12-16T02:11:00Z']]), t('2026-12-16T10:12:00Z')).recoveryPoint.newestExportedAt,
    '2026-12-15T14:11:00.000Z');
});

test('both runs of a day fail at upload: the next good point closes a gap over 24 h', () => {
  const runs = [
    run(5, '2026-12-17T02:10:00Z'),
    failedAtUpload(4, '2026-12-16T14:10:00Z', '2026-12-16T14:11:00Z').run,
    failedAtUpload(3, '2026-12-16T02:10:00Z', '2026-12-16T02:11:00Z').run,
    run(2, '2026-12-15T14:10:00Z'),
  ];
  const r = backupRecoveryPoints(runs, new Map([[5, '2026-12-17T02:11:00Z'], [2, '2026-12-15T14:11:00Z']]), t('2026-12-17T02:20:00Z'));
  assert.deepEqual(r.reasons, ['backup_interval_exceeded']);
  assert.equal(r.recoveryPoint.intervalSeconds, 36 * 3600);
});

// Retries: a re-run keeps the run's id and created_at, bumps run_attempt and run_started_at, and the jobs listing
// (filter=latest, GitHub's default) holds the latest attempt's steps.
test('a failed upload retried hours later: the point is the retry\'s export, not the run\'s creation', () => {
  const retried = run(7, '2026-12-16T02:10:00Z', { run_attempt: 2, run_started_at: '2026-12-16T09:30:00Z', updated_at: '2026-12-16T09:34:00Z' });
  const runs = [retried, run(6, '2026-12-15T02:10:00Z')];
  const retryJobs = jobs('2026-12-16T09:31:10Z');
  const times = new Map([[7, exportTimeOf(retryJobs)], [6, '2026-12-15T02:11:00Z']]);
  const r = backupRecoveryPoints(runs, times, t('2026-12-16T10:00:00Z'));
  assert.equal(r.recoveryPoint.newestExportedAt, '2026-12-16T09:31:10.000Z');
  assert.equal(r.recoveryPoint.intervalSeconds, 31 * 3600 + 20 * 60 + 10, '31 h 20 min 10 s, not the 24 h the creation times suggest');
  assert.deepEqual(r.reasons, ['backup_interval_exceeded']);
});

test('a retry still running is no point yet; the last good point still counts', () => {
  const inFlight = run(9, '2026-12-16T02:10:00Z', { status: 'in_progress', conclusion: null, run_attempt: 2, run_started_at: '2026-12-16T09:30:00Z' });
  const runs = [inFlight, run(8, '2026-12-15T14:10:00Z'), run(7, '2026-12-15T02:10:00Z')];
  assert.deepEqual(pointsToRead(runs).map((r) => r.id), [8, 7]);
  const r = backupRecoveryPoints(runs, new Map([[8, '2026-12-15T14:11:00Z'], [7, '2026-12-15T02:11:00Z']]), t('2026-12-16T09:40:00Z'));
  assert.deepEqual(r.reasons, []);
  assert.equal(r.recoveryPoint.newestAgeSeconds, 19 * 3600 + 29 * 60);
});

test('the second daily run as the retry: the 02:10 run fails at upload, the 14:10 run keeps the RPO', () => {
  const runs = [run(12, '2026-12-16T14:10:00Z'), failedAtUpload(11, '2026-12-16T02:10:00Z', '2026-12-16T02:11:00Z').run, run(10, '2026-12-15T14:10:00Z')];
  const r = backupRecoveryPoints(runs, new Map([[12, '2026-12-16T14:11:30Z'], [10, '2026-12-15T14:11:00Z']]), t('2026-12-16T14:30:00Z'));
  assert.equal(r.recoveryPoint.intervalSeconds, 24 * 3600 + 30, 'exactly 24 h 0 min 30 s');
  assert.deepEqual(r.reasons, ['backup_interval_exceeded'], 'thirty seconds over is over');
  const onTime = backupRecoveryPoints(runs, new Map([[12, '2026-12-16T14:10:50Z'], [10, '2026-12-15T14:11:00Z']]), t('2026-12-16T14:30:00Z'));
  assert.deepEqual(onTime.reasons, [], '23 h 59 min 50 s is inside');
});

test('a re-run of an older run that finishes last is still among the newest points read', () => {
  // Run 20 (created 15 Dec 02:10) failed and was re-run on 16 Dec 16:00, after runs 21 and 22 had succeeded.
  const runs = [
    run(22, '2026-12-16T02:10:00Z'),
    run(21, '2026-12-15T14:10:00Z'),
    run(20, '2026-12-15T02:10:00Z', { run_attempt: 2, run_started_at: '2026-12-16T16:00:00Z' }),
    run(19, '2026-12-14T14:10:00Z'),
  ];
  assert.deepEqual(pointsToRead(runs).map((r) => r.id), [20, 22, 21], 'ordered by the latest attempt\'s start, not by creation');
  const r = backupRecoveryPoints(runs, new Map([[22, '2026-12-16T02:11:00Z'], [21, '2026-12-15T14:11:00Z'], [20, '2026-12-16T16:01:00Z']]), t('2026-12-16T16:10:00Z'));
  assert.equal(r.recoveryPoint.newestExportedAt, '2026-12-16T16:01:00.000Z');
  assert.equal(r.recoveryPoint.intervalSeconds, 13 * 3600 + 50 * 60);
});
