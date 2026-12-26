/** D5974: active native candidates, pending required checks, unreadable evidence and transition-only delivery.
 *
 * From frontend/test/README.md (moved by #6472): D5974: active-candidate age, pending names,
 * unknown evidence, native recheck and durable transition regressions.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { queueDeadlineState, parseDeadlineWarnShare, message, transition } from '../../scripts/lib/githubAlerts.mjs';
import { safeHealthFacts, createHealthMonitor } from '../../scripts/health-alert-episodes.mjs';
import { previousDeadlineCheck, readDeadlineEvidence } from '../../scripts/lib/queueDeadline.mjs';
const NOW=Date.parse('2026-11-01T12:00:00Z'),SHA='a'.repeat(40);
const run=(patch={})=>({id:1,event:'merge_group',head_sha:SHA,head_branch:'gh-readonly-queue/main/pr-42-base',created_at:new Date(NOW-75*60000).toISOString(),status:'in_progress',checks:[{id:1,name:'build',status:'completed'},{id:2,name:'full suite',status:'in_progress'}],...patch});
const state=(patch={})=>queueDeadlineState({runs:[run()],required:['build','full suite'],activeHeads:[{sha:SHA,pr:42}],deadlineMinutes:90,now:NOW,...patch});
test('warn names the pending check on a current candidate; timing and state are injected',()=>{
 const s=state();assert.equal(s.active,true);assert.deepEqual(s.candidates[0].pending,[{name:'full suite',unknown:false}]);
 assert.match(message('queue-deadline','open',{deadlineCandidates:s.candidates}),/#42.*75 min: full suite/);
 assert.equal(state({runs:[],activeHeads:[]}).active,false);
 assert.equal(state({activeHeads:[]}).active,false,'removed/superseded head is absent from native queue');
 assert.equal(state({runs:[run({conclusion:'cancelled',status:'completed'})]}).active,false);
 assert.equal(state({runs:[run({status:'completed',checks:[{name:'build',status:'completed'},{name:'full suite',status:'completed'}]})]}).active,false);
 assert.equal(state({now:NOW-10*60000}).active,false);
 assert.equal(state({now:NOW-10*60000,issueOpen:true}).active,true,'hysteresis retains existing warning');
});
test('unreadable jobs near deadline are unknown pending, never green; global partial reads cannot recover',()=>{
 const s=state({runs:[run({checks:null})]});assert.equal(s.active,true);assert.equal(s.candidates[0].unknown,true);
 assert.match(message('queue-deadline','open',{deadlineCandidates:s.candidates}),/full suite \(unknown\/unreadable\)/);
 assert.equal(state({runs:[]}).active,null);assert.equal(transition(state({required:null}).active,true),'none');
 assert.equal(state({warnShare:2}).active,null);
 assert.equal(state({activeHeads:[{sha:'invalid',pr:42}]}).active,null);
 assert.equal(state({required:[null]}).active,null);
 assert.equal(state({required:[{context:'full suite',integration_id:7}],runs:[run({checks:[{name:'full suite',status:'completed',app:{id:8}}]})]}).candidates[0].pending[0].unknown,true);
});
test('durable facts retain safe pending names without control or mention injection',()=>{
 const facts=safeHealthFacts({deadlineCandidates:state().candidates});
 assert.match(message('queue-deadline','open',facts),/full suite/);
 const bad=state().candidates.map(c=>({...c,pending:[{name:'<@everyone>\n`injected`',unknown:true}]}));
 const clean=message('queue-deadline','open',safeHealthFacts({deadlineCandidates:bad}));
 assert.doesNotMatch(clean,/<@everyone>|`injected`|\n`/);
});
function reader({removed=false,unreadable=false}={}) {
 let graphs=0;
 const graph=async()=>({repository:{mergeQueue:{entries:{totalCount:removed&&++graphs>1?0:1,pageInfo:{hasNextPage:false},nodes:removed&&graphs>1?[]:[{headCommit:{oid:SHA},pullRequest:{number:42}}]}}}});
 const rest=async path=>{
  if(path==='rules/branches/main') return [{type:'merge_queue',parameters:{check_response_timeout_minutes:90}},{type:'required_status_checks',parameters:{required_status_checks:[{context:'build'},{context:'full suite'}]}}];
  if(path.startsWith('actions/')) return {total_count:1,workflow_runs:[run()]};
  if(unreadable) throw new Error('synthetic API unavailable');
  return {total_count:2,check_runs:run().checks};
 };
 return {rest,graph,repo:'AxalNetwork/StudioOS',sleep:async()=>{}};
}
test('collector rechecks native membership after reading checks and preserves a failed read',async()=>{
 const e=await readDeadlineEvidence(reader({removed:true}));assert.equal(state(e).active,false);
 const unknown=await readDeadlineEvidence(reader({unreadable:true}));assert.equal(state(unknown).candidates[0].unknown,true);
 const incomplete=reader();incomplete.graph=async()=>({repository:{mergeQueue:{entries:{totalCount:2,nodes:[],pageInfo:{hasNextPage:false}}}}});
 await assert.rejects(readDeadlineEvidence(incomplete),/Partial/);
});
test('existing health episodes notify once on open and once on complete recovery, never for repeats',async()=>{
 let issue=null;const delivered=[];
 const api=async(path,init={})=>{
  if(!init.method) return issue?[issue]:[];
  const body=JSON.parse(init.body);
  if(init.method==='POST') {issue={number:1,title:body.title,body:body.body,state:'open',labels:body.labels,user:{login:'github-actions[bot]'}};return issue;}
  issue={...issue,...body};return issue;
 };
 const monitor=createHealthMonitor({api,repo:'AxalNetwork/StudioOS',now:()=>NOW,deliver:async x=>{delivered.push(x);return {state:'acknowledged',receipt:{transport:'webhook',status:200}};}});
 const facts={deadlineCandidates:state().candidates};
 await monitor.apply('queue-deadline',true,facts,1);await monitor.apply('queue-deadline',true,facts,2);
 await monitor.apply('queue-deadline',null,{},3);assert.equal(issue.state,'open');
 await monitor.apply('queue-deadline',false,{},4);await monitor.apply('queue-deadline',false,{},5);
 assert.deepEqual(delivered.map(x=>x.phase),['open','recovery']);assert.match(delivered[0].text,/full suite/);assert.equal(issue.state,'closed');
});


test('deadline share configuration is explicit, bounded, and custom hysteresis always clears below warning', () => {
  for (const v of [undefined, null, '', '  ']) assert.equal(parseDeadlineWarnShare(v), .8);
  assert.equal(parseDeadlineWarnShare('0.4'), .4);
  assert.equal(parseDeadlineWarnShare('1'), 1);
  for (const v of ['abc', 'NaN', 'Infinity', '0', '-1', '1.01']) assert.throws(() => parseDeadlineWarnShare(v), /QUEUE_DEADLINE_WARN_SHARE must be greater than 0 and at most 1/);
  const runs = [run({ created_at: new Date(NOW - 34 * 60_000).toISOString() })];
  assert.equal(state({ runs, warnShare: .4, issueOpen: false }).active, false);
  assert.equal(state({ runs, warnShare: .4, issueOpen: true }).active, true);
});

// #10269 (owner answer A): the alert states the deadline and minutes left, and says when a first sighting was late.
const SHA10269 = 'a'.repeat(40);
const cand = (ageMinutes) => ({ pr: 10125, sha: SHA10269, ageMinutes, pending: [{ name: 'full suite' }] });
const CHECKED = '2026-12-10T04:11:00.000Z';
const before = (min) => new Date(Date.parse(CHECKED) - min * 60_000).toISOString();

test('#10269: each candidate row says the deadline and the minutes left', () => {
  const text = message('queue-deadline', 'open', { deadlineCandidates: [cand(177)], deadlineMinutes: 180 });
  assert.match(text, /177 of 180 min/);
  assert.match(text, /3 min left/);
  assert.match(message('queue-deadline', 'open', { deadlineCandidates: [cand(181)], deadlineMinutes: 180 }), /age 181 of 180 min, past the deadline/);
  assert.match(message('queue-deadline', 'open', { deadlineCandidates: [cand(179)], deadlineMinutes: 180 }), /1 min left/);
  assert.match(message('queue-deadline', 'open', { deadlineCandidates: [cand(75)] }), /age 75 min: full suite/, 'no deadline read: the old row');
});

test('#10269: a first sighting long after the previous check adds the late-warning line; a timely one does not', () => {
  const late = message('queue-deadline', 'open', { deadlineCandidates: [cand(177)], deadlineMinutes: 180, checkedAt: CHECKED, previousCheckAt: before(15 * 60) });
  assert.match(late, /^Late warning: first seen 33 min past the 144-min warning point; the previous check ran at 2026-12-09T13:11Z, 900 min earlier\.$/m);
  const timely = message('queue-deadline', 'open', { deadlineCandidates: [cand(150)], deadlineMinutes: 180, checkedAt: CHECKED, previousCheckAt: before(4) });
  assert.match(timely, /30 min left/);
  assert.doesNotMatch(timely, /Late warning/);
  // Within one poll of the warning point is on time, whatever the previous check.
  assert.doesNotMatch(message('queue-deadline', 'open', { deadlineCandidates: [cand(149)], deadlineMinutes: 180, checkedAt: CHECKED, previousCheckAt: before(900) }), /Late warning/);
  const unread = message('queue-deadline', 'open', { deadlineCandidates: [cand(177)], deadlineMinutes: 180, checkedAt: CHECKED });
  assert.match(unread, /Late warning: first seen 33 min past the 144-min warning point; the previous check's time is unreadable\./);
  assert.match(message('queue-deadline', 'open', { deadlineCandidates: [cand(170)], deadlineMinutes: 180, warnShare: 0.9, checkedAt: CHECKED, previousCheckAt: before(60) }), /first seen 8 min past the 162-min warning point/);
  assert.doesNotMatch(message('queue-deadline', 'open', { deadlineCandidates: [cand(177)], deadlineMinutes: 180, previousCheckAt: before(900) }), /Late warning/, 'no check time (an already-open alert): no line');
  assert.doesNotMatch(message('queue-deadline', 'open', { deadlineCandidates: [cand(177)], deadlineMinutes: 180 }), /Late warning/, 'neither time: no line');
  const two = message('queue-deadline', 'open', { deadlineCandidates: [cand(160), { ...cand(177), pr: 10122 }], deadlineMinutes: 180, checkedAt: CHECKED, previousCheckAt: before(900) });
  assert.equal((two.match(/^Late warning/gm) || []).length, 1, 'one line for the alert');
  assert.match(two, /first seen 33 min past/, 'it names the latest sighting');
});

test('#10269: the deadline facts survive the durable sanitizer, and nothing else rides with them', () => {
  const facts = safeHealthFacts({ deadlineCandidates: [cand(177)], deadlineMinutes: 180, warnShare: 0.8, checkedAt: CHECKED, previousCheckAt: before(900),
    extra: 'x', deadlineMinutesBad: 1 });
  assert.deepEqual(Object.keys(facts).sort(), ['checkedAt', 'deadlineCandidates', 'deadlineMinutes', 'previousCheckAt', 'warnShare']);
  assert.match(message('queue-deadline', 'open', facts), /Late warning/);
  const bad = safeHealthFacts({ deadlineMinutes: 1.5, warnShare: 2, checkedAt: '2026-12-09T13:11<b>Z', previousCheckAt: '2026-12-09T13:11:00Z<script>' });
  assert.deepEqual(bad, {});
});

test('#10269: the previous check is the newest completed deadline job across both workflows, bounded, null when unreadable', async () => {
  const calls = [];
  const runs = { 'github-alerts.yml': [{ id: 5, created_at: '2026-12-10T03:00:00Z' }, { id: 3, created_at: '2026-12-09T13:00:00Z' }],
    'queue-stalled.yml': [{ id: 9, created_at: '2026-12-10T04:00:00Z' }, { id: 4, created_at: '2026-12-10T01:00:00Z' }] };
  const jobs = { 9: [{ name: 'Merge queue deadline warning', conclusion: 'skipped', started_at: '2026-12-10T04:00:05Z' }],
    5: [{ name: 'main is red', conclusion: 'success', started_at: '2026-12-10T03:00:05Z' }],
    4: [{ name: 'Merge queue deadline warning', conclusion: 'success', started_at: '2026-12-10T01:00:07Z' }],
    3: [{ name: 'Merge queue deadline warning', conclusion: 'success', started_at: '2026-12-09T13:00:07Z' }] };
  const rest = async (path) => {
    calls.push(path);
    const w = /workflows\/([\w.-]+)\/runs\?status=completed/.exec(path);
    if (w) return { total_count: runs[w[1]].length, workflow_runs: runs[w[1]] };
    return { jobs: jobs[/runs\/(\d+)\/jobs/.exec(path)[1]] ?? [] };
  };
  assert.equal(await previousDeadlineCheck({ rest, currentRunId: 99 }), '2026-12-10T01:00:07.000Z', 'a skipped job did not run the check');
  assert.deepEqual(calls.filter((c) => c.includes('/jobs')), ['actions/runs/9/jobs?filter=latest&per_page=100', 'actions/runs/5/jobs?filter=latest&per_page=100', 'actions/runs/4/jobs?filter=latest&per_page=100']);
  calls.length = 0;
  assert.equal(await previousDeadlineCheck({ rest, currentRunId: 4 }), '2026-12-09T13:00:07.000Z', 'the current run is not its own previous check');
  calls.length = 0;
  assert.equal(await previousDeadlineCheck({ rest, currentRunId: 99, jobReads: 2 }), null, 'the read stays bounded');
  assert.equal(calls.filter((c) => c.includes('/jobs')).length, 2);
  assert.equal(await previousDeadlineCheck({ rest: async () => { throw new Error('github_http_502'); } }), null);
});

test('#10269 CLI: the opening issue and the job summary carry the deadline, minutes left and the late line', async () => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'deadline-10269-'));
  const at = Date.parse(CHECKED);
  const iso = (min) => new Date(at - min * 60_000).toISOString();
  const code = `
    const fx = JSON.parse(process.env.D10269_FIXTURE);
    Date.now = () => fx.at;
    let issue = null;
    globalThis.fetch = async (url, init = {}) => {
      const u = new URL(String(url)); const p = u.pathname;
      if (p.endsWith('/graphql')) return Response.json({ data: { repository: { mergeQueue: { entries: { totalCount: 1, pageInfo: { hasNextPage: false },
        nodes: [{ headCommit: { oid: fx.sha }, pullRequest: { number: 10125 } }] } } } } });
      if (p.endsWith('/rules/branches/main')) return Response.json([{ type: 'merge_queue', parameters: { check_response_timeout_minutes: 180 } },
        { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'full suite' }] } }]);
      if (p.endsWith('/actions/workflows/ci.yml/runs')) return Response.json({ total_count: 1, workflow_runs: [{ id: 1, head_sha: fx.sha, event: 'merge_group',
        head_branch: 'gh-readonly-queue/main/pr-10125-' + 'b'.repeat(40), created_at: fx.created, status: 'in_progress' }] });
      if (/check-runs$/.test(p)) return Response.json({ total_count: 1, check_runs: [{ id: 7, name: 'full suite', status: 'in_progress' }] });
      if (/actions\\/workflows\\/(github-alerts|queue-stalled)\\.yml\\/runs$/.test(p)) return Response.json({ total_count: 1, workflow_runs: p.includes('github-alerts') ? [{ id: 50, created_at: fx.prev }] : [] });
      if (/actions\\/runs\\/50\\/jobs$/.test(p)) return Response.json({ jobs: [{ name: 'Merge queue deadline warning', conclusion: 'success', started_at: fx.prev }] });
      if (init.method === 'POST' && p.endsWith('/issues')) { const b = JSON.parse(init.body); issue = { number: 900, title: b.title, state: 'open', body: b.body, labels: [], user: { login: 'github-actions[bot]' } }; console.log('ISSUE_BODY ' + JSON.stringify(b.body)); return Response.json(issue, { status: 201 }); }
      if (init.method === 'PATCH') { const b = JSON.parse(init.body); if (typeof b.body === 'string') issue.body = b.body; return Response.json(issue); }
      if (p.endsWith('/issues')) return Response.json(Number(u.searchParams.get('page') || 1) > 1 || !issue ? [] : [issue]);
      return Response.json({});
    };`;
  try {
    const summary = join(dir, 'summary.md');
    const r = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(code), 'scripts/github-alerts.mjs', 'queue-deadline'], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_REPOSITORY: 'AxalNetwork/StudioOS', GITHUB_TOKEN: 'fixture', SLACK_GITHUB_WEBHOOK_URL: '', GITHUB_RUN_ID: '77', GITHUB_STEP_SUMMARY: summary,
        QUEUE_DEADLINE_WARN_SHARE: '', D10269_FIXTURE: JSON.stringify({ at, sha: SHA10269, created: iso(177), prev: iso(15 * 60) }) },
    });
    const body = JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('ISSUE_BODY ')).slice(11));
    for (const text of [body, readFileSync(summary, 'utf8')]) {
      assert.match(text, /#10125 \(aaaaaaaaaaaa\), age 177 of 180 min, 3 min left: full suite/);
      assert.match(text, /Late warning: first seen 33 min past the 144-min warning point; the previous check ran at 2026-12-09T13:11Z, 900 min earlier\./);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
