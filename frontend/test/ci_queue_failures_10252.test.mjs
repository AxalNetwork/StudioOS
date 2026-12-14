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
