/** D8754: scheduled backup and monitoring health from run records, and its once-per-episode alert. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APPROVAL_GRACE_MS, BACKUP_MAX_AGE_MS, INDEPENDENT_COPY_STEPS, OPS_REASONS, QUEUED_GRACE_MS, STANDING_REASONS, WATCHED, groupPeerRuns, inGroup, independentCopyOf, opsScheduleHealth, withWaiting, workflowHealth } from './opsScheduleHealth.mjs';
import { createHealthMonitor, safeHealthFacts } from '../health-alert-episodes.mjs';
import { message } from './githubAlerts.mjs';

const H = 3_600_000;
const backup = WATCHED.find((w) => w.workflow === 'backup-d1.yml');
const probe = WATCHED.find((w) => w.workflow === 'magic-link-insert-probe.yml');
const drift = WATCHED.find((w) => w.workflow === 'admin-drift.yml');
const overlap = WATCHED.find((w) => w.workflow === 'pr-overlap.yml');
const roundTrip = WATCHED.find((w) => w.workflow === 'magic-link-probe.yml');
const run = (id, createdAt, status, conclusion = null, patch = {}) =>
  ({ id, head_branch: 'main', event: 'schedule', created_at: new Date(createdAt).toISOString(), status, conclusion, ...patch });

// The record that opened #8754: the last success on 21 November, then four daily runs waiting on the reviewer.
const NOW = Date.parse('2026-11-26T09:00:00Z');
const RECORD = [
  run(45601802222, Date.parse('2026-11-25T11:09:36Z'), 'waiting'),
  run(45392739036, Date.parse('2026-11-24T12:21:36Z'), 'waiting'),
  run(45158038475, Date.parse('2026-11-23T10:39:04Z'), 'waiting'),
  run(45008680536, Date.parse('2026-11-22T09:40:26Z'), 'waiting'),
  run(44890546972, Date.parse('2026-11-21T09:38:36Z'), 'completed', 'success'),
];

test('the 22 to 25 November backup record is an approval wait and a stale backup, 119 hours old', () => {
  const r = workflowHealth(backup, RECORD, null, NOW);
  assert.deepEqual(r.reasons, ['approval_pending', 'backup_stale']);
  assert.equal(r.waiting, 4);
  assert.equal(r.ageHours, 119);
  assert.equal(r.readable, true);
});

test('a backup that succeeded today is healthy; one older than 26 hours is stale even with no run waiting', () => {
  assert.deepEqual(workflowHealth(backup, [run(1, NOW - 7 * H, 'completed', 'success')], null, NOW).reasons, []);
  const old = workflowHealth(backup, [run(2, NOW - BACKUP_MAX_AGE_MS - H, 'completed', 'success')], null, NOW);
  assert.deepEqual(old.reasons, ['schedule_missed', 'backup_stale']);
  // Failed since its last success: stale once that success passes 26 hours.
  const failing = [run(4, NOW - 3 * H, 'completed', 'failure'), run(3, NOW - 27 * H, 'completed', 'success')];
  assert.deepEqual(workflowHealth(backup, failing, ['Export D1 → SQL'], NOW).reasons, ['backup_stale']);
});

test('a run waits up to an hour before it counts as a pending approval', () => {
  const fresh = [run(5, NOW - APPROVAL_GRACE_MS + 60_000, 'waiting'), run(4, NOW - 20 * H, 'completed', 'success')];
  assert.deepEqual(workflowHealth(backup, fresh, null, NOW).reasons, []);
  const late = [run(5, NOW - APPROVAL_GRACE_MS - 60_000, 'waiting'), run(4, NOW - 20 * H, 'completed', 'success')];
  assert.deepEqual(workflowHealth(backup, late, null, NOW).reasons, ['approval_pending']);
});

test('a failure at the workflow\'s own secret guard is a missing credential; any other failure is not', () => {
  const failed = [run(6, NOW - 2 * H, 'completed', 'failure'), run(5, NOW - 20 * H, 'completed', 'success')];
  assert.deepEqual(workflowHealth(backup, failed, ['Preflight — assert required secrets are set'], NOW).reasons, ['credentials_missing']);
  assert.deepEqual(workflowHealth(backup, failed, ['Export D1 → SQL'], NOW).reasons, []);
  const driftFailed = [run(7, NOW - 2 * H, 'completed', 'failure'), run(6, NOW - 7 * 24 * H, 'completed', 'success')];
  assert.deepEqual(workflowHealth(drift, driftFailed, ['Read with GET only; fail closed when the token cannot read an expected setting'], NOW).reasons, ['credentials_missing']);
  // The probe names no guard step: its failures are latency or evidence verdicts (#8755), not credentials.
  assert.deepEqual(workflowHealth(probe, [run(8, NOW - 2 * H, 'completed', 'failure'), run(7, NOW - 20 * H, 'completed', 'success')], ['Observe the scheduled application check'], NOW).reasons, []);
  // Unread failed steps: no observation.
  assert.equal(workflowHealth(backup, failed, null, NOW).readable, false);
});

test('a schedule that stops firing is missed within its window; pull-request and branch runs do not count', () => {
  assert.deepEqual(workflowHealth(probe, [run(9, NOW - 10 * H, 'completed', 'success')], null, NOW).reasons, ['schedule_missed']);
  assert.deepEqual(workflowHealth(probe, [run(9, NOW - 3 * H, 'completed', 'success')], null, NOW).reasons, []);
  const others = [run(10, NOW - H, 'completed', 'success', { event: 'pull_request' }), run(11, NOW - H, 'completed', 'success', { head_branch: 'feature' })];
  assert.deepEqual(workflowHealth(backup, others, null, NOW).reasons, ['schedule_missed', 'backup_stale']);
  assert.deepEqual(workflowHealth(drift, [run(12, NOW - 7 * 24 * H, 'completed', 'success')], null, NOW).reasons, []);
});

test('the whole: active on any reason, null when unreadable and nothing is wrong, false only when every read is healthy', () => {
  const ok = (spec) => workflowHealth(spec, [run(1, NOW - H, 'completed', 'success')], null, NOW);
  assert.equal(opsScheduleHealth([ok(backup), ok(probe), ok(drift)]).active, false);
  assert.equal(opsScheduleHealth(WATCHED.map(ok)).active, false, 'every watched job healthy is healthy');
  const bad = opsScheduleHealth([workflowHealth(backup, RECORD, null, NOW), ok(probe), ok(drift)]);
  assert.deepEqual(bad, { active: true, reasons: ['approval_pending', 'backup_stale'], workflows: ['backup-d1.yml'], ageHours: 119, blockedBy: [] });
  const unread = workflowHealth(probe, null, null, NOW);
  assert.equal(opsScheduleHealth([ok(backup), unread, ok(drift)]).active, null);
  assert.equal(opsScheduleHealth([workflowHealth(backup, RECORD, null, NOW), unread]).active, true, 'a known problem is not hidden by an unread one');
  assert.equal(opsScheduleHealth([]).active, null);
});

// D10258 (#10258): the RPO between recovery points, from the export step's start, not the run's.
test('runs exported at 7 Dec 11:25:47 and 8 Dec 13:25:13, now 8 Dec 14:00: backup_interval_exceeded, 25 h apart', () => {
  const runs = [
    run(48066225484, Date.parse('2026-12-08T13:04:37Z'), 'completed', 'success', { run_started_at: '2026-12-08T13:04:37Z' }),
    run(47809707458, Date.parse('2026-12-07T11:24:03Z'), 'completed', 'success', { run_started_at: '2026-12-07T11:24:03Z' }),
  ];
  const exportTimes = new Map([[48066225484, '2026-12-08T13:25:13Z'], [47809707458, '2026-12-07T11:25:47Z']]);
  const now = Date.parse('2026-12-08T14:00:00Z');
  const r = workflowHealth(backup, runs, null, now, [], exportTimes);
  assert.deepEqual(r.reasons, ['backup_interval_exceeded']);
  assert.equal(r.recoveryPoint.intervalHours, 25);
  assert.equal(r.recoveryPoint.intervalSeconds, 93_566);
  assert.equal(r.recoveryPoint.newestAgeSeconds, 2_087);
  // The same runs judged by run start alone, as before #10258: nothing to report.
  assert.deepEqual(workflowHealth(backup, runs, null, now).reasons, []);
  const whole = opsScheduleHealth([r]);
  assert.equal(whole.active, true);
  assert.deepEqual(whole.reasons, ['backup_interval_exceeded']);
  assert.equal(whole.backupIntervalSeconds, 93_566);
  assert.ok(OPS_REASONS.includes('backup_interval_exceeded') && OPS_REASONS.includes('backup_rpo_warning'));
  const text = message('ops-schedules', 'open', safeHealthFacts({ opsReasons: whole.reasons, backupIntervalSeconds: whole.backupIntervalSeconds, backupPointAgeSeconds: whole.backupPointAgeSeconds }));
  assert.match(text, /backup_interval_exceeded/);
  assert.match(text, /The two newest recovery points were exported 25 h 59 min apart; the newest was exported 0 h 34 min ago \(RPO: 24 h\)\./);
});

test('D10258: an unread export step leaves the backup unread, never healthy', () => {
  const runs = [run(2, NOW - 2 * H, 'completed', 'success'), run(1, NOW - 14 * H, 'completed', 'success')];
  const r = workflowHealth(backup, runs, null, NOW, [], new Map([[2, new Date(NOW - 2 * H).toISOString()]]));
  assert.equal(r.readable, false);
  assert.equal(opsScheduleHealth([r]).active, null);
});

function fixture() {
  const rows = [];
  const sent = [];
  const api = async (path, init = {}) => {
    if (init.method === 'POST' && path.endsWith('/issues')) {
      const body = JSON.parse(init.body);
      rows.push({ number: rows.length + 1, title: body.title, body: body.body, state: 'open', labels: [], user: { login: 'github-actions[bot]' }, html_url: `https://github.com/AxalNetwork/StudioOS/issues/${rows.length + 1}` });
      return structuredClone(rows.at(-1));
    }
    const m = path.match(/\/issues\/(\d+)$/);
    if (m && init.method === 'PATCH') {
      const row = rows[Number(m[1]) - 1];
      // Only the fields the monitor writes: body, labels, state and state_reason.
      const patch = JSON.parse(init.body);
      for (const key of ['body', 'labels', 'state', 'state_reason']) if (key in patch) row[key] = patch[key];
      return structuredClone(row);
    }
    if (m) return structuredClone(rows[Number(m[1]) - 1]);
    return structuredClone(rows.filter((row) => path.includes('state=all') || row.state === 'open'));
  };
  const monitor = createHealthMonitor({ repo: 'AxalNetwork/StudioOS', api, now: () => NOW,
    deliver: async (value) => { sent.push(value); return { state: 'acknowledged', receipt: { transport: 'webhook', status: 200 } }; } });
  return { rows, sent, monitor };
}

test('the alert opens once, stays open through unreadable checks, and closes on a healthy read', async () => {
  const f = fixture();
  const bad = opsScheduleHealth([workflowHealth(backup, RECORD, null, NOW)]);
  for (const source of [1, 2, 3]) await f.monitor.apply('ops-schedules', bad.active, { opsReasons: bad.reasons, opsWorkflows: bad.workflows, ageHours: bad.ageHours }, source);
  assert.equal(f.rows.length, 1);
  assert.equal(f.sent.length, 1);
  assert.equal(f.rows[0].title, '[alert] scheduled production operations not running');
  assert.match(f.sent[0].text, /approval_pending, backup_stale/);
  assert.match(f.sent[0].text, /119 h old/);
  await f.monitor.apply('ops-schedules', null, {}, 4);
  assert.equal(f.rows[0].state, 'open');
  await f.monitor.apply('ops-schedules', false, {}, 5);
  assert.equal(f.rows[0].state, 'closed');
  assert.equal(f.sent.length, 2);
});

test('only named reasons and workflow files reach the alert, never other text', () => {
  const facts = safeHealthFacts({ opsReasons: ['approval_pending', 'rm -rf', 'approval_pending'], opsWorkflows: ['backup-d1.yml', '../secret', 'x.yml'], ageHours: 119, token: 'private' });
  assert.deepEqual(facts, { ageHours: 119, opsReasons: ['approval_pending'], opsWorkflows: ['backup-d1.yml', 'x.yml'] });
  assert.match(message('ops-schedules', 'open', {}), /\(unavailable\)/);
});

test('the hourly job reads run records only: no environment, no production secret, actions: read', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/github-alerts.yml', import.meta.url), 'utf8');
  const job = workflow.split('\n  ops-schedules:\n')[1].split('\n  queue-deadline:\n')[0];
  assert.match(job, /github\.event\.schedule == '7 \* \* \* \*'/);
  assert.match(job, /actions: read/);
  assert.match(job, /github-alerts\.mjs ops-schedules/);
  assert.doesNotMatch(job, /environment:/);
  assert.deepEqual([...job.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]), ['SLACK_GITHUB_WEBHOOK_URL']);
});

// D9052: pr-overlap.yml as its runs stood at 18:00Z on 27 November. Run 44967515105 had waited on the environment since
// 22 November, holding the `pr-overlap` concurrency group: every newer run was created, sat pending, and was cancelled
// by the next one. The last success was 21 November 19:42Z. Created runs kept arriving, so `schedule_missed` stayed quiet.
const OVERLAP_NOW = Date.parse('2026-11-27T18:00:00Z');
const at = (iso) => Date.parse(iso);
const OVERLAP_RECORD = [
  run(46025401866, at('2026-11-27T15:29:45Z'), 'pending'),
  ...[[45944870091, '2026-11-27T05:16:58Z'], [45905423635, '2026-11-26T22:32:18Z'], [45825478638, '2026-11-26T13:03:43Z'],
    [45746077976, '2026-11-26T03:00:13Z'], [45686233276, '2026-11-25T19:32:38Z'], [45581547842, '2026-11-25T09:01:57Z'],
    [45511396804, '2026-11-24T23:36:24Z'], [45411316395, '2026-11-24T14:11:24Z'], [45312982788, '2026-11-24T02:31:15Z'],
    [45202937912, '2026-11-23T15:14:12Z'], [45108808082, '2026-11-23T03:55:47Z'], [45079342698, '2026-11-22T22:43:56Z'],
    [45048852050, '2026-11-22T17:20:10Z'], [45004081024, '2026-11-22T08:42:46Z']].map(([id, t]) => run(id, at(t), 'completed', 'cancelled')),
  run(44967515105, at('2026-11-22T00:37:22Z'), 'waiting'),
  run(44942345388, at('2026-11-21T19:42:15Z'), 'completed', 'success'),
  run(44900199494, at('2026-11-21T11:40:13Z'), 'completed', 'success'),
];

test('D9052: watched jobs carry a success window and a concurrency group; pr-overlap and the round-trip probe are watched', () => {
  assert.ok(overlap && roundTrip);
  for (const spec of WATCHED) {
    assert.ok(Number.isFinite(spec.successWindow) && spec.successWindow > 0, spec.workflow);
    if (spec.group) {
      const yml = readFileSync(new URL(`../../.github/workflows/${spec.workflow}`, import.meta.url), 'utf8');
      // #10264: a workflow whose scheduled runs leave the group names it as the expression's fallback.
      const fixed = spec.scheduledOutsideGroup ? `\\$\\{\\{ .+ \\|\\| '${spec.group}' \\}\\}` : spec.group;
      assert.match(yml, new RegExp(`\\n  group: ${fixed}\\n`), `${spec.workflow} is in concurrency group ${spec.group}`);
    }
  }
  assert.equal(overlap.successWindow, 24 * H);
  assert.equal(roundTrip.successWindow, 24 * H);
  assert.equal(probe.successWindow, 24 * H);
  for (const reason of ['no_recent_success', 'queued_behind']) assert.ok(OPS_REASONS.includes(reason), reason);
});

test('D9052: created-then-cancelled pr-overlap runs behind one older waiting run are no_recent_success and queued_behind, naming 44967515105', () => {
  const r = workflowHealth(overlap, OVERLAP_RECORD, null, OVERLAP_NOW);
  assert.deepEqual(r.reasons, ['approval_pending', 'no_recent_success', 'queued_behind']);
  assert.deepEqual(r.blockedBy, [44967515105]);
  assert.equal(r.successAgeHours, 142);
  // Without the waiting run, created-then-cancelled is still no recent success, and nothing is queued behind.
  const cancelledOnly = OVERLAP_RECORD.filter((x) => x.status !== 'waiting');
  assert.deepEqual(workflowHealth(overlap, cancelledOnly, null, OVERLAP_NOW).reasons, ['no_recent_success']);
  const whole = opsScheduleHealth([r]);
  assert.equal(whole.active, true);
  assert.deepEqual(whole.blockedBy, [44967515105]);
  const text = message('ops-schedules', 'open', safeHealthFacts({ opsReasons: whole.reasons, opsWorkflows: whole.workflows, opsBlockedBy: whole.blockedBy }));
  assert.match(text, /no_recent_success, queued_behind/);
  assert.match(text, /queued behind waiting run 44967515105;/);
});

test('D9052: a recent success is healthy; one older than the job\'s window is no_recent_success', () => {
  const healthy = [run(3, OVERLAP_NOW - 2 * H, 'completed', 'success'), run(2, OVERLAP_NOW - 6 * H, 'completed', 'cancelled')];
  const r = workflowHealth(overlap, healthy, null, OVERLAP_NOW);
  assert.deepEqual(r.reasons, []);
  assert.deepEqual(r.blockedBy, []);
  const recent = (age) => [run(5, OVERLAP_NOW - 2 * H, 'completed', 'failure'), run(4, OVERLAP_NOW - age, 'completed', 'success')];
  assert.deepEqual(workflowHealth(probe, recent(24 * H - 60_000), [], OVERLAP_NOW).reasons, []);
  assert.deepEqual(workflowHealth(probe, recent(24 * H + 60_000), [], OVERLAP_NOW).reasons, ['no_recent_success']);
  // No success in the listing at all: older than every listed run.
  assert.deepEqual(workflowHealth(roundTrip, [run(6, OVERLAP_NOW - 2 * H, 'completed', 'failure')], [], OVERLAP_NOW).reasons, ['no_recent_success']);
  // The backup's own form of the same check stays backup_stale, once.
  assert.deepEqual(workflowHealth(backup, [run(7, OVERLAP_NOW - 2 * H, 'completed', 'failure')], [], OVERLAP_NOW).reasons, ['backup_stale']);
});

test('D9052: queued_behind needs a pending run past the grace and an older waiting run', () => {
  const ok = run(1, OVERLAP_NOW - 3 * H, 'completed', 'success');
  const waitingOld = run(2, OVERLAP_NOW - 30 * 60_000 - QUEUED_GRACE_MS, 'waiting');
  const fresh = [run(3, OVERLAP_NOW - QUEUED_GRACE_MS + 60_000, 'pending'), waitingOld, ok];
  assert.ok(!workflowHealth(overlap, fresh, null, OVERLAP_NOW).reasons.includes('queued_behind'), 'pending inside the grace');
  const late = [run(3, OVERLAP_NOW - QUEUED_GRACE_MS - 60_000, 'pending'), waitingOld, ok];
  assert.deepEqual(workflowHealth(overlap, late, null, OVERLAP_NOW).blockedBy, [2]);
  const newerWaiting = [run(4, OVERLAP_NOW - 5 * 60_000, 'waiting'), run(3, OVERLAP_NOW - 2 * H, 'pending'), ok];
  assert.deepEqual(workflowHealth(overlap, newerWaiting, null, OVERLAP_NOW).reasons, [], 'a waiting run newer than the pending one does not hold it');
  const noWaiting = [run(3, OVERLAP_NOW - 2 * H, 'pending'), ok];
  assert.deepEqual(workflowHealth(overlap, noWaiting, null, OVERLAP_NOW).reasons, []);
  // Only a pending run is queued: a running one behind a waiting run is not.
  const running = [run(3, OVERLAP_NOW - 75 * 60_000, 'in_progress'), waitingOld, ok];
  assert.ok(!workflowHealth(overlap, running, null, OVERLAP_NOW).reasons.includes('queued_behind'));
  // Two waiting runs ahead of a stuck one are named oldest first.
  const two = [run(3, OVERLAP_NOW - 2 * H, 'pending'), run(8, OVERLAP_NOW - 3 * H, 'waiting'), run(7, OVERLAP_NOW - 4 * H, 'waiting'), ok];
  assert.deepEqual(workflowHealth(overlap, two, null, OVERLAP_NOW).blockedBy, [7, 8]);
});

test('D9052: the round-trip probe queues behind the insert probe\'s waiting run in the shared mailbox group, which is named', () => {
  // 29 November: magic-link-probe.yml's runs all pending, magic-link-insert-probe.yml's run 44981282841 waiting since the 22nd.
  // That was the layout before #10264, when the insert probe's scheduled reads were in the mailbox group too.
  const probe = { ...WATCHED.find((w) => w.workflow === 'magic-link-insert-probe.yml'), scheduledOutsideGroup: false };
  const now = Date.parse('2026-11-29T18:00:00Z');
  const trip = [run(46268625057, at('2026-11-29T13:39:38Z'), 'pending'), run(44953309502, at('2026-11-21T21:46:55Z'), 'completed', 'failure')];
  const insert = [run(46263669722, at('2026-11-29T12:42:23Z'), 'pending'), run(44981282841, at('2026-11-22T03:34:50Z'), 'waiting'),
    run(44653773785, at('2026-11-20T01:27:38Z'), 'completed', 'success')];
  const unrelated = [run(44967515105, at('2026-11-22T00:37:22Z'), 'waiting')];
  const listings = [{ spec: probe, runs: insert }, { spec: overlap, runs: unrelated }, { spec: roundTrip, runs: trip }];
  assert.deepEqual(groupPeerRuns(roundTrip, listings).map((x) => x.id), [46263669722, 44981282841, 44653773785]);
  const ungrouped = [...listings, { spec: { workflow: 'other.yml', group: null }, runs: unrelated }];
  assert.deepEqual(groupPeerRuns(backup, ungrouped), [], 'no group, no peers');
  assert.deepEqual(groupPeerRuns(roundTrip, [{ spec: probe, runs: null }]), [], 'an unread peer adds nothing');
  const r = workflowHealth(roundTrip, trip, [], now, groupPeerRuns(roundTrip, listings));
  assert.deepEqual(r.reasons, ['no_recent_success', 'queued_behind']);
  assert.deepEqual(r.blockedBy, [44981282841]);
  const i = workflowHealth(probe, insert, [], now, groupPeerRuns(probe, listings));
  assert.deepEqual(i.blockedBy, [44981282841]);
  assert.deepEqual(opsScheduleHealth([r, i]).blockedBy, [44981282841], 'one blocking run is named once');
});

test('D9052: unreadable evidence stays active null; only run ids reach the alert as blocking runs', () => {
  const ok = (spec) => workflowHealth(spec, [run(1, NOW - H, 'completed', 'success')], null, NOW);
  const unread = workflowHealth(overlap, null, null, NOW);
  assert.equal(unread.readable, false);
  assert.equal(opsScheduleHealth([...WATCHED.filter((w) => w !== overlap).map(ok), unread]).active, null);
  const facts = safeHealthFacts({ opsReasons: ['queued_behind'], opsBlockedBy: [44967515105, 44967515105, -1, 1.5, '44981282841', 44981282841] });
  assert.deepEqual(facts.opsBlockedBy, [44967515105, 44981282841]);
  assert.doesNotMatch(message('ops-schedules', 'open', { opsReasons: ['schedule_missed'] }), /queued behind/);
  assert.match(message('ops-schedules', 'open', { opsReasons: ['queued_behind'], opsBlockedBy: [1, 2] }), /waiting runs 1, 2; approve, reject or cancel them/);
});

test('#10264: the insert probe\'s scheduled evidence reads neither hold up nor queue behind the mailbox group; its sends still do', () => {
  assert.equal(probe.scheduledOutsideGroup, true, 'the insert probe\'s scheduled reads are out of the mailbox group');
  assert.equal(roundTrip.scheduledOutsideGroup, undefined, 'every round-trip run sends, so every one stays in the group');
  const now = Date.parse('2026-12-13T18:00:00Z');
  const trip = [run(901, now - 3 * H, 'pending'), run(900, now - 30 * H, 'completed', 'success')];
  // The same shape as 29 November: an old scheduled read waiting on its environment, a newer one pending.
  const reads = [run(812, now - 2 * H, 'pending'), run(811, now - 9 * H, 'waiting'), run(810, now - 20 * H, 'completed', 'success')];
  const listings = [{ spec: probe, runs: reads }, { spec: roundTrip, runs: trip }];
  assert.deepEqual(groupPeerRuns(roundTrip, listings), [], 'a scheduled read is not a peer in the mailbox group');
  assert.ok(!workflowHealth(roundTrip, trip, [], now, groupPeerRuns(roundTrip, listings)).reasons.includes('queued_behind'));
  const own = workflowHealth(probe, reads, [], now, groupPeerRuns(probe, listings));
  assert.ok(!own.reasons.includes('queued_behind'), 'a scheduled read in its own group is not queued behind another read');
  assert.ok(own.reasons.includes('approval_pending'), 'the waiting read is still reported, as an approval wait');
  // A manual public-edge send of the insert probe is in the mailbox group: waiting, it is named as the blocker.
  const send = run(820, now - 5 * H, 'waiting', null, { event: 'workflow_dispatch' });
  const withSend = [{ spec: probe, runs: [...reads, send] }, { spec: roundTrip, runs: trip }];
  assert.deepEqual(groupPeerRuns(roundTrip, withSend).map((x) => x.id), [820]);
  assert.deepEqual(workflowHealth(roundTrip, trip, [], now, groupPeerRuns(roundTrip, withSend)).blockedBy, [820]);
  assert.equal(inGroup(probe, send), true);
  assert.equal(inGroup(probe, reads[0]), false);
  assert.equal(inGroup(roundTrip, trip[0]), true);
});

// #8797, 2026-12-13: the probe's newest 30 runs were all `pending` behind run 44981282841, waiting on production-ops
// since 2026-11-22. That run was not on the page, so the check said no_recent_success and named no blocker.
test('#8797: a holder off the newest page is read on its own, reported, and named while it holds the group', () => {
  const now = Date.parse('2026-12-13T13:06:00Z');
  const page = Array.from({ length: 30 }, (_, i) => run(49085967203 - i, now - (2 + i * 4) * H, 'pending'));
  const holder = run(44981282841, Date.parse('2026-11-22T03:34:50Z'), 'waiting');
  const merged = withWaiting(page, [holder]);
  assert.equal(merged.length, 31);
  // Without the waiting read the holder is invisible: no approval wait, no blocker.
  const before = workflowHealth(probe, page, null, now);
  assert.deepEqual(before.blockedBy, []);
  assert.ok(!before.reasons.includes('approval_pending'));
  // With it, the approval wait is reported, whatever group the scheduled runs are in (#10264 moves them out).
  const seen = workflowHealth(probe, merged, null, now);
  assert.equal(seen.waiting, 1);
  for (const reason of ['approval_pending', 'no_recent_success']) assert.ok(seen.reasons.includes(reason), reason);
  // While scheduled runs share the mailbox group (main on 2026-12-13), the holder is named as the blocker.
  const sharing = { ...probe, scheduledOutsideGroup: false };
  const held = workflowHealth(sharing, merged, null, now);
  assert.deepEqual(held.blockedBy, [44981282841]);
  assert.ok(held.reasons.includes('queued_behind'));
  const whole = opsScheduleHealth([held]);
  assert.match(message('ops-schedules', 'open', safeHealthFacts({ opsReasons: whole.reasons, opsWorkflows: whole.workflows, opsBlockedBy: whole.blockedBy })),
    /queued behind waiting run 44981282841; approve, reject or cancel it/);
});

test('#8797: withWaiting keeps the page order, adds each waiting run once, and refuses an unread list', () => {
  const a = run(3, 3 * H, 'pending'), b = run(2, 2 * H, 'waiting'), c = run(1, 1 * H, 'waiting');
  assert.deepEqual(withWaiting([a, b], [b, c]).map((r) => r.id), [3, 2, 1], 'b is listed once; c is appended');
  assert.deepEqual(withWaiting([a], [run(9, 9, 'completed', 'success')]).map((r) => r.id), [3], 'only waiting runs are added');
  assert.equal(withWaiting(null, []), null);
  assert.equal(withWaiting([a], undefined), null, 'an unread waiting list is no observation');
  // The check reads each watched workflow's waiting runs on main, beside its newest page.
  const reader = readFileSync(new URL('../github-alerts.mjs', import.meta.url), 'utf8');
  assert.match(reader, /actions\/workflows\/\$\{spec\.workflow\}\/runs\?branch=main&status=waiting&per_page=100/);
  assert.match(reader, /runs = withWaiting\(listing\?\.workflow_runs, held\?\.workflow_runs\);/);
});

// D10442 (#10442): a backup that made only the primary copy says so. Jobs listings below are synthetic and shaped like
// `GET /actions/runs/<id>/jobs`; step names are backup-d1.yml's own.
const COPY = 'Independent encrypted copy (D4558)';
const COPY_HEARTBEAT = "Write the independent copy's heartbeat";
const jobsWith = (copy, heartbeat = copy) => ({ jobs: [{ name: 'backup', steps: [
  { name: 'Record the Time Travel bookmark before the export', conclusion: 'success' },
  { name: 'Write D1 heartbeat marker', conclusion: 'success' },
  // null: the step is absent from the listing.
  ...(copy === null ? [] : [{ name: COPY, conclusion: copy }]),
  ...(heartbeat === null ? [] : [{ name: COPY_HEARTBEAT, conclusion: heartbeat }]),
] }] });
const HEALTHY = [run(9, NOW - 7 * H, 'completed', 'success')];

test('D10442: the copy step names match backup-d1.yml, and the reason is standing', () => {
  const yml = readFileSync(new URL('../../.github/workflows/backup-d1.yml', import.meta.url), 'utf8');
  const names = [...yml.matchAll(/^ {6}- name: (.+)$/gm)].map((m) => m[1].trim());
  for (const step of INDEPENDENT_COPY_STEPS) assert.equal(names.filter((n) => step.test(n)).length, 1, String(step));
  assert.ok(OPS_REASONS.includes('independent_copy_off'));
  assert.deepEqual(STANDING_REASONS, ['independent_copy_off']);
});

test('D10442: independentCopyOf reads written, off (skipped, absent, failed) and unread', () => {
  assert.equal(independentCopyOf(jobsWith('success')), 'written');
  assert.equal(independentCopyOf(jobsWith('skipped')), 'off');
  assert.equal(independentCopyOf(jobsWith(null)), 'off');
  assert.equal(independentCopyOf(jobsWith('success', 'skipped')), 'off');
  assert.equal(independentCopyOf(jobsWith('success', null)), 'off');
  assert.equal(independentCopyOf(jobsWith('failure', 'skipped')), 'off');
  assert.equal(independentCopyOf({ jobs: [] }), 'off');
  for (const unread of [null, undefined, {}, { jobs: null }, 'text']) assert.equal(independentCopyOf(unread), null);
});

test('D10442: copy off gives independent_copy_off on the backup and "no independent copy" on the alert it rides', () => {
  const off = workflowHealth(backup, HEALTHY, null, NOW, [], undefined, independentCopyOf(jobsWith('skipped')));
  assert.deepEqual([off.reasons, off.readable], [['independent_copy_off'], true]);
  // Alone it opens nothing: the owner may knowingly leave the copy off (#1008), and every run would page.
  const alone = opsScheduleHealth([off]);
  assert.deepEqual([alone.active, alone.reasons, alone.workflows], [false, ['independent_copy_off'], []]);
  // With another reason the alert opens, and the copy's line is on it; the heading lists only the reasons that opened it.
  const stale = workflowHealth(backup, RECORD, null, NOW, [], undefined, 'off');
  const both = opsScheduleHealth([stale]);
  assert.deepEqual([both.active, both.reasons], [true, ['approval_pending', 'backup_stale', 'independent_copy_off']]);
  const text = message('ops-schedules', 'open', safeHealthFacts({ opsReasons: both.reasons, opsWorkflows: both.workflows, ageHours: both.ageHours }));
  assert.match(text, /no independent copy/);
  assert.match(text, /\(approval_pending, backup_stale\)/);
  // Only the fixed sentence: no bucket, endpoint, account or key name.
  assert.doesNotMatch(text, /DR_COPY|bucket|endpoint|AWS_|age1|ACCESS_KEY/i);
  assert.doesNotMatch(message('ops-schedules', 'open', { opsReasons: ['backup_stale'] }), /independent copy/);
});

test('D10442: a written copy gives no reason; skipped or absent gives it; an unread listing gives neither reason nor recovery', () => {
  const written = workflowHealth(backup, HEALTHY, null, NOW, [], undefined, independentCopyOf(jobsWith('success')));
  assert.deepEqual([written.reasons, written.readable, opsScheduleHealth([written]).active], [[], true, false]);
  for (const jobs of [jobsWith('skipped'), jobsWith(null)]) {
    assert.deepEqual(workflowHealth(backup, HEALTHY, null, NOW, [], undefined, independentCopyOf(jobs)).reasons, ['independent_copy_off']);
  }
  const unread = workflowHealth(backup, HEALTHY, null, NOW, [], undefined, independentCopyOf(null));
  assert.deepEqual([unread.reasons, unread.readable], [[], false]);
  // Unread is no observation: an open alert stays open (active null), it is not a recovery.
  assert.equal(opsScheduleHealth([unread]).active, null);
  // Not read at all (no successful run listed) judges nothing; only the backup job is ever judged.
  assert.deepEqual(workflowHealth(backup, HEALTHY, null, NOW).reasons, []);
  assert.deepEqual(workflowHealth(overlap, [run(3, NOW - H, 'completed', 'success')], null, NOW, [], undefined, 'off').reasons, []);
});

test('D10442: the reporter reads the copy from the newest successful run\'s jobs it already lists, and passes it on', () => {
  const src = readFileSync(new URL('../github-alerts.mjs', import.meta.url), 'utf8');
  const mode = src.split("if (mode === 'ops-schedules') {")[1].split("if (mode === 'queue-deadline')")[0];
  assert.match(mode, /if \(points\.length\) independentCopy = null;/);
  assert.match(mode, /if \(i === 0\) independentCopy = independentCopyOf\(jobs\);/);
  assert.match(mode, /workflowHealth\(spec, runs, failedSteps, now, groupPeerRuns\(spec, listings\), exportTimes, independentCopy\)/);
  // No new API path: the copy comes from the jobs listing D10258 already reads.
  assert.equal([...mode.matchAll(/\/actions\/runs\/\$\{point\.id\}\/jobs/g)].length, 1);
});

// D10488 (#10488): the scheduled SPA smoke is watched. A silent smoke opens the alert like any other scheduled job.
test('D10488: the scheduled smoke is watched: no run in 36 h is schedule_missed, no success in 48 h no_recent_success', () => {
  // Mutations checked: post-deploy-smoke.yml removed from WATCHED (the lookup fails); its window or successWindow
  // widened or narrowed past the delivered cadence (the 35 h and 47 h cases flip).
  const smoke = WATCHED.find((w) => w.workflow === 'post-deploy-smoke.yml');
  assert.ok(smoke, 'post-deploy-smoke.yml is in WATCHED');
  assert.deepEqual([smoke.window, smoke.successWindow, smoke.group, smoke.credentialStep, smoke.backup], [36 * H, 48 * H, null, null, false]);
  assert.doesNotMatch(readFileSync(new URL('../../.github/workflows/post-deploy-smoke.yml', import.meta.url), 'utf8'), /\n {2}group:/,
    'the smoke declares no concurrency group, so none is named');
  // Healthy: a run 35 h ago that succeeded.
  assert.deepEqual(workflowHealth(smoke, [run(1, NOW - 35 * H, 'completed', 'success')], null, NOW).reasons, []);
  // Silent: its newest run 37 h ago (a success), so no run inside the window.
  assert.deepEqual(workflowHealth(smoke, [run(2, NOW - 37 * H, 'completed', 'success')], null, NOW).reasons, ['schedule_missed']);
  // Running but red: runs keep coming, the newest success is 49 h old.
  const red = [run(5, NOW - 2 * H, 'completed', 'failure'), run(4, NOW - 20 * H, 'completed', 'failure'), run(3, NOW - 49 * H, 'completed', 'success')];
  assert.deepEqual(workflowHealth(smoke, red, ['Live SPA smoke check'], NOW).reasons, ['no_recent_success']);
  // At 47 h the success still counts.
  assert.deepEqual(workflowHealth(smoke, [run(7, NOW - 2 * H, 'completed', 'failure'), run(6, NOW - 47 * H, 'completed', 'success')], ['Live SPA smoke check'], NOW).reasons, []);
  // The alert opens on it and names it.
  const state = opsScheduleHealth([...WATCHED.filter((w) => w !== smoke).map((spec) => ({ workflow: spec.workflow, readable: true, reasons: [] })),
    workflowHealth(smoke, red, ['Live SPA smoke check'], NOW)]);
  assert.deepEqual([state.active, state.reasons, state.workflows], [true, ['no_recent_success'], ['post-deploy-smoke.yml']]);
});
