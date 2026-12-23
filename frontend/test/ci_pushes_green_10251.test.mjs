/** D10251 (#10251): a draft pass is not a green push, and closed-PR history remains measurable by commit SHA. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pushesToGreen, githubApi } from '../../scripts/ci-digest.mjs';

const run = (id, head, conclusion, linked = true) => ({ id, head_sha: head, conclusion,
  created_at: `2026-12-13T00:0${id}:00Z`, pull_requests: linked ? [{ number: 12 }] : [] });
function fixture(linked = true, commits = ['a','b']) {
  const calls = [];
  const runs = [run(1,'a','success',linked),run(2,'a','failure',linked),run(3,'b','success',linked)];
  const api = async (method, path) => {
    assert.equal(method, 'GET'); calls.push(path);
    if (path === 'pulls/12') return { head: { ref: 'branch' } };
    if (path.startsWith('pulls/12/commits?')) return commits.map(sha => ({ sha }));
    if (path.startsWith('actions/workflows/ci.yml/runs?')) return { workflow_runs: runs };
    if (path.startsWith('actions/runs/1/jobs?')) return { jobs: [{ name: 'test:drift (draft fast tier)', conclusion: 'success' }] };
    if (path.startsWith('actions/runs/3/jobs?')) return { jobs: [{ name: 'test:drift (full suite)', conclusion: 'success' }] };
    assert.fail(`unexpected request ${path}`);
  };
  return { api, calls, runs };
}
test('draft pass then same-head failure waits for a different full-suite green head; only successes read jobs', async () => {
  const f = fixture();
  assert.deepEqual(await pushesToGreen({ api:f.api, pr:12 }), { pr:12, pushesToGreen:2 });
  assert.equal(f.calls.some(p => p.startsWith('actions/runs/2/jobs')),false);
  assert.equal(f.calls.some(p => p.startsWith('pulls/12/commits')),false);
});
test('empty pull_requests matches the paginated commit listing and ignores another branch user', async () => {
  const f = fixture(false); f.runs.unshift(run(0,'foreign','success',false));
  const api = async (m,p) => p.includes('commits?') ? (p.includes('page=2') ? [{sha:'b'}] : Array.from({length:100},()=>({sha:'a'}))) : f.api(m,p);
  assert.deepEqual(await pushesToGreen({api,pr:12}),{pr:12,pushesToGreen:2});
});
test('unmatched histories are unknown, not never green', async () => {
  const f = fixture(false, ['other']);
  assert.deepEqual(await pushesToGreen({api:f.api,pr:12}), {pr:12,pushesToGreen:null,reason:'unknown: no run could be tied to this pull request'});
});
test('a landing-only success needs positive full-tier evidence; unreadable jobs stay unknown', async () => {
  for (const evidence of [[],[{name:'suite (worker-1-of-6)'}]]) {
    const f=fixture(); f.runs.splice(0,2);
    const api=async(m,p)=>p.startsWith('actions/runs/3/jobs?')?{jobs:[{name:'landing gate',conclusion:'success'},...evidence]}:f.api(m,p);
    const r=await pushesToGreen({api,pr:12});
    assert.equal(r.pushesToGreen,evidence.length?1:null);
    if(!evidence.length)assert.match(r.reason,/^unknown/);
  }
  const f=fixture();
  const api=async(m,p)=>p.startsWith('actions/runs/1/jobs?')?Promise.reject(Error('unavailable')):f.api(m,p);
  assert.match((await pushesToGreen({api,pr:12})).reason,/^unknown/);
});
test('the existing global request cap still bounds the extra GETs', async () => {
  let requests=0;
  const api=githubApi({repo:'AxalNetwork/StudioOS',maxRequests:2,fetcher:async()=>{requests++;return{ok:true,status:200,json:async()=>requests===1?{head:{ref:'branch'}}:{workflow_runs:[run(1,'a','success')]}};}});
  assert.match((await pushesToGreen({api,pr:12})).reason,/^unknown: full-suite jobs/);
  assert.equal(requests,2);
});
