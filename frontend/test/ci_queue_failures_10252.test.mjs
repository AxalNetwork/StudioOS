/** D10252 (#10252): withdrawn candidates are not producer failures, and cancelled runner-less jobs consume no minutes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as m from '../../scripts/lib/ciScorecard.mjs';
const t = n => new Date(Date.UTC(2026,11,13) + n * 60_000).toISOString();
const leaf = (step, name='suite (rest)') => ({name,conclusion:'failure',runner_id:1,started_at:t(1),completed_at:t(2),steps:[{name:step,conclusion:'failure'}]});
const summary = name => ({name,conclusion:'failure',completed_at:t(3)});
const cancelled = runner_id => ({name:'suite (worker-1-of-6)',conclusion:'cancelled',runner_id,created_at:t(0),started_at:t(runner_id?2:0),completed_at:t(5)});
const run = jobs => ({event:'merge_group',path:'.github/workflows/ci.yml',status:'completed',conclusion:'failure',head_sha:'a'.repeat(40),created_at:t(0),updated_at:t(3),jobs});

test('lost-ref leaves plus failed summary jobs count once and do not become a failed-check outcome', () => {
  const r=run([leaf('Check merge queue ref still exists'),summary('landing gate'),summary('test:drift (full suite)'),cancelled(0)]);
  const result=m.failureClasses([r]);
  assert.equal(result.n,1); assert.equal(result.counts['lost-ref'],1); assert.equal(result.counts.unknown,0);
  assert.equal(m.queueFailureClass(r),'lost-ref');
  assert.equal(m.candidateRows({runs:[r],prs:[],deadline:90})[0].outcome,'lost-ref');
  const independent={...run([leaf('Run npm ci','scan')]),path:'.github/workflows/gitleaks.yml'};
  assert.equal(m.candidateRows({runs:[r,independent],prs:[],deadline:90})[0].outcome,'failed-check', 'a lost ref must not hide an independent failed workflow');
  assert.match(m.report({runs:[r],prs:[],start:Date.parse(t(0)),now:Date.parse(t(10)),requests:0}), /Queue failed runs.*lost-ref 1, assertion 0, setup 0, other 0/);
});
test('a real assertion wins over lost-ref; setup and unknown producers stay apart', () => {
  const lost=leaf('Check merge queue ref still exists');
  for(const step of ['Run node scripts/test-drift-parts.mjs worker-6-of-6 --plan-file suite-plan.json','TypeScript check','Run npm run build']){
    const r=run([lost,leaf(step,'suite (worker-6-of-6)'),summary('landing gate')]);
    assert.equal(m.queueFailureClass(r),'assertion');
    assert.equal(m.failureClasses([r]).counts.assertion,1);
    assert.equal(m.candidateRows({runs:[r],prs:[],deadline:90})[0].outcome,'failed-check');
  }
  assert.equal(m.queueFailureClass(run([lost,leaf('Run npm ci')])),'setup');
  assert.equal(m.queueFailureClass(run([lost,leaf('Unrecognized failure')])),'other');
  assert.equal(m.queueFailureClass(run([lost,leaf('Run npm ci'),leaf('Unrecognized failure')])),'other', 'a known setup failure cannot hide an unknown producer failure');
  assert.equal(m.queueFailureClass(run([summary('landing gate')])),'other');
  const timed=leaf('Run npm ci');timed.conclusion='timed_out';
  assert.equal(m.failureClasses([run([timed])]).counts.setup,1);
});
test('runner-less cancellation timestamps are not waits or runner minutes or candidate starts', () => {
  const jobs=[...Array.from({length:8},()=>cancelled(0)),...Array.from({length:3},()=>cancelled(9))];
  const r=run(jobs);
  assert.deepEqual(m.cancelledJobs([r]),{withRunner:3,withoutRunner:8,runnerMinutes:9});
  assert.equal(m.runnerWait([r])['suite (worker-1-of-6)'].p50.n,3);
  assert.equal(m.runnerWaitAll([r]).p50.n,3);
  assert.equal(m.runnerMinPerMergedPr([r],[{mergedAt:t(6)}]).value,9);
  assert.equal(m.candidateRows({runs:[r],prs:[],deadline:90})[0].firstRunnerStartedAt,t(2));
  assert.equal(m.candidateRows({runs:[run(jobs.slice(0,8))],prs:[],deadline:90})[0].firstRunnerStartedAt,null);
});
test('review: real build and drift step names are assertions; a prior attempt is not a second run; a merge outranks a later lost ref', () => {
  const lost=leaf('Check merge queue ref still exists');
  for(const [step,name] of [['Build the SPA','suite (frontend-1-of-2)'],['Run drift checker','api ↔ worker drift'],['Build the generated modules (D5612)','worker (typecheck)']]){
    assert.equal(m.queueFailureClass(run([lost,leaf(step,name),summary('landing gate')])),'assertion',step);
  }
  const once=run([lost,summary('landing gate')]);
  assert.equal(m.failureClasses([once,{...once,priorAttempt:true}]).counts['lost-ref'],1,'one run, two attempt records, one count');
  // After a merge GitHub deletes the queue ref, so a later attempt of the merged candidate fails the ref check.
  const sha='a'.repeat(40);
  const merged={...run([lost,summary('landing gate'),summary('test:drift (full suite)')]),head_branch:`gh-readonly-queue/main/pr-77-${sha}`};
  const pr={number:77,mergeCommit:sha,mergedAt:t(4),entries:[{start:t(0),end:t(4),endEvent:'merged'}]};
  assert.equal(m.candidateRows({runs:[merged],prs:[pr],deadline:90})[0].outcome,'merged');
  assert.equal(m.candidateRows({runs:[merged],prs:[{...pr,mergeCommit:'b'.repeat(40)}],deadline:90})[0].outcome,'lost-ref','withdrawn, merged as another commit');
});

const url = (runId, jobId) => `https://github.com/AxalNetwork/StudioOS/actions/runs/${runId}/job/${jobId}`;
const at = (job, minute, link) => ({ ...job, completed_at: t(minute), html_url: link });
test('each failed leaf gets a site fingerprint, recurrence across heads and PRs, and a link to its first failure', () => {
  // Failed merge groups 49491063259 (pr-10287) and 49491058928 (pr-10232): one leaf, suite (worker-4-of-6), behind dependent summaries.
  const step = 'Run node scripts/test-drift-parts.mjs worker-4-of-6';
  const q1 = { ...run([at(leaf(step, 'suite (worker-4-of-6)'), 40, url(49491063259, 152357584927)), summary('landing gate'), summary('test:drift (full suite)'), cancelled(0)]),
    head_branch: 'gh-readonly-queue/main/pr-10287-aaaa', head_sha: 'b'.repeat(40) };
  const q2 = { ...run([at(leaf(step, 'suite (worker-4-of-6)'), 30, url(49491058928, 152357572950))]), head_branch: 'gh-readonly-queue/main/pr-10232-bbbb', head_sha: 'c'.repeat(40) };
  const pr = { ...run([at(leaf(step, 'suite (worker-4-of-6)'), 50, url(1, 2)), at(leaf('Run npm ci', 'scan'), 10, url(1, 3))]),
    event: 'pull_request', pull_requests: [{ number: 10352 }], head_sha: 'd'.repeat(40) };
  const retried = { ...q2, priorAttempt: true };
  const drafted = run([leaf('x', 'test:drift (draft fast tier)')]);
  const leaves = m.leafFingerprints([q1, q2, pr, retried, drafted, { ...q1, status: 'in_progress' }]);
  assert.equal(leaves.length, 2, 'summary jobs, the draft gate, a prior attempt and an unfinished run add no leaf');
  const [top, other] = leaves;
  assert.match(top.fingerprint, /^[0-9a-f]{12}$/);
  assert.deepEqual({ ...top, fingerprint: undefined }, { fingerprint: undefined, workflow: 'ci.yml', job: 'suite (worker-4-of-6)', step,
    failures: 3, heads: 3, prs: [10232, 10287, 10352], events: ['merge_group', 'pull_request'], firstSeen: t(30), lastSeen: t(50), firstUrl: url(49491058928, 152357572950) });
  assert.equal(other.job, 'scan');
  assert.equal(m.leafSite(q1, q1.jobs[0]).fingerprint, top.fingerprint, 'the same site always hashes the same');
  assert.notEqual(m.leafSite(q1, { ...q1.jobs[0], steps: [{ name: 'Run npm ci', conclusion: 'failure' }] }).fingerprint, top.fingerprint, 'another failed step is another site');
  assert.notEqual(m.leafSite({ ...q1, path: '.github/workflows/gitleaks.yml' }, q1.jobs[0]).fingerprint, top.fingerprint, 'another workflow is another site');
  const unsafe = m.leafFingerprints([run([at(leaf(step), 5, 'https://evil.example/actions/runs/1/job/2')])]);
  assert.equal(unsafe[0].firstUrl, null, 'only a github.com job link is printed');
  const text = m.report({ runs: [pr], queueRuns: [q1, q2], prs: [], start: Date.parse(t(0)), now: Date.parse(t(60)), requests: 0 });
  assert.match(text, new RegExp(`\\| Recurring failed leaves[^|]*\\| ${top.fingerprint} ci\\.yml / suite \\(worker-4-of-6\\): ${step}; 3 failures, 3 heads, 3 PRs \\(merge_group, pull_request\\), \\[first\\]\\(${url(49491058928, 152357572950).replace(/[./]/g, '\\$&')}\\)<br>`));
  const many = Array.from({ length: 7 }, (_, i) => run([leaf(`step ${i}`)]));
  assert.match(m.report({ runs: many, prs: [], start: Date.parse(t(0)), now: Date.parse(t(60)), requests: 0 }), /2 more in the candidates artifact/);
  assert.match(m.report({ runs: [], prs: [], start: Date.parse(t(0)), now: Date.parse(t(60)), requests: 0 }), /Recurring failed leaves[^|]*\| None \(n=0\) \|/);
});

test('a candidate row links its first failed leaf, by completion time, never a summary job', () => {
  const early = at(leaf('Run npm ci', 'worker (typecheck)'), 7, url(5, 50));
  const late = at(leaf('TypeScript check', 'suite (rest)'), 9, url(5, 51));
  const r = run([late, at(summary('landing gate'), 1, url(5, 52)), early]);
  const row = m.candidateRows({ runs: [r], prs: [], deadline: 90 })[0];
  assert.deepEqual({ ...row.firstFailedLeaf, fingerprint: undefined }, { workflow: 'ci.yml', job: 'worker (typecheck)', step: 'Run npm ci',
    fingerprint: undefined, completedAt: t(7), url: url(5, 50) });
  const gitleaks = { ...run([at(leaf('Scan', 'scan'), 3, url(6, 60))]), path: '.github/workflows/gitleaks.yml' };
  assert.equal(m.candidateRows({ runs: [r, gitleaks], prs: [], deadline: 90 })[0].firstFailedLeaf.job, 'scan', 'the earliest across the SHA\'s workflows');
  assert.equal(m.firstFailedLeaf(run([summary('landing gate')])), null);
  assert.equal(m.firstFailedLeaf(run([{ ...leaf('x'), completed_at: null }])).completedAt, null, 'a leaf with no completion is still named');
  assert.equal(m.candidateRows({ runs: [{ ...run([]), conclusion: 'success' }], prs: [], deadline: 90 })[0].firstFailedLeaf, null);
});
