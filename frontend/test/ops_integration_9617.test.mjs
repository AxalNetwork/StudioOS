/** D9617: #9575/#9579 reconciliation preserves later-listed shared-group blockers and one complete facts contract. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {WATCHED, judgeOpsListings, opsScheduleHealth} from '../../scripts/lib/opsScheduleHealth.mjs';
import {safeHealthFacts} from '../../scripts/health-alert-episodes.mjs';
import {message} from '../../scripts/lib/githubAlerts.mjs';
const H=3600000,NOW=Date.parse('2026-11-27T18:00:00Z');
const run=(id,age,status,conclusion=null)=>({id,head_branch:'main',event:'schedule',created_at:new Date(NOW-age*H).toISOString(),status,conclusion});
test('a later-listed insert workflow blocks the round trip; unrelated waiting runs do not',()=>{
 const trip=WATCHED.find(x=>x.workflow==='magic-link-probe.yml'), insert=WATCHED.find(x=>x.workflow==='magic-link-insert-probe.yml'),overlap=WATCHED.find(x=>x.workflow==='pr-overlap.yml');
 const listings=[{spec:trip,runs:[run(10,2,'pending'),run(11,3,'completed','success')]},{spec:overlap,runs:[run(999,5,'waiting')]},{spec:insert,runs:[run(20,4,'waiting'),run(21,3,'completed','success')]}];
 const results=judgeOpsListings(listings,NOW);assert.deepEqual(results[0].blockingRunIds,[20]);
 const facts=safeHealthFacts({opsBlockingRuns:opsScheduleHealth(results).blockingRunIds});assert.deepEqual(facts,{opsBlockingRuns:[20]});assert.match(message('ops-schedules','open',facts),/waiting run 20;/);assert.doesNotMatch(message('ops-schedules','open',facts),/999/);
 const unread=judgeOpsListings([{spec:trip,runs:null},{spec:insert,runs:[run(21,1,'completed','success')]}],NOW);assert.equal(opsScheduleHealth(unread).active,null);
});
test('one wire name and retained timing, with deferred twelve-hour alternative documented',()=>{
 assert.equal(WATCHED.find(x=>x.workflow==='pr-overlap.yml').window,6*H);assert.equal(WATCHED.find(x=>x.workflow==='pr-overlap.yml').successWindow,24*H);
 const reporter=readFileSync(new URL('../../scripts/github-alerts.mjs',import.meta.url),'utf8');
 assert.ok(reporter.indexOf('listings.push({ spec, runs, failedSteps });')<reporter.indexOf('const results = judgeOpsListings(listings, now);'));
 assert.match(reporter,/opsBlockingRuns: state\.blockingRunIds/);
 for(const file of ['scripts/github-alerts.mjs','scripts/health-alert-episodes.mjs','scripts/lib/githubAlerts.mjs'])assert.doesNotMatch(readFileSync(new URL('../../'+file,import.meta.url),'utf8'),/opsBlockedBy/);
});
