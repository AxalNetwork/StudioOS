/**
 * GitHub health alerts to Slack (scripts/lib/githubAlerts.mjs, the CLI
 * scripts/github-alerts.mjs, the loader scripts/future-clock.mjs and the
 * workflow .github/workflows/github-alerts.yml). Found on 2026-11-09: two
 * date-bound tests (D5052, D5039) broke every PR, the reviewer called no model
 * while its check read green, and the Actions queue backed up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import {
  ALERT_KINDS, failingTests, futureClockMessage, mainState, message, queueState, reviewState, transition,
} from '../../scripts/lib/githubAlerts.mjs';

const root = resolve(process.cwd());
const read = (p) => readFileSync(resolve(root, p), 'utf8');

test('transition: open once, close once, nothing on repeats or on an unknown state', () => {
  assert.equal(transition(true, false), 'open');
  assert.equal(transition(true, true), 'none');
  assert.equal(transition(false, true), 'close');
  assert.equal(transition(false, false), 'none');
  assert.equal(transition(null, true), 'none');
  assert.equal(transition(null, false), 'none');
});

test('mainState: failure and timeout are red, success is green, cancelled says nothing', () => {
  assert.equal(mainState('failure'), true);
  assert.equal(mainState('timed_out'), true);
  assert.equal(mainState('success'), false);
  assert.equal(mainState('cancelled'), null);
  assert.equal(mainState('skipped'), null);
  assert.equal(mainState(undefined), null);
});

test('reviewState: no model called is blocked, a review or a duplicate is working, the rest say nothing', () => {
  assert.equal(reviewState('budget_refused'), true);
  assert.equal(reviewState('configuration_error'), true);
  assert.equal(reviewState('reviewed'), false);
  assert.equal(reviewState('duplicate'), false);
  for (const o of ['api_error', 'empty_diff', 'disabled', 'skipped', '', undefined]) assert.equal(reviewState(o), null, String(o));
});

test('queueState: backed up on either threshold', () => {
  const now = Date.parse('2026-11-09T12:00:00Z');
  const thresholds = { queued: 40, oldestMinutes: 45 };
  assert.deepEqual(queueState({ queued: 3, oldestCreatedAt: '2026-11-09T11:50:00Z', now, thresholds }), { active: false, queued: 3, waitedMin: 10 });
  assert.equal(queueState({ queued: 40, oldestCreatedAt: '2026-11-09T11:59:00Z', now, thresholds }).active, true);
  assert.equal(queueState({ queued: 2, oldestCreatedAt: '2026-11-09T11:00:00Z', now, thresholds }).active, true);
  assert.deepEqual(queueState({ queued: 0, oldestCreatedAt: null, now, thresholds }), { active: false, queued: 0, waitedMin: 0 });
});

test('failingTests: test names from TAP, de-duplicated, file entries and passes left out, capped', () => {
  const tap = [
    'ok 1 - passes',
    'not ok 2 - D5052 policy is current',
    '  not ok 3 - promotions list today # TODO',
    'not ok 4 - D5052 policy is current',
    'not ok 5 - test/licence_agreement_policies_d5052.test.ts',
  ].join('\n');
  assert.deepEqual(failingTests(tap), { names: ['D5052 policy is current', 'promotions list today'], more: 0 });
  const many = Array.from({ length: 20 }, (_, i) => `not ok ${i + 1} - t${i}`).join('\n');
  assert.deepEqual(failingTests(many, 15).more, 5);
  assert.deepEqual(failingTests(''), { names: [], more: 0 });
});

test('messages: one per transition, recovery for every kind, nothing for a clean future clock', () => {
  for (const kind of Object.keys(ALERT_KINDS)) {
    assert.ok(message(kind, 'open', { sha: 'abcdef1234', queued: 50, waitedMin: 60, outcome: 'budget_refused' }).length > 0, kind);
    assert.match(message(kind, 'close', { issueUrl: 'https://github.com/x/y/issues/1' }), /recovered/);
  }
  assert.match(message('main-red', 'open', { sha: 'abcdef1234567', runUrl: 'https://r' }), /`abcdef12`.*<https:\/\/r\|run>/);
  assert.equal(futureClockMessage({ days: 7, failures: { names: [], more: 0 } }), '');
  assert.match(futureClockMessage({ days: 7, failures: { names: ['a'], more: 2 } }), /3 test\(s\) fail with the clock 7 days ahead[\s\S]*• a[\s\S]*2 more/);
});

// The Date-only mode, with no libfaketime, also when this suite itself runs under the nightly libfaketime job.
test('future-clock.mjs moves Date.now() and new Date() ahead, and leaves new Date(x) alone', () => {
  const code = 'const a=Date.now();const b=new Date().getTime();const c=new Date(0).getTime();console.log(JSON.stringify({a,b,c,real:performance.timeOrigin+performance.now()}))';
  const loader = resolve(root, 'scripts/future-clock.mjs');
  const run = (days) => {
    const r = spawnSync(process.execPath, [`--import=${loader}`, '-e', code], { env: { ...process.env, FUTURE_CLOCK_DAYS: days, LD_PRELOAD: '', FAKETIME: '' }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const day = 86_400_000;
  const shifted = run('7');
  assert.ok(Math.abs(shifted.a - shifted.real - 7 * day) < 60_000, `Date.now() off by ${shifted.a - shifted.real}`);
  assert.ok(Math.abs(shifted.b - shifted.real - 7 * day) < 60_000);
  assert.equal(shifted.c, 0);
  const plain = run('0');
  assert.ok(Math.abs(plain.a - plain.real) < 60_000);
});

test('the workflow wires each alert, and the reviewer alert sits in claude-review.yml', () => {
  const wf = read('.github/workflows/github-alerts.yml');
  assert.match(wf, /cron: '\*\/15 \* \* \* \*'/);
  assert.match(wf, /node scripts\/github-alerts\.mjs main-red/);
  assert.match(wf, /node scripts\/github-alerts\.mjs queue/);
  assert.match(wf, /node scripts\/github-alerts\.mjs future-clock/);
  assert.match(wf, /--import=\$GITHUB_WORKSPACE\/scripts\/future-clock\.mjs/);
  assert.match(wf, /FUTURE_CLOCK_DAYS: '7'/);
  assert.match(wf, /SLACK_GITHUB_WEBHOOK_URL: \$\{\{ secrets\.SLACK_GITHUB_WEBHOOK_URL \}\}/);
  // Every test part comes from the shared generator; the nightly run omits rest.
  assert.match(wf, /part: \$\{\{ fromJSON\(needs\.future-clock-plan\.outputs\.parts\) \}\}/);
  assert.match(wf, /--plan test-timings\.json --without-rest/);

  const review = read('.github/workflows/claude-review.yml');
  assert.match(review, /outcome: \$\{\{ steps\.review\.outputs\.outcome \}\}/);
  assert.match(review, /node scripts\/github-alerts\.mjs review-blocked/);
  // #6363: the serialised alert job starts only when there is an alert to open or close, so
  // pushes to many PRs at once no longer cancel each other's alert job and mark the PRs red.
  const gate = review.split('  alert-needed:\n')[1].split('\n  alert:\n')[0], alert = review.split('\n  alert:\n')[1];
  assert.doesNotMatch(gate, /concurrency:/, 'the gate is outside the group, or it would be cancelled the same way');
  assert.match(gate, /permissions:\n\s+issues: read\n/);
  assert.doesNotMatch(gate, /issues: write|SLACK_GITHUB_WEBHOOK/);
  assert.ok(gate.includes(`"\\[alert\\] the PR reviewer is not reviewing"`), 'the gate looks for the alert by its exact title');
  assert.ok(gate.includes(ALERT_KINDS['review-blocked'].title.replace('[alert]', '\\[alert\\]')), 'and that title is the one the reporter opens');
  assert.match(gate, /else open=unknown; fi/, 'an unreadable issue list counts as needed');
  assert.match(gate, /grep -c [^\n]+ \|\| true\)/, 'and no match is a count of 0, not a failure');
  assert.match(gate, /\*\) needed=true/, 'a blocked or unknown outcome always reaches the reporter');
  assert.match(alert, /needs: \[review, alert-needed\]\n\s+if: \$\{\{ always\(\) && needs\.alert-needed\.outputs\.needed == 'true' \}\}/);
  assert.match(alert, /group: github-health-review-blocked\n\s+cancel-in-progress: false/);
});

test('a trusted reporter fails visibly without changing the watched run', () => {
  const r = spawnSync(process.execPath, [resolve(root, 'scripts/github-alerts.mjs'), 'nonsense'], { env: { ...process.env, GITHUB_TOKEN: '', SLACK_GITHUB_WEBHOOK_URL: '' }, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /::error::github-alerts observation or persistence unavailable/);
});

// #10263: an open queue alert's first line keeps the opening numbers; a "Now:" line under it carries each later read.
test('#10263: a later queue run writes the current count and oldest wait under the opening line of the open alert', async () => {
  const { queueNowLine, withQueueNowLine } = await import('../../scripts/lib/githubAlerts.mjs');
  const t0 = Date.parse('2026-12-07T12:00:00Z');
  const runs = (n, oldestMin, at) => Array.from({ length: n }, (_, i) => ({ id: i + 1, status: 'queued',
    created_at: new Date(at - (i === n - 1 ? oldestMin : 1) * 60_000).toISOString() }));
  const code = `
    const fx = JSON.parse(process.env.Q10263_FIXTURE);
    Date.now = () => fx.at;
    globalThis.fetch = async (url, init = {}) => {
      const u = new URL(String(url));
      if (init.method === 'POST' && u.pathname.endsWith('/issues')) {
        const b = JSON.parse(init.body);
        fx.issue = { number: 10006, title: b.title, state: 'open', body: b.body, labels: (b.labels || []).map(name => ({ name })), user: { login: 'github-actions[bot]' } };
        console.log('ISSUE_BODY ' + JSON.stringify(fx.issue.body));
        return Response.json(fx.issue, { status: 201 });
      }
      if (init.method === 'PATCH') {
        const b = JSON.parse(init.body);
        if (typeof b.body === 'string') { fx.issue.body = b.body; console.log('ISSUE_BODY ' + JSON.stringify(b.body)); }
        if (b.state) fx.issue.state = b.state;
        return Response.json(fx.issue);
      }
      if (u.pathname.endsWith('/actions/runs')) return Response.json({ total_count: fx.runs.length, workflow_runs: fx.runs });
      if (u.pathname.endsWith('/issues')) {
        const all = fx.issue ? [fx.issue] : [];
        return Response.json(Number(u.searchParams.get('page') || 1) > 1 ? [] : all.filter(i => u.searchParams.get('state') === 'all' || i.state === u.searchParams.get('state')));
      }
      return Response.json({});
    };
    process.on('exit', () => console.log('FINAL ' + JSON.stringify(fx.issue)));`;
  const run = (fixture) => spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(code), 'scripts/github-alerts.mjs', 'queue'], {
    encoding: 'utf8', cwd: root,
    env: { ...process.env, GITHUB_REPOSITORY: 'AxalNetwork/StudioOS', GITHUB_TOKEN: 'fixture', SLACK_GITHUB_WEBHOOK_URL: '', QUEUE_ALERT_IGNORE_BEFORE: '', Q10263_FIXTURE: JSON.stringify(fixture) },
  });
  const final = (r) => JSON.parse(r.stdout.split('\n').find(l => l.startsWith('FINAL ')).slice(6));

  const opened = run({ at: t0, runs: runs(80, 242, t0), issue: null });
  const issue = final(opened);
  assert.ok(issue, opened.stderr);
  assert.match(issue.body.split('\n')[0], /80 runs queued, the oldest waiting 242 min/);

  const t1 = t0 + 6 * 24 * 60 * 60_000;
  const later = final(run({ at: t1, runs: runs(1, 400, t1), issue }));
  assert.equal(later.state, 'open', '400 min still holds the alert open');
  const lines = later.body.split('\n');
  assert.match(lines[0], /80 runs queued, the oldest waiting 242 min/, 'the opening line is kept');
  assert.equal(lines[1], 'Now: 1 queued run(s), the oldest waiting 400 min (read 2026-12-13T12:00Z).');
  assert.match(later.body, /<!-- studioos-health:v1/, 'the health marker is kept');
  assert.match(later.body, /no branch updates, no bulk re-runs, no ports of a main fix/, 'the restrictions text is unchanged');

  const again = final(run({ at: t1 + 60 * 60_000, runs: runs(3, 460, t1 + 60 * 60_000), issue: later }));
  assert.equal((again.body.match(/^Now: /gm) || []).length, 1, 'the line is replaced, not repeated');
  assert.match(again.body, /^Now: 3 queued run\(s\), the oldest waiting 460 min \(read 2026-12-13T13:00Z\)\.$/m);

  assert.equal(queueNowLine({ queued: 0, waitedMin: 0, readAt: t1 }), 'Now: 0 queued run(s) (read 2026-12-13T12:00Z).');
  assert.equal(queueNowLine({ queued: null, waitedMin: 5, readAt: t1 }), '', 'an unread count writes no line');
  assert.equal(withQueueNowLine('Opened.\nNow: 9 queued run(s) (read x).\nrest', { queued: 2, waitedMin: 7, readAt: NaN }), 'Opened.\nrest', 'an unreadable time drops a stale line, never keeps it');
});
