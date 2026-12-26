// D5681: all GitHub operations are faked. Tests cannot reach a real repository.
import { strict as assert } from 'node:assert';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { issueKeyInput, issueMarker } from './sectionIncidentIssue.mjs';
import { main, openLedger, prepare, triage, workerFiles } from '../section-triage.mjs';

const input = { case: 'learning-discovery', episode: '10000000-0000-4000-8000-000000000001',
  count: 2, revision: 'a'.repeat(40), source: 'operator-reproduced', classification: 'ordinary-ui-regression' };
const actor = 'operator';
const owner = { login: 'fixture-maintainer', slot: 'S12' };
const fail = n => Object.assign(new Error('API rejection'), { status: n });

function fixture(t) {
  const db = openLedger(':memory:');
  t.after(() => db.close());
  const calls = [], comments = [];
  const state = { assignable: true, timeline: [], lostCreate: false, creator: actor, openIssues: [], filed: () => [] };
  async function api(method, path, payload) {
    calls.push({ method, path, payload });
    if (path.startsWith('compare/')) return { status: 'identical', merge_base_commit: { sha: input.revision } };
    if (path.startsWith('labels/')) return { name: decodeURIComponent(path.slice(7)) };
    if (path.startsWith('assignees/')) { if (!state.assignable) throw fail(404); return null; }
    if (path.startsWith('issues?state=open&labels=')) return state.openIssues;
    if (path.startsWith('issues?state=all&labels=bug%2Cfrontend%2Cobservability')) return state.filed(path);
    if (method === 'POST' && path === 'issues') {
      if (state.rejectCreate) throw fail(state.rejectCreate);
      state.issue = { number: 17, state: 'open', user: { login: state.creator }, ...payload,
        assignees: (payload.assignees || []).map(login => ({ login })) };
      if (state.lostCreate) throw new Error('lost response');
      return state.issue;
    }
    if (path === 'issues/17' && state.issue) return state.issue;
    if (path.startsWith('git/ref/')) { if (state.claim) return {}; throw fail(404); }
    if (path.includes('/timeline?')) return state.timeline;
    if (method === 'POST' && path === 'issues/17/comments') {
      comments.push({ body: payload.body, user: { login: actor } });
      if (state.lostComment) throw new Error('lost response');
      return {};
    }
    if (path.includes('/comments?')) return comments;
    throw new Error('Unexpected fixture request');
  }
  return { state, calls, comments, api, db, run: (opts={}) => triage({ input, actor, db, api, ...opts }) };
}

test('offline public projection uses only trusted constants, SHA, count and opaque marker', async () => {
  const p = prepare(input);
  assert.equal(p.key, prepare({ ...input, count: 7 }).key);
  assert.match(p.key, /^[a-f0-9]{64}$/);
  const revisionUrl = `https://github.com/AxalNetwork/StudioOS/blob/${input.revision}`;
  assert.equal(p.issue.body, [
    'Learning discovery list rendering failed in a controlled reproduction.',
    'Section: all-learning. Cumulative observations at filing: 2.',
    `[Source at the observed revision](${revisionUrl}/frontend/src/pages/learning/LearningHome.jsx) · [Regression test](${revisionUrl}/frontend/test/learning_discovery_4648.test.mjs)`,
    'S01 triages the incident and authorizes any slot task. Recovery requires a verified release and healthy evidence.',
    `<!-- axal-section-incident:v1:${p.key} -->`,
  ].join('\n\n'));
  const fixtureFile = new URL('./section-triage-example.json',import.meta.url).pathname;
  assert.equal((await main([fixtureFile])).state, 'offline-preview');
  for (const bad of [{ ...input, url: 'customer' }, { ...input, source: 'github' },
    { ...input, classification: 'security' }, { ...input, case: 'billing' }, { ...input, count: 1.5 },
    { ...input, revision: 'refs/heads/untrusted' }, { ...input, case: '__proto__' }])
    assert.throws(() => prepare(bad));
});

test('first filing, cumulative duplicate and closed recurrence preserve the issue and human state', async t => {
  const f = fixture(t);
  assert.deepEqual(await f.run(), { state: 'linked', issue: 17 });
  const recur = { ...input, count: 9 };
  await f.run({ input: recur });
  await f.run({ input: recur });
  await f.run({ input: { ...input,count: 4 } });
  assert.equal(f.calls.filter(x=>x.path==='issues').length,1);
  assert.equal(f.comments.length,1);
  assert.match(f.comments[0].body,/at least 8/);
  f.state.issue.state = 'closed';
  assert.equal((await f.run()).state,'closed-needs-recovery-verification');
  assert.ok(f.calls.every(x=>x.method!=='PATCH'));
});

test('confirmed rejection can retry; uncertain create reconciles only the original marker and actor', async t => {
  const f = fixture(t);
  f.state.rejectCreate = 429;
  await assert.rejects(f.run());
  f.state.rejectCreate = 0; f.state.lostCreate = true;
  await assert.rejects(f.run());
  assert.equal((await f.run()).state,'filing-uncertain');
  f.state.issue.user.login='someone-else';
  await assert.rejects(f.run({ linkIssue: 17 }),/marker/);
  f.state.issue.user.login=actor;
  assert.equal((await f.run({ linkIssue: 17 })).issue,17);
  assert.equal(f.calls.filter(c=>c.path==='issues').length,2);
});

test('ambiguous milestone delivery is reconciled from its original receipt, not posted again', async t => {
  const f=fixture(t);
  await f.run(); f.state.lostComment=true;
  const opts={ input:{...input,count:16} };
  await assert.rejects(f.run(opts));
  assert.equal((await f.run(opts)).issue,17);
  assert.equal(f.comments.length,1);
});

test('two connections on the same durable ledger cannot both create an issue', async t => {
  const dir=mkdtempSync(join(tmpdir(),'section-triage-')), path=join(dir,'ledger.db');
  const left=openLedger(path), right=openLedger(path);
  t.after(()=>{ left.close();right.close();rmSync(dir,{recursive:true,force:true}); });
  const f=fixture(t);
  const calls=await Promise.all([f.run({db:left}), f.run({db:right})]);
  assert.equal(f.calls.filter(c=>c.path==='issues').length,1);
  assert.ok(calls.some(x=>x.issue===17));
});

test('only a verified single assignee gets an S01 proposal; claims, linked work or state suppress it', async t => {
  const f=fixture(t);
  const opts={ owner, workOrder:true };
  const result=await f.run(opts);
  assert.equal(result.workOrder.slot,'S12');
  assert.equal(result.workOrder.disposition,'proposal-for-S01');
  f.state.claim=true;
  assert.equal((await f.run(opts)).workOrder,'existing-work-or-incomplete-history');
  f.state.claim=false; f.state.timeline=[{source:{issue:{state:'open',pull_request:{}}}}];
  assert.equal((await f.run(opts)).workOrder,'existing-work-or-incomplete-history');
  f.state.timeline=[]; f.state.issue.labels.push('state:review');
  assert.equal((await f.run(opts)).workOrder,'held-for-S01');
  assert.ok(f.calls.every(c=>!c.path.includes('dispatch')));
});

test('unassignable owner falls back to S01; no owner, example or unaccepted revision can trigger a repair', async t => {
  const f=fixture(t); f.state.assignable=false;
  assert.equal((await f.run({owner,workOrder:true})).workOrder,'held-for-S01');
  assert.equal(f.state.issue.assignees.length,0);
  await assert.rejects(f.run({input:{...input,source:'offline-fixture'}}),/cannot be applied/);
  const other=fixture(t);
  await assert.rejects(other.run({input:{...input,revision:'b'.repeat(40)}}),/not on/);
  assert.equal(other.calls.filter(c=>c.method==='POST').length,0);
});

test('only S01 explicitly enrolls an eligible fresh issue with both labels and one validated assignee', async t => {
  const f = fixture(t);
  const opts = { owner, queueForSlot: true, actor: 'guillaumelauzier' };
  await assert.rejects(f.run({ ...opts, actor }), /orchestration owner/);
  f.state.creator = opts.actor; f.state.assignable = false;
  await assert.rejects(f.run(opts), /verified assignee/);
  f.state.assignable = true; f.state.openIssues = [{ title: prepare(input).issue.title }];
  assert.equal((await f.run(opts)).state, 'similar-task-or-incomplete-history');
  f.state.openIssues = [];
  assert.equal((await f.run(opts)).state, 'queued-for-slot');
  assert.deepEqual(f.state.issue.labels.slice(-2), ['slot:S12','state:ready']);
  assert.match(f.state.issue.body, /^S1:/);
  assert.equal((await f.run(opts)).workOrder, 'existing-issue-needs-S01-review');
  assert.equal(f.calls.filter(x => x.method === 'POST' && x.path === 'issues').length, 1);
  assert.ok(f.calls.every(x => !x.path.includes('dispatch') && !x.path.includes('git/refs')));
});

// D5681 part 2: the Worker files with the same marker from its own ledger. One episode, one issue.
test('an issue the Worker already filed, open or closed, stops a second one; so does history that is not read in full', async t => {
  const f = fixture(t);
  const theirs = { number: 40, state: 'closed', user: { login: 'worker[bot]' }, body: prepare(input).issue.body };
  f.state.filed = () => [theirs];
  assert.equal((await f.run()).state, 'already-filed-or-incomplete-history');
  f.state.filed = path => (/page=2$/.test(path) ? [theirs] : Array.from({ length: 100 }, (_, i) => ({ number: i + 1, body: 'other' })));
  assert.equal((await f.run()).state, 'already-filed-or-incomplete-history', 'the second page is read');
  f.state.filed = () => Array.from({ length: 100 }, () => ({ body: 'other' }));
  assert.equal((await f.run()).state, 'already-filed-or-incomplete-history', 'a history longer than the bound is no answer');
  assert.equal(f.calls.filter(c => c.method === 'POST').length, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM filing').get().n, 0, 'no intent is left behind');
  f.state.filed = () => [{ ...theirs, pull_request: {} }, { number: 41, body: 'quotes ' + prepare(input).marker }];
  assert.equal((await f.run()).issue, 17, 'a pull request or a quoted marker is not the bug');
});

test('once production lets the Worker file section bugs, the operator files no first issue but still updates its own', async t => {
  const f = fixture(t);
  assert.equal((await f.run({ workerIsAuthority: true })).state, 'worker-files-section-bugs');
  assert.equal(f.calls.length, 0);
  await f.run();
  assert.equal((await f.run({ workerIsAuthority: true, input: { ...input, count: 9 } })).issue, 17);
  assert.equal(f.comments.length, 1);
  const vars = '[env.production.vars]\n';
  assert.equal(workerFiles(vars + 'A = "1"\nAXAL_SECTION_INCIDENT_GITHUB = "enabled"\n'), true);
  for (const off of ['', vars, vars + '# AXAL_SECTION_INCIDENT_GITHUB = "enabled"\n', vars + 'AXAL_SECTION_INCIDENT_GITHUB = "off"\n',
    vars + '[env.preview.vars]\nAXAL_SECTION_INCIDENT_GITHUB = "enabled"\n']) assert.equal(workerFiles(off), false, off);
});

test('the operator can name the episode as the Worker does, and both make the same marker', () => {
  const episode = 'request-0123456789abcdef01234567-20261223';
  const key = createHash('sha256').update(issueKeyInput('AxalNetwork/StudioOS', input.case, episode)).digest('hex');
  assert.equal(prepare({ ...input, episode }).marker, issueMarker(key));
  for (const bad of ['request-0123-20261223', episode + '\n', 'x' + episode, 'request-0123456789ABCDEF01234567-20261223']) {
    assert.throws(() => prepare({ ...input, episode: bad }), /Invalid episode/, bad);
  }
  assert.match(readFileSync(new URL('../../cloudflare-worker/src/services/sectionIncidentRequestProducer.ts', import.meta.url), 'utf8'),
    /episodeId: `request-\$\{digest\.slice\(0, 24\)\}-\$\{day\}`/, 'the producer still writes that shape');
});

test('production does not hand filing to the Worker while no Worker code asks for a bug', () => {
  // With the flag on the operator files nothing new (D5681-p2), and linkSectionIncidentIssue has no caller yet:
  // turned on today, nobody would file. Whoever adds the caller may turn it on.
  const src = new URL('../../cloudflare-worker/src/', import.meta.url);
  const called = readdirSync(src, { recursive: true }).filter((f) => f.endsWith('.ts') && !f.endsWith('services/sectionIncidentIssue.ts'))
    .some((f) => /linkSectionIncidentIssue\(/.test(readFileSync(new URL(f, src), 'utf8')));
  assert.ok(called || !workerFiles(readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8')));
});
