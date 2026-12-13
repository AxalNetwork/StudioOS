// The lifecycle report's event scope: one issue per relevant event, none for an irrelevant comment,
// the full sweep on the schedule. GitHub is a recorded fake; every issue, PR and comment is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { report, useTransportForTests } from '../coordinator.mjs';
import { STATUS_BLOCK, claimEvidence, reportScope } from './coordinator.mjs';
import { parse } from 'yaml';

const SINCE = '2026-01-10T00:00:00Z';
const MAIN = 'a'.repeat(40);
const TARGET = 501;
const issue = (number, extra = {}) => ({
  number, title: `Synthetic task ${number}`, state: 'open', state_reason: null, body: '', labels: [{ name: 'task' }, { name: 'state:ready' }],
  assignees: [], milestone: null, locked: false, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', ...extra,
});
const pull = (number, body, extra = {}) => ({
  number, body, state: 'open', draft: false, html_url: `https://github.com/AxalNetwork/StudioOS/pull/${number}`,
  base: { ref: 'main', repo: { full_name: 'AxalNetwork/StudioOS' } }, head: { sha: 'b'.repeat(40) },
  merged_at: null, merge_commit_sha: null, updated_at: '2026-01-11T00:00:00Z', ...extra,
});

// 230 open issues (three pages), one open PR that closes the target, a dependency that closed,
// a fresh issue on the last page, and 120 repository comments since the window opened (two pages).
function fakeGitHub({ openIssues = 230 } = {}) {
  const open = Array.from({ length: openIssues }, (_, i) => issue(500 + i));
  open[TARGET - 500] = issue(TARGET, { body: 'Depends on #499', labels: [{ name: 'task' }, { name: 'state:ready' }] });
  open[open.length - 1] = issue(500 + openIssues - 1, { created_at: '2026-01-11T00:00:00Z', updated_at: '2026-01-11T00:00:00Z' });
  const pr = pull(900, `Closes #${TARGET}`);
  const openList = [...open, { ...pr, pull_request: {} }];
  const comments = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, issue_url: `https://api.github.com/repos/AxalNetwork/StudioOS/issues/${500 + (i % 50)}`, body: 'synthetic note', created_at: '2026-01-11T00:00:00Z' }));
  const requests = [];
  const page = (rows, path) => {
    const p = Number(/[?&]page=(\d+)/.exec(path)?.[1] || 1);
    return rows.slice((p - 1) * 100, p * 100);
  };
  const transport = (method, path) => {
    assert.equal(method, 'GET', 'the report never writes');
    requests.push(path);
    const route = path.split('?')[0];
    if (route === '/commits/main') return { sha: MAIN };
    if (path.startsWith('/issues?state=open')) return page(openList, path);
    if (path.startsWith('/issues?state=closed')) return page([issue(499, { state: 'closed', closed_at: '2026-01-11T00:00:00Z' })], path);
    if (path.startsWith('/issues/comments?')) return page(comments, path);
    if (path.startsWith('/pulls?state=closed')) return [];
    if (path.startsWith('/pulls?state=open')) return page([pr], path);
    if (route === '/pulls/900') return pr;
    if (/^\/git\/ref\/heads\/claim\/\d+$/.test(route)) throw Object.assign(new Error('404'), { status: 404 });
    let m;
    // No timeline cross-reference: the PR is found only by its body among the open PRs, on either path.
    if (/^\/issues\/\d+\/(comments|timeline)$/.test(route)) return [];
    if ((m = /^\/issues\/(\d+)$/.exec(route))) {
      const n = Number(m[1]);
      if (n === 499) return issue(499, { state: 'closed' });
      const found = open.find(row => row.number === n);
      if (found) return found;
      throw Object.assign(new Error('404'), { status: 404 });
    }
    throw new Error(`unexpected request ${path}`);
  };
  return { transport, requests };
}

function run(event, selected = []) {
  const gh = fakeGitHub();
  const out = mkdtempSync(join(tmpdir(), 'coordinator-report-'));
  const log = console.log;
  console.log = () => {};
  useTransportForTests(gh.transport);
  try {
    report(out, SINCE, event, selected);
    let written = null;
    try { written = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')); } catch { /* nothing written */ }
    return { report: written, requests: gh.requests };
  } finally {
    useTransportForTests(null);
    console.log = log;
    rmSync(out, { recursive: true, force: true });
  }
}

const statusComment = { id: 77, body: 'Taking this.\n\n```text\nSTATUS\ntask: #501\n```', user: { login: 'synthetic-member' }, author_association: 'MEMBER' };
const plainComment = { id: 78, body: 'Thanks, looks right to me.', user: { login: 'synthetic-member' }, author_association: 'MEMBER' };
const onIssue = (comment, extra = {}) => ({ action: 'created', issue: issue(TARGET), comment, ...extra });

test('scope: a plain comment is skipped, a STATUS comment or an edit reads one issue, a close reads its dependents, the schedule sweeps', () => {
  assert.deepEqual(reportScope({}), { mode: 'sweep' });
  assert.equal(reportScope(onIssue(plainComment)).mode, 'skip');
  assert.deepEqual(reportScope(onIssue(statusComment)), { mode: 'issue', number: TARGET });
  // An edit that removes a STATUS block still changes the claim evidence.
  assert.equal(reportScope(onIssue(plainComment, { action: 'edited', changes: { body: { from: statusComment.body } } })).mode, 'issue');
  assert.deepEqual(reportScope({ action: 'edited', issue: issue(TARGET) }), { mode: 'issue', number: TARGET });
  for (const action of ['closed', 'reopened']) assert.deepEqual(reportScope({ action, issue: issue(TARGET) }), { mode: 'dependents', number: TARGET, action }, action);
  // "STATUS" inside a sentence is not a STATUS block.
  assert.equal(reportScope(onIssue({ ...plainComment, body: 'The STATUS line above is old.' })).mode, 'skip');
  assert.equal(reportScope({ action: 'created', issue: { ...issue(TARGET), pull_request: {} }, comment: statusComment }).mode, 'sweep');
});

test('parity: the targeted read gives the affected issue the same suggestion and evidence as the full sweep', () => {
  const sweep = run({}, [TARGET]);
  const targeted = run(onIssue(statusComment));
  assert.equal(sweep.report.scope, 'sweep');
  assert.equal(targeted.report.scope, 'issue');
  const [fromSweep] = sweep.report.entries.filter(row => row.number === TARGET);
  assert.deepEqual(targeted.report.entries, [{ ...fromSweep, trigger: 'event concerns this issue' }]);
  assert.equal(fromSweep.suggestion.action, 'state:review', 'real evidence was read: the open PR that closes it');
  assert.equal(targeted.report.mainSha, MAIN);
});

test('targeted: only the issue and its related evidence are read, in a bounded number of requests', () => {
  const { requests } = run(onIssue(statusComment));
  assert.ok(!requests.some(path => path.startsWith('/issues?state=open')), 'no open-issue list');
  assert.ok(!requests.some(path => path.startsWith('/issues/comments?') || path.startsWith('/issues?state=closed')), 'no repository-wide sweep');
  const other = requests.filter(path => /^\/issues\/(\d+)/.test(path) && ![TARGET, 499].includes(Number(/^\/issues\/(\d+)/.exec(path)[1])));
  assert.deepEqual(other, [], 'no unrelated issue is read');
  assert.ok(requests.length <= 12, `${requests.length} requests`);
});

test('an irrelevant comment makes no request and writes no report', () => {
  const { report: written, requests } = run(onIssue(plainComment));
  assert.deepEqual(requests, []);
  assert.equal(written, null);
});

test('a coordinator note is still ignored before anything is read', () => {
  const { requests } = run(onIssue({ ...statusComment, body: `${statusComment.body}\n<!-- coordinator-audit:v1 run=r1 kind=note key=k -->` }));
  assert.deepEqual(requests, []);
});

test('a STATUS comment on a closed issue reads two things and suggests nothing', () => {
  const gh = fakeGitHub();
  const out = mkdtempSync(join(tmpdir(), 'coordinator-report-'));
  const log = console.log;
  console.log = () => {};
  useTransportForTests(gh.transport);
  try {
    report(out, SINCE, { action: 'created', issue: issue(499, { state: 'closed' }), comment: statusComment });
    assert.deepEqual(gh.requests, ['/commits/main', '/issues/499']);
    assert.deepEqual(JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')).entries, []);
  } finally { useTransportForTests(null); console.log = log; rmSync(out, { recursive: true, force: true }); }
});

test('the scheduled sweep pages through every open issue and every recent comment, and stops at a short page', () => {
  const { report: written, requests } = run({});
  const pagesOf = prefix => requests.filter(path => path.startsWith(prefix)).map(path => Number(/[?&]page=(\d+)/.exec(path)[1]));
  assert.deepEqual(pagesOf('/issues?state=open'), [1, 2, 3], '231 rows: two full pages, then a short one');
  assert.deepEqual(pagesOf('/issues/comments?'), [1, 2], '120 comments: one full page, then a short one');
  assert.equal(written.scope, 'sweep');
  // The issue created inside the window sits on the last page: the sweep still selects it.
  assert.ok(written.entries.some(row => row.number === 729 && row.trigger === 'new since the last audit'));
  assert.ok(written.entries.some(row => row.number === TARGET && row.trigger === 'dependency #499 changed'));
});

// The workflow's coarse filter and the script's exact rule read the same thing claimEvidence reads.
test('STATUS parity: reportScope, claimEvidence and the workflow filter agree on which comments count', () => {
  const bodies = [
    ['```text\nSTATUS\nslot: S15\nstate: claimed by label\n```', true],
    ['STATUS\nslot: S15', true],
    ['no block, but the word STATUS appears inline', false],
    ['status\nlower case is not a block', false],
    ['plain note', false],
  ];
  const ready = { number: TARGET, labels: ['task', 'state:ready'], assignees: [] };
  for (const [body, block] of bodies) {
    assert.equal(STATUS_BLOCK.test(body), block, body);
    const scope = reportScope({ action: 'created', issue: { number: TARGET }, comment: { body } });
    assert.equal(scope.mode, block ? 'issue' : 'skip', body);
    // The workflow starts a job when the body contains STATUS: a superset, so no block is ever filtered out.
    if (block) assert.ok(body.includes('STATUS'), body);
    // claimEvidence sees a label claim only through a comment reportScope also reads: the same words
    // outside a block leave the claim absent, so skipping that comment cannot hide a claim.
    const claim = claimEvidence(TARGET, { status: 404 }, ready, [{ id: 1, body: `${body}\nclaimed by label` }]);
    assert.equal(claim.state, block ? 'unknown' : 'absent', body);
  }
  // An edit that removes a block still reads the issue: the claim it carried may be gone.
  assert.equal(reportScope({ action: 'edited', issue: { number: TARGET }, comment: { body: 'removed' }, changes: { body: { from: 'STATUS\nslot: S15' } } }).mode, 'issue');
});

test('workflow: per-job concurrency keeps the sweep apart, triggers and read-only permissions are unchanged', () => {
  const wf = parse(readFileSync(new URL('../../.github/workflows/coordinator-lifecycle-report.yml', import.meta.url), 'utf8'));
  assert.deepEqual(wf.permissions, { contents: 'read', issues: 'read', 'pull-requests': 'read' });
  assert.deepEqual(wf.on, {
    schedule: [{ cron: '41 */12 * * *' }],
    issues: { types: ['closed', 'reopened', 'edited'] },
    issue_comment: { types: ['created', 'edited'] },
  });
  // No workflow-level slot: there, every new event replaced the pending run, the scheduled sweep included.
  assert.equal(wf.concurrency, undefined);
  const job = wf.jobs.report;
  assert.equal(job.permissions, undefined, 'the job inherits the read-only workflow permissions');
  assert.equal(job.concurrency['cancel-in-progress'], false);
  const group = job.concurrency.group;
  // Evaluate the group expression for the three event kinds GitHub sends.
  const evalGroup = (eventName, number) => group.replace(/\$\{\{(.*)\}\}/, () =>
    (eventName === 'schedule' ? 'sweep' : `issue-${number}`));
  assert.match(group, /github\.event_name == 'schedule' && 'sweep' \|\| format\('issue-\{0\}', github\.event\.issue\.number\)/);
  assert.equal(evalGroup('schedule'), 'coordinator-lifecycle-report-sweep');
  assert.equal(evalGroup('issue_comment', 501), 'coordinator-lifecycle-report-issue-501');
  assert.notEqual(evalGroup('issue_comment', 501), evalGroup('issue_comment', 502));
  // The job starts for a comment only when STATUS appears in it now or before the edit.
  assert.match(job.if, /contains\(github\.event\.comment\.body, 'STATUS'\) \|\| contains\(github\.event\.changes\.body\.from, 'STATUS'\)/);
  assert.match(job.if, /!contains\(github\.event\.comment\.body, '<!-- coordinator-audit:v1'\)/);
});

// Ten events in the order GitHub might deliver them: two issues, a duplicate, an edit, a plain comment, the schedule.
const jobGroup = event => (event.schedule ? 'coordinator-lifecycle-report-sweep' : `coordinator-lifecycle-report-issue-${event.issue.number}`);

test('duplicate delivery: the same event twice makes the same reads, writes nothing and reports the same id', () => {
  const event = onIssue(statusComment);
  const first = run(event);
  const second = run(structuredClone(event));
  assert.deepEqual(second.requests, first.requests, 'the same reads, nothing extra on the second delivery');
  assert.equal(second.report.id, first.report.id, 'the same report: nothing to reconcile between them');
  assert.deepEqual(second.report.entries, first.report.entries);
  // Every request is a GET (fakeGitHub asserts it), so neither delivery posts a comment or a label.
  assert.equal(jobGroup(event), jobGroup(structuredClone(event)), 'one concurrency group: GitHub holds one pending run for both');
});

test('concurrent events: each issue reads only itself, in its own group, and none touches the sweep', () => {
  const other = TARGET + 1;
  const events = [
    onIssue(statusComment),
    { action: 'created', issue: issue(other), comment: { ...statusComment, id: 79, body: 'STATUS\ntask: #502' } },
    onIssue(statusComment),
    { action: 'edited', issue: issue(other) },
    onIssue(plainComment),
  ];
  const runs = events.map(run);
  const repoWide = path => path.startsWith('/issues?state=') || path.startsWith('/issues/comments?');
  for (const [i, { requests }] of runs.entries()) {
    assert.ok(!requests.some(repoWide), `event ${i} made no repository-wide read`);
    const touched = new Set(requests.map(path => Number(/^\/issues\/(\d+)/.exec(path)?.[1])).filter(Boolean));
    touched.delete(499); // #501's own dependency
    assert.deepEqual([...touched], i === 4 ? [] : [events[i].issue.number], `event ${i} read only its own issue`);
  }
  const groups = events.map(jobGroup);
  assert.equal(new Set(groups).size, 2, 'two issues, two groups');
  assert.ok(!groups.includes(jobGroup({ schedule: true })), 'no issue event shares the sweep group, so none can replace it');
  const total = runs.reduce((sum, r) => sum + r.requests.length, 0);
  const sweep = run({}).requests.length;
  assert.ok(total < 5 * sweep, `${total} requests for five events, against ${5 * sweep} if each swept`);
});

test('status-only updates: an unchanged edit or a plain edit reads nothing; a block added, changed or removed reads the issue', () => {
  const edit = (before, after) => onIssue({ ...statusComment, body: after }, { action: 'edited', changes: { body: { from: before } } });
  const cases = [
    [statusComment.body, statusComment.body, 'skip'],                       // re-delivered or no-op edit
    ['plain words', 'other plain words', 'skip'],                           // no block on either side
    ['plain words', statusComment.body, 'issue'],                           // block added
    [statusComment.body, `${statusComment.body}\nstate: BLOCKED`, 'issue'], // block changed
    [statusComment.body, 'plain words', 'issue'],                           // block removed
  ];
  for (const [before, after, mode] of cases) {
    const event = edit(before, after);
    assert.equal(reportScope(event).mode, mode, `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
    const { requests, report: written } = run(event);
    if (mode === 'skip') { assert.deepEqual(requests, []); assert.equal(written, null); }
    else assert.equal(written.scope, 'issue');
  }
  assert.equal(reportScope(edit(statusComment.body, statusComment.body)).reason, 'the edit left the comment unchanged');
});

test('a close reads the open issues that depend on it, not the repository sweep, and agrees with the sweep', () => {
  const closed = run({ action: 'closed', issue: issue(499, { state: 'closed' }) });
  assert.equal(closed.report.scope, 'dependents');
  assert.deepEqual(closed.report.entries.map(row => [row.number, row.trigger]), [[TARGET, 'dependency #499 closed']]);
  assert.ok(!closed.requests.some(path => path.startsWith('/issues/comments?') || path.startsWith('/issues?state=closed')), 'no comment or closed-issue sweep');
  const sweep = run({}, [TARGET]);
  const [fromSweep] = sweep.report.entries.filter(row => row.number === TARGET);
  assert.deepEqual(closed.report.entries[0], { ...fromSweep, trigger: 'dependency #499 closed' }, 'the same suggestion and evidence');
  assert.ok(closed.requests.length < sweep.requests.length, `${closed.requests.length} < ${sweep.requests.length}`);
  // A reopen of the target reads the target itself; nothing names it as a dependency.
  const reopened = run({ action: 'reopened', issue: issue(TARGET) });
  assert.deepEqual(reopened.report.entries.map(row => [row.number, row.trigger]), [[TARGET, 'event concerns this issue']]);
});
