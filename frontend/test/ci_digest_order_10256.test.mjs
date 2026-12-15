/** D10256 (#10256): same-head digest publication is ordered by run number, then attempt, with a last-moment head check. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { runDigest } from '../../scripts/ci-digest.mjs';
import { MARKER } from '../../scripts/lib/ciDigest.mjs';
const headSha='a'.repeat(40);
const full_name='AxalNetwork/StudioOS';
function fixture({ changedAt = Infinity } = {}) {
  const comments=[],writes=[],calls=[];
  let pullReads=0;
  const runs=new Map([[101,{id:101,run_number:1,run_attempt:2}], [102,{id:102,run_number:2,run_attempt:1}]]);
  const api=async(method,path,body)=>{
    calls.push({method,path});
    if(method==='GET'){
      if(path==='pulls/12')return{head:{sha:++pullReads>=changedAt?'b'.repeat(40):headSha,repo:{full_name}},base:{repo:{full_name}}};
      if(path.startsWith('issues/12/comments?'))return comments;
      if(path.startsWith('issues?'))return[];
      const match=/^actions\/runs\/(\d+)(.*)$/.exec(path);
      if(match){
        const id=Number(match[1]);
        if(!match[2])return{...runs.get(id),event:'pull_request',head_sha:headSha};
        return{jobs:[{name:id===102?'worker (typecheck)':'frontend (build)',conclusion:'failure',steps:[{name:'TypeScript check',conclusion:'failure'}]}]};
      }
      assert.fail(path);
    }
    writes.push({method,path,body});
    if(method==='POST')comments.push({id:42,user:{login:'github-actions[bot]'},body:body.body});
    else comments[0].body=body.body;
  };
  const run=runId=>runDigest({api,pr:12,runId,headSha,log(){}});
  return {api,comments,writes,calls,runs,run};
}
const metadata=body=>JSON.parse(/```json\n([\s\S]+?)\n```/.exec(body)[1]);
test('run number outranks attempt; a newer attempt updates; an identical replay never writes',async()=>{
  const f=fixture();
  await f.run(102);assert.equal(f.writes.length,1);
  assert.deepEqual(Object.fromEntries(Object.entries(metadata(f.comments[0].body)).filter(([k])=>k.startsWith('run'))),{runNumber:2,runId:102,runAttempt:1});
  const newer=f.comments[0].body;
  await f.run(101);assert.equal(f.writes.length,1);assert.equal(f.comments[0].body,newer);
  assert.match(f.comments[0].body,/worker \(typecheck\)/);
  f.runs.get(102).run_attempt=2;
  await f.run(102);assert.equal(f.writes.length,2);assert.equal(f.writes[1].method,'PATCH');
  assert.equal(metadata(f.comments[0].body).runAttempt,2);
  await f.run(102);assert.equal(f.writes.length,2);
  await runDigest({api:f.api,pr:12,runId:102,headSha,evidence:{verdict:'pr_failure'},log(){}});
  assert.equal(f.writes.length,3,'refined classification on the same run/attempt may still update its content');
});
test('a head change during collection prevents both create and update',async()=>{
  for(const existing of [false,true]){
    const f=fixture({changedAt:2});
    if(existing)f.comments.push({id:42,user:{login:'github-actions[bot]'},body:MARKER+'\n```json\n'+JSON.stringify({headSha,runNumber:1,runAttempt:1})+'\n```'});
    await f.run(102);
    assert.equal(f.calls.filter(c=>c.path==='pulls/12').length,2);
    assert.equal(f.writes.length,0);
  }
});
test('legacy comments without run identity are replaced and a fresh-head check precedes the write',async()=>{
  for(const legacy of [{headSha},{headSha,runNumber:999,runAttempt:99}]){
  const f=fixture();f.comments.push({id:42,user:{login:'github-actions[bot]'},body:MARKER+'\n```json\n'+JSON.stringify(legacy)+'\n```'});
  await f.run(102);assert.equal(f.writes.length,1);
  assert.equal(metadata(f.comments[0].body).runId,102);
  assert.deepEqual(f.calls.slice(-2),[{method:'GET',path:'pulls/12'},{method:'PATCH',path:'issues/comments/42'}]);
  }
});
