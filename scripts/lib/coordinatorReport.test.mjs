// The lifecycle report's event scope: one issue per relevant event, none for an irrelevant comment,
// the full sweep on the schedule. GitHub is a recorded fake; every issue, PR and comment is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { report, useTransportForTests } from '../coordinator.mjs';
import { reportScope } from './coordinator.mjs';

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

test('scope: a plain comment is skipped, a STATUS comment or an edit reads one issue, a close or the schedule sweeps', () => {
  assert.deepEqual(reportScope({}), { mode: 'sweep' });
  assert.equal(reportScope(onIssue(plainComment)).mode, 'skip');
  assert.deepEqual(reportScope(onIssue(statusComment)), { mode: 'issue', number: TARGET });
  // An edit that removes a STATUS block still changes the claim evidence.
  assert.equal(reportScope(onIssue(plainComment, { action: 'edited', changes: { body: { from: statusComment.body } } })).mode, 'issue');
  assert.deepEqual(reportScope({ action: 'edited', issue: issue(TARGET) }), { mode: 'issue', number: TARGET });
  for (const action of ['closed', 'reopened']) assert.equal(reportScope({ action, issue: issue(TARGET) }).mode, 'sweep', action);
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
