/**
 * D10206 (#10206): every verdict of the exact-release check, over a fixture commit graph; which URLs may carry the
 * release token; and which publish the schedule expects, over fixture Actions answers. No network and no clock.
 *   node --test scripts/lib/releaseIdentity.test.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { expectedRelease } from '../production-expected-sha.mjs';
import { PRODUCTION_ORIGINS, gapNote, mayCarryReleaseToken, releaseVerdict, shaList, wasRolledBack } from './releaseIdentity.mjs';

const [APEX, APP] = PRODUCTION_ORIGINS;
const sha = (c) => c.repeat(40);
// old ── shipped ── newer ── tip      (main)
//            └───── side              (never merged)
const [OLD, SHIPPED, NEWER, TIP, SIDE, UNKNOWN] = ['a', 'b', 'c', 'd', 'e', 'f'].map(sha);
const PARENTS = { [OLD]: [], [SHIPPED]: [OLD], [NEWER]: [SHIPPED], [TIP]: [NEWER], [SIDE]: [SHIPPED] };
function isAncestor(a, d) {
  if (!PARENTS[a] || !PARENTS[d]) return null;
  return a === d || PARENTS[d].some((p) => isAncestor(a, p));
}
const both = (s, t = s) => [{ host: APEX, sha: s }, { host: APP, sha: t }];
const judge = (o) => releaseVerdict({ mode: 'release', expected: SHIPPED, served: both(SHIPPED), mainTip: TIP, isAncestor, ...o });
const kind = (o) => { const v = judge(o); return [v.kind, v.ok]; };

for (const mode of ['release', 'monitor']) {
  test(`${mode}: the expected commit on both hosts passes, with no warning`, () => {
    const v = judge({ mode });
    assert.deepEqual([v.ok, v.kind, v.sha, v.reason, v.warning, v.note], [true, 'matching', SHIPPED, null, null, null]);
    assert.deepEqual(kind({ mode, expected: `  ${SHIPPED.toUpperCase()}\n` }), ['matching', true], 'case and space do not matter');
  });

  test(`${mode}: an older commit is stale and fails`, () => {
    const v = judge({ mode, served: both(OLD) });
    assert.deepEqual([v.ok, v.kind, v.setup], [false, 'stale', false]);
    assert.match(v.reason, /both hosts serve aaaaaaaaaaaa, not the expected bbbbbbbbbbbb: it is an older commit/);
  });

  test(`${mode}: hosts that disagree fail, even when one of them is right`, () => {
    for (const served of [both(SHIPPED, OLD), both(OLD, SHIPPED), both(SHIPPED, NEWER)]) {
      const v = judge({ mode, served });
      assert.deepEqual([v.ok, v.kind], [false, 'split']);
      assert.match(v.reason, /https:\/\/axal\.vc [a-f]{12}, https:\/\/app\.axal\.vc [a-f]{12}$/);
    }
  });

  test(`${mode}: a newer release that main contains passes with a warning`, () => {
    for (const s of [NEWER, TIP]) {
      const v = judge({ mode, served: both(s) });
      assert.deepEqual([v.ok, v.kind, v.sha], [true, 'superseded', s]);
      assert.match(v.warning, /a newer release that main contains has replaced it/);
    }
  });

  test(`${mode}: a newer commit main does not contain, or with main's tip unknown, is unverified and fails`, () => {
    assert.deepEqual(kind({ mode, served: both(SIDE) }), ['unverified', false]);
    assert.match(judge({ mode, served: both(SIDE) }).reason, /main does not contain it/);
    for (const mainTip of [null, '', 'main', undefined]) {
      const v = judge({ mode, served: both(NEWER), mainTip });
      assert.deepEqual([v.ok, v.kind], [false, 'unverified'], String(mainTip));
      assert.match(v.reason, /main's tip is not known/);
    }
  });

  test(`${mode}: a commit the graph does not know is unverified, never superseded`, () => {
    assert.deepEqual(kind({ mode, served: both(UNKNOWN) }), ['unverified', false]);
    assert.deepEqual(kind({ mode, served: both(NEWER), isAncestor: undefined }), ['unverified', false], 'no graph at all');
    // The served commit is on main, but git does not know the expected one: main alone does not make it newer.
    assert.deepEqual(kind({ mode, served: both(NEWER), expected: UNKNOWN }), ['unverified', false]);
    // Unrelated histories: git answers, and neither contains the other.
    assert.deepEqual(kind({ mode, served: both(SIDE), expected: NEWER }), ['unverified', false]);
  });

  test(`${mode}: no expected commit fails whatever the hosts serve, as this run's own fault`, () => {
    for (const expected of [undefined, null, '', '   ', 'main', SHIPPED.slice(0, 12), `${SHIPPED}0`]) {
      const v = judge({ mode, expected });
      assert.deepEqual([v.ok, v.kind, v.setup], [false, 'no_expectation', true], String(expected));
    }
  });

  test(`${mode}: a host that names no commit fails, and the reason says which`, () => {
    for (const none of [null, undefined, '', 'abc']) {
      const v = judge({ mode, served: [{ host: APEX, sha: SHIPPED }, { host: APP, sha: none, reason: 'HTTP 503 (expected 200)' }] });
      assert.deepEqual([v.ok, v.kind], [false, 'unreadable_host']);
      assert.match(v.reason, /^https:\/\/app\.axal\.vc named no commit: HTTP 503/);
    }
  });

  test(`${mode}: one production host alone cannot pass, nor can a look-alike stand in for the other`, () => {
    for (const served of [[], null, [{ host: APEX, sha: SHIPPED }], [{ host: APEX, sha: SHIPPED }, { host: 'https://app.axal.vc.example.test', sha: SHIPPED }]]) {
      assert.deepEqual(kind({ mode, served }), ['host_missing', false]);
    }
    assert.deepEqual(kind({ mode, served: [{ host: `${APEX}/`, sha: SHIPPED }, { host: APP, sha: SHIPPED }] }), ['matching', true], 'a trailing slash is the same host');
  });
}

test('rolled back: the deploy smoke fails, and the schedule passes with a note', () => {
  // The deploy expected the commit that was then taken off; production is back on the older one.
  assert.deepEqual(kind({ served: both(OLD), rolledBack: SHIPPED }), ['rolled_back', false]);
  // The schedule expects the release that is still published, and says what was undone after it.
  const v = judge({ mode: 'monitor', rolledBack: NEWER });
  assert.deepEqual([v.ok, v.kind], [true, 'rolled_back']);
  assert.match(v.note, /cccccccccccc was published later and rolled back/);
});

test('a commit that was rolled back and is live again fails the schedule: it is not a newer release', () => {
  const v = judge({ mode: 'monitor', served: both(NEWER), rolledBack: NEWER });
  assert.deepEqual([v.ok, v.kind], [false, 'unverified']);
  assert.match(v.reason, /rolled back and is live again/);
});

test('a malformed list of rolled-back commits fails instead of being ignored', () => {
  assert.equal(shaList('not-a-sha'), null);
  assert.deepEqual(shaList(` ${OLD}  ${NEWER.toUpperCase()} `), [OLD, NEWER]);
  assert.deepEqual(shaList(undefined), []);
  assert.deepEqual(kind({ mode: 'monitor', rolledBack: `${OLD} oops` }), ['no_expectation', false]);
});

test('an unknown mode fails, even with everything else right', () => {
  for (const mode of ['', 'Release', 'monitoring', 'off', undefined, null]) {
    const v = judge({ mode });
    assert.deepEqual([v.ok, v.kind, v.setup], [false, 'unknown_mode', true], String(mode));
  }
});

test('the gap to main is noted, zero is silent, and an unread one says so', () => {
  const pass = judge({ mode: 'monitor' });
  assert.equal(gapNote(pass, 7), 'main is 7 commit(s) ahead of production');
  assert.equal(gapNote(pass, 0), null);
  assert.equal(gapNote(pass, NaN), 'how far main is ahead of production could not be read');
  assert.equal(gapNote(judge({ served: both(OLD) }), 7), null, 'a failed verdict carries no reassurance');
});

test('the release token goes to the two production origins and nowhere else', () => {
  for (const url of ['https://axal.vc/api/health-detail', 'https://app.axal.vc/api/health-detail', 'https://axal.vc:443/x', 'HTTPS://AXAL.VC/x']) {
    assert.equal(mayCarryReleaseToken(url), true, url);
  }
  for (const url of [
    'http://axal.vc/x', 'http://app.axal.vc/x', 'https://axal.vc:8443/x', 'https://axal.vc.example.test/x', 'https://example.test/axal.vc',
    'https://axal.vc@example.test/x', 'https://axal.vc:x@example.test/x', 'https://user@axal.vc/x', 'https://user:pw@axal.vc/x', 'https://:pw@axal.vc/x',
    'https://preview.axal.vc/x', 'https://notaxal.vc/x', 'https://axal.vc./x', 'https://ахal.vc/x', '//axal.vc/x', 'axal.vc', '', null, undefined,
  ]) assert.equal(mayCarryReleaseToken(url), false, String(url));
});

// ── the schedule's expectation ─────────────────────────────────────────────

const DEPLOY = 'build and deploy studioos Worker';
const run = (id, head_sha, hour, extra = {}) => ({ id, head_sha, head_branch: 'main', created_at: `2026-12-20T${hour}:00:00Z`, ...extra });
const job = (hour, conclusion = 'success', extra = {}) => ({ name: DEPLOY, status: 'completed', conclusion, run_attempt: 1, ...extra,
  steps: [{ name: 'Deploy to Cloudflare Worker', status: 'completed', conclusion, completed_at: `2026-12-20T${hour}:30:00Z` }] });
const listing = (key, rows, total = rows.length) => ({ total_count: total, [key]: rows });

/** Fixture answers by path; an Error is thrown, and any path not named fails the test. */
function api({ runs, jobs = {}, markers = {} }) {
  const asked = [];
  const answer = (v) => { if (v instanceof Error) throw v; return v; };
  return { asked, get: async (path) => {
    asked.push(path);
    const p = /^\/actions\/workflows\/cloudflare-worker-deploy\.yml\/runs\?branch=main&per_page=100&page=(\d)$/.exec(path);
    if (p) return answer(runs instanceof Error ? runs : { workflow_runs: runs?.slice((p[1] - 1) * 100, p[1] * 100) });
    const j = /^\/actions\/runs\/(\d+)\/jobs\?filter=all&per_page=100$/.exec(path);
    if (j && jobs[j[1]]) return answer(Array.isArray(jobs[j[1]]) ? listing('jobs', jobs[j[1]]) : jobs[j[1]]);
    const m = /^\/actions\/artifacts\?name=release-rolled-back-([0-9a-f]{40})&per_page=100$/.exec(path);
    if (m) return answer(Array.isArray(markers[m[1]] ?? []) ? listing('artifacts', markers[m[1]] ?? []) : markers[m[1]]);
    throw new Error(`unexpected request ${path}`);
  } };
}

test('expected release: the newest run that published, not the newest run and not main\'s tip', async () => {
  const f = api({ runs: [run(1, OLD, '01'), run(3, NEWER, '03'), run(4, TIP, '04'), run(2, SHIPPED, '02')],
    jobs: { 4: [job('04', 'failure')], 3: [{ name: DEPLOY, status: 'completed', conclusion: 'skipped', steps: [] }], 2: [job('02')], 1: [job('01')] } });
  assert.deepEqual(await expectedRelease(f.get), { sha: SHIPPED, rolledBack: [] });
  assert.ok(!f.asked.some((p) => p.includes('/runs/1/')), 'it stops at its answer');
});

test('expected release: a publish that was rolled back is passed over and reported', async () => {
  const f = api({ runs: [run(3, NEWER, '03'), run(2, SHIPPED, '02')], jobs: { 3: [job('03')], 2: [job('02')] },
    markers: { [NEWER]: [{ created_at: '2026-12-20T03:45:00Z' }] } });
  assert.deepEqual(await expectedRelease(f.get), { sha: SHIPPED, rolledBack: [NEWER] });
});

test('expected release: a commit published again after its rollback is the release', async () => {
  const f = api({ runs: [run(4, NEWER, '04'), run(3, NEWER, '03'), run(2, SHIPPED, '02')], jobs: { 4: [job('04')], 3: [job('03')], 2: [job('02')] },
    markers: { [NEWER]: [{ created_at: '2026-12-20T03:45:00Z' }] } });
  assert.deepEqual(await expectedRelease(f.get), { sha: NEWER, rolledBack: [] });
});

test('expected release: it looks past a page of runs that published nothing, and stops after the third', async () => {
  const idle = (count) => Array.from({ length: count }, (_, i) => run(1000 + i, TIP, '05'));
  const jobs = { 2: [job('02')], ...Object.fromEntries(idle(300).map((r) => [r.id, [job('05', 'cancelled')]])) };
  assert.deepEqual(await expectedRelease(api({ runs: [...idle(150), run(2, SHIPPED, '02')], jobs }).get), { sha: SHIPPED, rolledBack: [] });
  await assert.rejects(expectedRelease(api({ runs: [...idle(300), run(2, SHIPPED, '02')], jobs }).get), /none of the newest 300 deploy runs/);
});

test('expected release: anything unread throws, and an older release is never offered in its place', async () => {
  const runs = [run(3, NEWER, '03'), run(2, SHIPPED, '02')];
  const jobs = { 3: [job('03')], 2: [job('02')] };
  const cases = {
    'the runs listing fails': { runs: new Error('HTTP 500'), jobs },
    'the runs listing has no rows key': { runs: undefined, jobs },
    'the newer run\'s jobs fail': { runs, jobs: { ...jobs, 3: new Error('HTTP 502') } },
    'the newer run\'s jobs are cut short': { runs, jobs: { ...jobs, 3: listing('jobs', [job('03', 'failure')], 2) } },
    'the markers fail': { runs, jobs, markers: { [NEWER]: new Error('HTTP 502') } },
    'the markers are cut short': { runs, jobs, markers: { [NEWER]: listing('artifacts', [], 1) } },
    'a marker has no time': { runs, jobs, markers: { [NEWER]: [{}] } },
    'the release names no commit': { runs: [run(3, null, '03'), runs[1]], jobs },
    'nothing was published': { runs, jobs: { 3: [job('03', 'failure')], 2: [job('02', 'cancelled')] } },
    'every publish was rolled back': { runs: [runs[0]], jobs, markers: { [NEWER]: [{ created_at: '2026-12-20T03:45:00Z' }] } },
    'no runs at all': { runs: [], jobs },
  };
  for (const [label, spec] of Object.entries(cases)) await assert.rejects(expectedRelease(api(spec).get), Error, label);
});

test('rolled back means marked after the publish; no marker is not rolled back, and an unread one is neither', () => {
  const publishedAt = '2026-12-20T03:30:00Z';
  assert.equal(wasRolledBack({ markers: [], publishedAt }), false);
  assert.equal(wasRolledBack({ markers: [{ created_at: '2026-12-20T03:31:00Z' }], publishedAt }), true);
  assert.equal(wasRolledBack({ markers: [{ created_at: '2026-12-20T03:29:00Z' }], publishedAt }), false);
  assert.equal(wasRolledBack({ markers: [{ created_at: '2026-12-20T03:31:00Z' }], publishedAt: null }), null);
  assert.equal(wasRolledBack({ markers: null, publishedAt }), null);
});
