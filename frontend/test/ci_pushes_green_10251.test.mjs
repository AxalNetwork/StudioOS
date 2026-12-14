/** D10251 (#10251): a draft pass is not a green push, and closed-PR history remains measurable by commit SHA. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pushesToGreen, githubApi, runDigest } from '../../scripts/ci-digest.mjs';
import { MARKER } from '../../scripts/lib/ciDigest.mjs';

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
test('an earlier success of unreadable tier keeps the count unknown even when a later run is a full green', async () => {
  const f = fixture();
  const api = async (m, p) => p.startsWith('actions/runs/1/jobs?') ? { jobs: [{ name: 'landing gate', conclusion: 'success' }] } : f.api(m, p);
  const r = await pushesToGreen({ api, pr: 12 });
  assert.equal(r.pushesToGreen, null);
  assert.match(r.reason, /^unknown: a successful run lacks full-suite tier evidence/);
  assert.equal(f.calls.some(p => p.startsWith('actions/runs/3/jobs')), false, 'the walk stops at the unknown run');
});
test('the report is read-only: it never writes and leaves the published failure digest byte-identical', async () => {
  const headSha = 'c'.repeat(40), full_name = 'AxalNetwork/StudioOS';
  const comments = [], writes = [];
  const runs = [run(1, headSha, 'failure'), run(2, headSha, 'success')];
  const api = async (method, path, body) => {
    if (method !== 'GET') {
      writes.push({ method, path });
      if (method === 'POST') comments.push({ id: 42, user: { login: 'github-actions[bot]' }, body: body.body });
      else comments[0].body = body.body;
      return {};
    }
    if (path === 'pulls/12') return { head: { ref: 'branch', sha: headSha, repo: { full_name } }, base: { repo: { full_name } } };
    if (path.startsWith('issues/12/comments?')) return comments;
    if (path.startsWith('issues?')) return [];
    if (path.startsWith('actions/workflows/ci.yml/runs?')) return { workflow_runs: runs };
    if (path === 'actions/runs/1') return { id: 1, run_number: 1, run_attempt: 1, event: 'pull_request', head_sha: headSha };
    if (path.startsWith('actions/runs/1/jobs?')) return { jobs: [{ name: 'worker (typecheck)', conclusion: 'failure', steps: [{ name: 'TypeScript check', conclusion: 'failure' }] }] };
    if (path.startsWith('actions/runs/2/jobs?')) return { jobs: [{ name: 'test:drift (full suite)', conclusion: 'success' }] };
    assert.fail(`unexpected request ${method} ${path}`);
  };
  await runDigest({ api, pr: 12, runId: 1, headSha, log() {} });
  assert.equal(writes.length, 1, 'the digest itself was published');
  const published = comments[0].body;
  assert.ok(published.startsWith(MARKER));
  assert.deepEqual(await pushesToGreen({ api, pr: 12 }), { pr: 12, pushesToGreen: 1 });
  assert.equal(writes.length, 1, 'the report made no write');
  assert.equal(comments[0].body, published, 'the digest comment is unchanged by the report');
});
