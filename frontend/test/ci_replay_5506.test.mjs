/**
 * D5506 part 2 (#5506): the merge-queue replay. One real expired candidate, a synthetic cohort, the
 * like-for-like checks, D8961's gates, and the collector against a fake API.
 *
 *   node --test frontend/test/ci_replay_5506.test.mjs
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { collect, main } from '../../scripts/ci-replay.mjs';
import { QUEUE_WORKFLOWS } from '../../scripts/lib/ciScorecard.mjs';
import { compare, gates, matching, renderCohort, renderComparison, replay, slimRun } from '../../scripts/lib/ciReplay.mjs';
import { REQUIRED } from '../../scripts/lib/requiredChecks.mjs';

const real = () => JSON.parse(readFileSync(new URL('../../scripts/lib/fixtures/queue_expiry_10521.json', import.meta.url), 'utf8'));
const BASE = Date.parse('2026-12-08T08:00:00Z');
const at = (min, base = BASE) => new Date(base + min * 60_000).toISOString();
const SHA = c => String(c).padStart(40, '0');

/** One candidate: every required job, created at `t`, started after `wait`, done after `took`. */
function candidate(pr, sha, t, { wait = 1, took = 10, conclusion = 'success', base = BASE } = {}) {
  return QUEUE_WORKFLOWS.map((path, i) => ({
    id: Number(sha) * 10 + i, run_attempt: 1, event: 'merge_group', path, head_sha: SHA(sha), head_branch: `gh-readonly-queue/main/pr-${pr}-${SHA(0)}`,
    status: 'completed', conclusion, created_at: at(t, base), updated_at: at(t + wait + took, base),
    jobs: Object.entries(REQUIRED).filter(([, file]) => path.endsWith(`/${file}`)).map(([name]) => ({ name, status: 'completed', conclusion,
      created_at: at(t, base), started_at: at(t + wait, base), completed_at: at(t + wait + took, base) })),
  }));
}
const landedPr = (number, sha, start, end, base = BASE) => ({ number, mergedAt: at(end, base), mergeCommit: SHA(sha),
  allEntries: [{ start: at(start, base), end: at(end, base), endEvent: 'merged', reason: null }] });

/** `count` PRs, one landed candidate each, over a day from `base`. */
function day({ base = BASE, count = 30, wait = 1, prWait = 10 } = {}) {
  const ids = Array.from({ length: count }, (_, i) => i + 1);
  return { schema: 1, window: { start: at(0, base), end: at(1440, base) }, observedAt: at(2880, base), settings: { entries: 4, deadlineMinutes: 180, source: 'test' },
    coverage: { incompleteListings: [], unreadJobs: 0, unreadTimelines: 0 },
    runs: ids.flatMap(i => candidate(i, i, i * 20, { wait, base })), prs: ids.map(i => landedPr(i, i, i * 20 - 1, i * 20 + 30, base)),
    prRuns: [{ created_at: at(5, base), jobs: [{ name: 'suite', conclusion: 'success', created_at: at(5, base), started_at: at(5 + prWait, base), completed_at: at(60, base) }] }] };
}
const NEXT = BASE + 7 * 86_400_000;

test('the real #10521 candidate reads as one confirmed expiry of a healthy candidate', () => {
  const c = replay(real());
  assert.equal(c.candidates, 1);
  assert.equal(c.outcomes['deadline-expired'], 1);
  assert.equal(c.expired, 1);
  assert.equal(c.possiblyExpired, 0);
  assert.equal(c.landed, 0, 'it merged later, at another commit');
  assert.equal(c.healthyLate, 1, 'every required check passed, after the deadline');
  assert.ok(c.healthyLatency.p50.value > 180 && c.healthyLatency.p50.value < 184);
  assert.equal(c.repeated.share, 1, 'none of its minutes were kept');
  assert.equal(replay(real(), { deadline: 240 }).healthyLate, 0, 'a given deadline replaces the recorded one');
  assert.throws(() => replay({ ...real(), schema: 2 }), /schema 2/);
});

test('part 3: the start wait and the last required check are read from a runner id, saved or implied', async () => {
  // The real snapshot was saved before the id was kept: a start time there means a runner.
  const c = replay(real());
  assert.equal(c.startWait.p50.n, 1);
  assert.equal(c.lastRequiredWait.p50.n, 1);
  assert.equal(c.lastRequiredRuntime.p50.n, 1);
  // A collected window keeps the id, so a saved copy reads the same.
  const s = JSON.parse(JSON.stringify(await collect({ get: fakeApi().get, ...span, prSample: 0 })));
  assert.ok(s.runs.flatMap(r => r.jobs).every(j => j.runner_id === 1));
  const collected = replay(s);
  assert.deepEqual([collected.startWait.p50.value, collected.lastRequiredWait.p50.value, collected.lastRequiredRuntime.p50.value], [1, 1, 10]);
  // No runner, no timing: neither form is counted.
  for (const row of [{ started_at: null }, { started_at: at(21), runner_id: null }]) {
    const none = day({ count: 1 });
    for (const j of none.runs.flatMap(r => r.jobs)) Object.assign(j, row);
    assert.deepEqual([replay(none).startWait.p50.n, replay(none).lastRequiredWait.p50.n], [0, 0]);
  }
  const slim = extra => slimRun({ id: 1 }, [{ name: 'a', started_at: at(1), ...extra }])[0].jobs[0];
  assert.deepEqual([slim({ runner_id: 7 }).runner_id, slim({ runner_id: 0 }).runner_id, slim({}).runner_id], [7, null, null]);
});

test('an unread failure cannot hide an expiry: missing evidence at the deadline is possible, not zero', () => {
  const s = real();
  s.runs = s.runs.map(({ jobs, ...r }) => (r.path.endsWith('/ci.yml') ? r : { ...r, jobs }));
  const c = replay(s);
  assert.deepEqual([c.expired, c.possiblyExpired], [0, 1]);
  assert.equal(gates(c, c)[1].held, null);
  const blind = replay({ ...s, settings: {} });
  assert.deepEqual([blind.expired, blind.possiblyExpired, blind.healthyLate], [null, null, null]);
  assert.equal(gates(blind, blind)[1].held, null);
});

test('a cohort is the candidates requested in the window, with their own minutes', () => {
  const s = day({ count: 3 });
  const c = replay(s);
  assert.deepEqual([c.candidates, c.landed, c.unsettled], [3, 3, 0]);
  assert.equal(c.landedPerHour, 3 / 24);
  assert.equal(c.entriesPerHour, 3 / 24);
  const jobs = Object.keys(REQUIRED).length;
  assert.equal(c.runnerMinutes, 3 * jobs * 10);
  assert.equal(c.minutesPerLanded, jobs * 10);
  assert.equal(c.landedPerRunnerHour, 60 / (jobs * 10));
  assert.equal(c.requiredLatency.p95.value, 11);
  assert.equal(c.queueToMerge.p95.value, 31);
  // The start is inside and the end is not: candidates sit at 20, 40 and 60 minutes.
  const cut = replay(s, { start: at(20), end: at(60) });
  assert.deepEqual([cut.candidates, cut.runnerMinutes, cut.window.hours], [2, 2 * jobs * 10, 40 / 60]);
  assert.throws(() => replay(s, { end: at(1441) }), /outside the snapshot/);
  assert.throws(() => replay(s, { start: at(60), end: at(60) }), /start before its end/);
});

test('a candidate still in the queue, or with no entry, is unsettled', () => {
  const s = day({ count: 2 });
  Object.assign(s.prs[0], { mergedAt: null, mergeCommit: null });
  s.prs[0].allEntries[0].end = null;
  assert.equal(replay(s).unsettled, 1);
  s.prs.shift();
  assert.equal(replay(s).unsettled, 1);
});

test('slimRun: newest execution per job, older ones apart, copies once, no runner means no start', () => {
  const j = (name, attempt, start, extra = {}) => ({ name, run_attempt: attempt, runner_id: 7, status: 'completed', conclusion: 'success', created_at: at(0), started_at: at(start), completed_at: at(start + 5), ...extra });
  const [now, prior, ...rest] = slimRun({ id: 1, run_attempt: 2, actor: { login: 'x' } },
    [j('a', 1, 1, { conclusion: 'failure' }), j('b', 1, 1), j('a', 2, 20), j('b', 2, 1), j('c', 2, 1, { runner_id: 0 })]);
  assert.deepEqual(rest, []);
  assert.deepEqual(now.jobs.map(x => [x.name, x.started_at]), [['a', at(20)], ['b', at(1)], ['c', null]]);
  assert.deepEqual(prior.jobs.map(x => [x.name, x.conclusion]), [['a', 'failure']]);
  assert.equal(prior.priorAttempt, true);
  assert.equal(now.priorAttempt, undefined);
  assert.ok(!JSON.stringify(now).includes('login'));
});

test('like for like: each difference is named, and any one stops the verdict', () => {
  const before = replay(day());
  const after = replay(day({ base: NEXT }));
  assert.deepEqual(matching(before, after).filter(m => !m.ok), []);
  const only = (b, a, name) => {
    const bad = matching(b, a).filter(m => !m.ok).map(m => m.name);
    assert.deepEqual(bad, [name]);
    assert.equal(compare(b, a).verdict, 'not like for like');
  };
  only(before, { ...after, problems: ['x'] }, 'Complete evidence');
  only({ ...before, unsettled: 1 }, after, 'Every candidate settled');
  only(before, { ...after, landed: 29 }, 'At least 30 landed each');
  only(before, before, 'Windows do not overlap');
  only(before, replay(day({ base: NEXT + 3_600_000 })), 'Same length and UTC start time');
  only(before, replay(day({ base: BASE + 4 * 86_400_000 })), 'Both weekday or both weekend starts');
  only(before, { ...after, entriesPerHour: before.entriesPerHour * 1.26 }, 'Queue entries per hour within 25%');
  only({ ...before, entriesPerHour: 0 }, after, 'Queue entries per hour within 25%');
  const bare = day();
  delete bare.coverage;
  assert.equal(replay(bare).problems.length, 1, 'a snapshot that records no coverage is not complete');
});

test('the D8961 gates: held, failed and unreadable', () => {
  const before = replay(day());
  const after = replay(day({ base: NEXT, count: 36, prWait: 11 }));
  assert.deepEqual(gates(before, after).map(g => g.held), [true, true, true, true], '11 is exactly 10% worse than 10');
  assert.equal(compare(before, after).verdict, 'all four gates held');
  assert.equal(gates(before, before)[0].held, false, 'an equal rate has not risen');
  assert.equal(gates(before, { ...after, expired: 1 })[1].held, false);
  assert.equal(gates(before, replay(day({ base: NEXT, wait: 3 })))[2].held, false, '3 minutes is not under 3');
  assert.equal(gates(before, replay(day({ base: NEXT, prWait: 12 })))[3].held, false);
  assert.equal(gates(before, { ...after, prWait: replay({ ...day(), prRuns: [] }).prWait })[3].held, null);
  assert.equal(compare(before, { ...after, expired: 1 }).verdict, 'a gate failed');
  assert.equal(compare(before, { ...after, possiblyExpired: 1 }).verdict, 'a gate could not be read');
});

/** A GitHub that serves one candidate of PR 5, and fails any path matching `broken`. */
function fakeApi({ broken = /^$/, total = null } = {}) {
  const paths = [];
  const runs = candidate(5, 5, 30);
  return { paths, get: async path => {
    paths.push(path);
    if (broken.test(path)) throw new Error('GitHub API returned HTTP 502');
    const file = /^actions\/workflows\/([^/]+)\/runs\?event=(\w+)/.exec(path);
    if (file) {
      const rows = file[2] === 'merge_group' ? runs.filter(r => r.path.endsWith(`/${file[1]}`)).map(({ jobs: _, ...r }) => r) : [{ id: 999, event: 'pull_request', created_at: at(5) }];
      return { workflow_runs: rows, total_count: total ?? rows.length };
    }
    const id = Number(/^actions\/runs\/(\d+)\/jobs\?filter=all/.exec(path)?.[1]);
    if (id) { const jobs = (runs.find(r => r.id === id)?.jobs || []).map(j => ({ ...j, runner_id: 1 })); return { jobs, total_count: jobs.length }; }
    if (path.startsWith('issues/5/timeline')) return [{ event: 'added_to_merge_queue', created_at: at(29) }, { event: 'merged', created_at: at(60), commit_id: SHA(5) }];
    if (path === 'rules/branches/main') return [{ type: 'merge_queue', parameters: { max_entries_to_build: 4, check_response_timeout_minutes: 180 } }];
    throw new Error(`unexpected path ${path}`);
  } };
}
const span = { start: at(0), end: at(1440), now: BASE + 2 * 86_400_000 };

test('collect: a saved window replays, and past settings are never read from the live ruleset', async () => {
  const api = fakeApi();
  const s = await collect({ get: api.get, ...span });
  assert.deepEqual(s.settings, { entries: 4, deadlineMinutes: 180, source: 'live when collected' });
  const c = replay(JSON.parse(JSON.stringify(s)));
  assert.deepEqual([c.candidates, c.landed, c.problems, c.prRuns], [1, 1, [], 1]);
  const given = fakeApi();
  const old = await collect({ get: given.get, ...span, entries: 10, prSample: 0 });
  assert.deepEqual(old.settings, { entries: 10, deadlineMinutes: null, source: 'given by the operator' });
  assert.ok(!given.paths.some(p => p.startsWith('rules/') || p.includes('event=pull_request')));
  await assert.rejects(collect({ get: api.get, ...span, now: BASE }), /in the future/);
});

test('collect: what could not be read becomes a named gap', async () => {
  const problems = async options => replay(await collect({ get: fakeApi(options).get, ...span, prSample: 0 })).problems;
  assert.deepEqual(await problems({ broken: /\/jobs/ }), [`${QUEUE_WORKFLOWS.length} runs' jobs unread`]);
  assert.deepEqual(await problems({ broken: /timeline/ }), ['1 PR timelines unread']);
  assert.equal((await problems({ total: 1001 })).length, QUEUE_WORKFLOWS.length, 'fewer rows than GitHub counted');
});

test('CLI: report and compare read saved files, and bad input is refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-replay-'));
  try {
    const [a, b] = ['a', 'b'].map(n => join(dir, `${n}.json`));
    writeFileSync(a, JSON.stringify(day()));
    writeFileSync(b, JSON.stringify(day({ base: NEXT, count: 36 })));
    assert.equal(await main(['report', a], {}), renderCohort(replay(day())));
    assert.match(await main(['compare', a, b], {}), /Result: all four gates held\.\*\* This is evidence for the owner's decision, not a decision/);
    assert.equal(JSON.parse(await main(['compare', a, b, '--json'], {})).verdict, 'all four gates held');
    for (const argv of [['compare', a], ['report', a, '--deadline', '0'], ['report', a, '--start', 'x'], ['report', a, '--nope', '1'],
      ['compare', a, b, '--deadline', '90'], ['collect', '--start', at(0), '--end', at(1), '--out', b], []]) await assert.rejects(main(argv, {}));
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const text = renderComparison(replay(real()), replay(real()));
  assert.ok(!/undefined|NaN/.test(text), text);
});
