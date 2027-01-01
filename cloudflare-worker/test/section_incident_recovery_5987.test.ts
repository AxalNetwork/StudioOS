// D5987: recovery needs a later deployed version AND fresh healthy evidence for the same operation.
// Slack and GitHub are faked through a mocked fetch; deployments come from fake Cloudflare API pages
// fed through the real D5673 reconciler into the real store. Nothing reaches a live service.
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { readFileSync } from 'node:fs';
import type { Env } from '../src/types';
import { makeD1 } from './_d1_sqlite.mjs';
import { drainSectionIncidents, enqueueSectionIncident } from '../src/services/sectionIncidentOutbox';
import { linkSectionIncidentIssue, syncSectionIncidentIssues } from '../src/services/sectionIncidentIssue';
import {
  decideSectionIncidentRecovery, evaluateSectionIncidentRecoveries, readActiveDeployment, RECOVERY_EVIDENCE_FRESH_MS,
  type HealthEvidence,
} from '../src/services/sectionIncidentRecovery';
import { reconcileCfScript, type ReadCfApi } from '../src/services/cloudflareDeployments';
import { d1CfSourceStore } from '../src/services/cloudflareSourceStore';

const section = 'axalvc-all-learning';
const channel = 'CPRIVATE0001';
const team = 'TTEST00001';
const root = '1794000000.000001';
const fingerprint = 'server_operation-0123456789abcdef0123456789abcdef';
const T0 = Date.UTC(2026, 11, 5);
const at = (minutes: number) => T0 + minutes * 60_000;
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const migration = (name: string) => readFileSync(new URL(`../sql/migrations/${name}`, import.meta.url), 'utf8');
const RECOVERY_MIGRATION = '202612051032_5987_section_incident_recovery.sql';
const SWEEP_MIGRATION = '202612151207_10446_section_incident_recovery_sweep.sql';

type Deploy = { id: string; created_on: string; source: string; versions: { version_id: string; percentage: number }[] };

/** Evidence that answers for whichever operation is asked about. */
const EVERY = 'every-operation';

function fixture(t: TestContext) {
  const { DB, db } = makeD1(migration('202611121040_5673_cloudflare_source_receipts.sql')
    + migration('202611141540_5979_section_incident_outbox.sql') + migration('202611160958_5984_section_incident_issue.sql')
    + migration(RECOVERY_MIGRATION) + migration(SWEEP_MIGRATION)
    + migration('202612231540_5679_section_incident_version_order.sql'));
  t.after(() => db.close());
  t.mock.method(console, 'warn', () => {});
  const env = { DB, SLACK_BOT_TOKEN: 'fixture', AXAL_SECTION_SLACK_TEAM_ID: team,
    AXAL_SECTION_SLACK_CHANNELS: JSON.stringify({ [section]: channel }),
    GITHUB_ACCESS_TOKEN: 'fixture-token', GITHUB_REPO_OWNER: 'fixture-owner', GITHUB_REPO_NAME: 'fixture-repo',
    AXAL_SECTION_INCIDENT_GITHUB: 'enabled' } as unknown as Env;

  // Fake Slack and GitHub.
  const posts: Array<{ channel: string; text: string; thread_ts?: string }> = [];
  const github: Array<{ method: string; path: string; raw: string }> = [];
  const comments: Array<{ body: string }> = [];
  let issue: Record<string, unknown> | null = null;
  let issuesCreated = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit = {}) => {
    const parsed = new URL(url);
    if (parsed.host === 'slack.com') {
      if (parsed.pathname === '/api/auth.test') return Response.json({ ok: true, team_id: team, bot_id: 'BTEST00001' });
      if (parsed.pathname === '/api/users.conversations') return Response.json({ ok: true, channels: [{ id: channel, name: section,
        is_channel: true, is_private: true, is_archived: false, is_shared: false, is_ext_shared: false, is_pending_ext_shared: false }] });
      assert.equal(parsed.pathname, '/api/chat.postMessage');
      posts.push(JSON.parse(String(init.body)));
      return Response.json({ ok: true, channel, ts: posts.length === 1 ? root : `1794000000.${String(posts.length).padStart(6, '0')}` });
    }
    assert.equal(parsed.host, 'api.github.com');
    const path = parsed.pathname.replace('/repos/fixture-owner/fixture-repo', '');
    const raw = typeof init.body === 'string' ? init.body : '';
    const method = init.method ?? 'GET';
    github.push({ method, path, raw });
    if (method === 'POST' && path === '/issues') {
      issuesCreated += 1;
      issue = { number: 17, state: 'open', ...JSON.parse(raw) };
      return Response.json(issue, { status: 201 });
    }
    if (method === 'POST' && path === '/issues/17/comments') {
      comments.push({ body: JSON.parse(raw).body });
      return Response.json({ id: comments.length }, { status: 201 });
    }
    if (method === 'GET' && path === '/issues') return Response.json([]); // D5681-p2: no earlier bug
    if (method === 'GET' && path === '/issues/17/comments') return Response.json(comments);
    if (method === 'GET' && path === '/issues/17') return Response.json(issue);
    throw new Error(`unexpected GitHub call ${method} ${path}`);
  });

  // Fake Cloudflare deployment events, read by the real D5673 reconciler into the real store.
  const deploys: Deploy[] = [];
  const uploads: Array<{ id: string; metadata: { created_on: string; source: string } }> = [];
  let nextDeploy = 1;
  const readApi: ReadCfApi = async (path, q) => {
    const until = typeof q.until === 'string' ? Date.parse(q.until) : Infinity;
    if (path.endsWith('/deployments')) {
      const rows = [...deploys].filter(d => Date.parse(d.created_on) <= until).reverse();
      const page = Number(q.page), limit = Number(q.per_page);
      return { result: { deployments: rows.slice((page - 1) * limit, page * limit) }, result_info: { total_pages: Math.ceil(rows.length / limit) } };
    }
    const rows = [...uploads].sort((a, b) => Date.parse(b.metadata.created_on) - Date.parse(a.metadata.created_on));
    return { result: { items: rows }, result_info: { total_pages: 1 } };
  };
  const store = d1CfSourceStore(DB);
  const deploy = (minutes: number, versions: Record<number, number>) => {
    for (const v of Object.keys(versions)) {
      if (!uploads.some(u => u.id === uid(10_000 + Number(v)))) upload(minutes, Number(v));
    }
    deploys.push({ id: uid(nextDeploy++), created_on: new Date(at(minutes)).toISOString(), source: 'wrangler',
      versions: Object.entries(versions).map(([v, percentage]) => ({ version_id: uid(10_000 + Number(v)), percentage })) });
  };
  const upload = (minutes: number, version: number) => {
    uploads.push({ id: uid(10_000 + version), metadata: { created_on: new Date(at(minutes)).toISOString(), source: 'api' } });
  };
  const observeDeploys = async (minutes: number) => {
    const result = await reconcileCfScript({ script: 'studioos', now: at(minutes), readApi, store });
    assert.equal(result.state, 'observed');
  };

  // Fake healthy-evidence source.
  let evidence: HealthEvidence | Error = { state: 'none' };
  let onRead: (() => Promise<void>) | null = null;
  let reads = 0;
  let failOnRead: number | null = null;
  const source = { latest: async (fp: string) => {
    reads += 1;
    if (failOnRead === reads) { failOnRead = null; throw new Error('evidence store down'); }
    if (onRead) { const hook = onRead; onRead = null; await hook(); }
    if (evidence instanceof Error) throw evidence;
    if (evidence.state === 'healthy' && evidence.fingerprint === EVERY) return { ...evidence, fingerprint: fp };
    return evidence;
  } };

  const occur = (eventId: string, minutes: number, episodeId = 'episode-1', fp = fingerprint) => {
    const tasks: Promise<unknown>[] = [];
    enqueueSectionIncident(env, { waitUntil: task => tasks.push(task) },
      { episodeId, eventId, fingerprint: fp, section, kind: 'occurrence', at: at(minutes) });
    return Promise.all(tasks);
  };
  const observe = (eventId: string, kind: 'recovery') => {
    const tasks: Promise<unknown>[] = [];
    enqueueSectionIncident(env, { waitUntil: task => tasks.push(task) },
      { episodeId: 'episode-1', eventId, fingerprint, section, kind, at: at(0) });
    return Promise.all(tasks);
  };
  return {
    env, db, posts, github, comments, deploys, deploy, upload, observeDeploys, occur, observe,
    issuesCreated: () => issuesCreated, closeIssue: () => { if (issue) issue.state = 'closed'; },
    healthy: (minutes: number, fp = fingerprint) => { evidence = { state: 'healthy', fingerprint: fp, observedMs: at(minutes), samples: 3 }; },
    noEvidence: () => { evidence = { state: 'none' }; },
    unreadable: () => { evidence = new Error('evidence store down'); },
    failRead: (read: number) => { failOnRead = read; },
    duringRead: (hook: () => Promise<void>) => { onRead = hook; },
    decide: (minutes: number) => decideSectionIncidentRecovery(env, 'episode-1', source, new Date(at(minutes))),
    pass: (minutes: number) => evaluateSectionIncidentRecoveries(env, source, new Date(at(minutes))),
    drain: (minutes: number) => drainSectionIncidents(env, new Date(at(minutes))),
    sync: (minutes: number) => syncSectionIncidentIssues(env, new Date(at(minutes))),
    link: (minutes: number) => linkSectionIncidentIssue(env, { episodeId: 'episode-1', caseId: 'learning-discovery',
      classification: 'ordinary-ui-regression' }, new Date(at(minutes))),
    row: () => db.prepare('SELECT * FROM section_incident_outbox').get() as Record<string, any>,
    rows: () => db.prepare('SELECT * FROM section_incident_outbox').all() as Record<string, any>[],
  };
}

/** An open, posted and linked episode, opened at minute 0 on deployed version 1 (deployed at minute -60). */
async function opened(t: TestContext) {
  const f = fixture(t);
  f.deploy(-60, { 1: 100 });
  await f.observeDeploys(-30);
  await f.occur('a', 0);
  await f.drain(1);
  assert.equal((await f.link(2)).state, 'filed');
  assert.equal(f.posts.length, 1);
  return f;
}
const recoveryPosts = (f: ReturnType<typeof fixture>) => f.posts.filter(p => p.text.startsWith('Incident recovered'));

test('a closed GitHub issue does not recover the episode, even with healthy evidence', async t => {
  const f = await opened(t);
  f.closeIssue();
  await f.observeDeploys(20);
  f.healthy(25);
  assert.deepEqual(await f.decide(30), { state: 'open', reason: 'no_later_deployment' });
  await f.sync(30);
  await f.drain(31);
  assert.equal(f.row().is_open, 1);
  assert.equal(f.row().recovered, 0);
  assert.equal(recoveryPosts(f).length, 0);
});

test('a merged PR (a new version uploaded but not deployed) does not recover the episode', async t => {
  const f = await opened(t);
  f.upload(10, 2);
  await f.observeDeploys(20);
  f.healthy(25);
  assert.deepEqual(await f.decide(30), { state: 'open', reason: 'no_later_deployment' });
  assert.equal(f.row().is_open, 1);
  const active = await readActiveDeployment(f.env.DB);
  assert.ok(active.ok && active.active.version === uid(10_001), 'the uploaded version is not the deployed one');
});

test('a producer "recovery" observation alone does not recover the episode', async t => {
  const f = await opened(t);
  await f.observe('said-recovered', 'recovery');
  await f.drain(5);
  assert.equal(f.row().is_open, 1);
  assert.equal(f.row().recovered, 0);
  assert.equal(recoveryPosts(f).length, 0);
});

test('a deploy with no healthy evidence does not recover the episode', async t => {
  const f = await opened(t);
  f.deploy(10, { 2: 100 });
  await f.observeDeploys(20);
  f.noEvidence();
  assert.deepEqual(await f.decide(30), { state: 'open', reason: 'no_healthy_evidence' });
  assert.equal(f.row().is_open, 1);
  assert.deepEqual(JSON.parse(f.row().recovery_check), { state: 'open', reason: 'no_healthy_evidence' });
});

test('healthy evidence from before the deploy, or stale, or for another operation, does not recover it', async t => {
  const f = await opened(t);
  f.deploy(10, { 2: 100 });
  await f.observeDeploys(20);
  f.healthy(9);
  assert.deepEqual(await f.decide(15), { state: 'open', reason: 'evidence_before_deploy' });
  f.healthy(10);
  assert.deepEqual(await f.decide(15), { state: 'open', reason: 'evidence_before_deploy' }, 'the deploy instant itself is not after it');
  f.healthy(11);
  assert.deepEqual(await f.decide(11 + RECOVERY_EVIDENCE_FRESH_MS / 60_000 + 1), { state: 'open', reason: 'evidence_stale' });
  f.healthy(12, 'server_operation-ffffffffffffffffffffffffffffffff');
  assert.deepEqual(await f.decide(13), { state: 'open', reason: 'evidence_other_operation' });
  await f.occur('b', 14);
  f.healthy(13);
  assert.deepEqual(await f.decide(15), { state: 'open', reason: 'evidence_before_last_occurrence' });
  assert.equal(f.row().is_open, 1);
});

test('evidence that cannot be read leaves the episode open with its state unknown', async t => {
  const f = await opened(t);
  f.deploy(10, { 2: 100 });
  await f.observeDeploys(20);
  f.unreadable();
  assert.deepEqual(await f.decide(25), { state: 'unknown', missing: ['evidence_unreadable'] });
  assert.equal(f.row().is_open, 1);
  assert.deepEqual(JSON.parse(f.row().recovery_check), { state: 'unknown', missing: ['evidence_unreadable'] });
  await f.drain(26);
  assert.equal(recoveryPosts(f).length, 0);
});

test('a later deploy and fresh healthy evidence recover it once: one Slack reply with the version, one public note', async t => {
  const f = await opened(t);
  f.closeIssue();
  f.deploy(10, { 2: 100 });
  await f.observeDeploys(20);
  f.healthy(22);
  const decision = await f.decide(25);
  assert.deepEqual(decision, { state: 'recovered', deploymentId: f.deploys[1].id, version: uid(10_002), evidenceMs: at(22) });
  assert.deepEqual(await f.decide(26), { state: 'not_open' }, 'a second decision records nothing');
  assert.deepEqual(await f.pass(26), { recovered: 0, open: 0, unknown: 0, not_open: 0, not_found: 0, raced: 0 });
  for (const minute of [27, 45, 60, 90]) await f.drain(minute);
  assert.deepEqual(recoveryPosts(f).map(p => [p.channel, p.thread_ts, p.text]),
    [[channel, root, `Incident recovered. Deployed version: ${uid(10_002)}.`]]);
  const row = f.row();
  assert.equal(row.recovered, 1);
  assert.equal(row.recovery_posted, 1);
  assert.equal(row.recovered_version, uid(10_002));
  assert.equal(row.recovered_deployment, f.deploys[1].id);
  assert.equal(row.state, 'delivered');

  // Two passes at once (overlapping crons): the claim fences the second, so one note.
  await Promise.all([f.sync(30), f.sync(30)]);
  await f.sync(31);
  const notes = f.comments.filter(c => c.body.startsWith('Recovered:'));
  assert.equal(notes.length, 1);
  assert.equal(notes[0].body.split('\n')[0],
    'Recovered: a later release is deployed and the affected operation has reported healthy results since.');
  for (const call of f.github) {
    for (const secret of [channel, root, 'episode-1', fingerprint, section, uid(10_002), f.deploys[1].id, 'slack.com', 'http']) {
      assert.ok(!call.raw.includes(secret), `${secret} reached GitHub in ${call.method} ${call.path}`);
    }
  }
});

test('a recurrence after recovery reopens the same episode, thread and issue, and can recover again', async t => {
  const f = await opened(t);
  f.deploy(10, { 2: 100 });
  await f.observeDeploys(20);
  f.healthy(22);
  assert.equal((await f.decide(25)).state, 'recovered');
  await f.drain(26);
  await f.sync(27);

  // The producer's episode id carries the day; the next day's failure is the same operation.
  await f.occur('next-day', 24 * 60, 'episode-next-day');
  assert.equal(f.rows().length, 1);
  assert.equal(f.row().episode_id, 'episode-1');
  assert.equal(f.row().is_open, 1);
  assert.equal(f.row().opened_ms, at(24 * 60));
  await f.drain(24 * 60 + 1);
  assert.deepEqual(f.posts.at(-1), { channel, thread_ts: root, text: 'Incident recurred. Recorded occurrences: 2.' });
  await f.sync(24 * 60 + 2);
  assert.equal(f.issuesCreated(), 1);
  assert.equal(f.row().github_issue, 17);

  f.healthy(24 * 60 + 5);
  assert.deepEqual(await f.decide(24 * 60 + 6), { state: 'unknown', missing: ['deployments_not_observed_since_opening'] });
  await f.observeDeploys(24 * 60 + 6);
  assert.deepEqual(await f.decide(24 * 60 + 7), { state: 'open', reason: 'no_later_deployment' }, 'the old deploy does not count twice');
  f.deploy(24 * 60 + 10, { 3: 100 });
  await f.observeDeploys(24 * 60 + 20);
  f.healthy(24 * 60 + 21);
  assert.equal((await f.decide(24 * 60 + 22)).state, 'recovered');
  await f.drain(24 * 60 + 23);
  await f.sync(24 * 60 + 24);
  assert.deepEqual(recoveryPosts(f).map(p => [p.thread_ts, p.text]), [
    [root, `Incident recovered. Deployed version: ${uid(10_002)}.`],
    [root, `Incident recovered. Deployed version: ${uid(10_003)}.`],
  ]);
  assert.equal(f.comments.filter(c => c.body.startsWith('Recovered:')).length, 2);
  assert.equal(f.row().recovered, 2);
});

test('a recurrence before the recovery reply is sent drops that reply and posts the recurrence', async t => {
  const f = await opened(t);
  f.deploy(10, { 2: 100 });
  await f.observeDeploys(20);
  f.healthy(22);
  assert.equal((await f.decide(25)).state, 'recovered');
  await f.occur('b', 26);
  for (const minute of [27, 45]) await f.drain(minute);
  assert.equal(recoveryPosts(f).length, 0);
  assert.equal(f.posts.at(-1)!.text, 'Incident recurred. Recorded occurrences: 2.');
  assert.equal(f.row().is_open, 1);
});

// D5679 part 3: the write of an occurrence can arrive after the recovery it preceded.
test('a late occurrence from before the healthy evidence is counted and does not reopen; one since that evidence does', async t => {
  const f = await opened(t);
  f.deploy(10, { 2: 100 });
  await f.observeDeploys(20);
  f.healthy(22);
  assert.equal((await f.decide(25)).state, 'recovered');
  await f.drain(26);
  assert.equal(recoveryPosts(f).length, 1);
  await f.occur('late', 15);
  assert.deepEqual([f.row().is_open, f.row().occurrence_total, f.row().opened_ms], [0, 2, at(0)]);
  await f.drain(45);
  assert.equal(f.posts.at(-1)!.text, 'Earlier occurrence reported after the recovery. Recorded occurrences: 2.');
  // Observed after the evidence and before the decision: the recovery was wrong.
  await f.occur('contradicts', 24);
  assert.deepEqual([f.row().is_open, f.row().opened_ms], [1, at(24)]);
  await f.drain(65);
  assert.equal(f.posts.at(-1)!.text, 'Incident recurred. Recorded occurrences: 3.');
});

test('an occurrence written while the decision runs keeps the episode open', async t => {
  const f = await opened(t);
  f.deploy(10, { 2: 100 });
  await f.observeDeploys(20);
  f.healthy(22);
  f.duringRead(() => f.occur('during', 21).then(() => undefined));
  assert.deepEqual(await f.decide(25), { state: 'raced' });
  assert.equal(f.row().is_open, 1);
  assert.equal(f.row().recovered, 0);
});

test('a rollback to the version the episode opened on does not recover it', async t => {
  const f = await opened(t);
  f.deploy(10, { 2: 100 });
  f.deploy(12, { 1: 100 });
  await f.observeDeploys(20);
  f.healthy(22);
  assert.deepEqual(await f.decide(25), { state: 'open', reason: 'same_version_as_opening' });
});

test('when the deployment store cannot identify the active version, the decision records exactly what is missing', async t => {
  await t.test('never observed', async t => {
    const f = fixture(t);
    await f.occur('a', 0);
    f.healthy(5);
    assert.deepEqual(await f.decide(10), { state: 'unknown', missing: ['active_deployment_unrecorded'] });
    assert.deepEqual(JSON.parse(f.row().recovery_check), { state: 'unknown', missing: ['active_deployment_unrecorded'] });
    assert.equal(f.row().is_open, 1);
  });
  await t.test('split traffic', async t => {
    const f = await opened(t);
    f.deploy(10, { 1: 50, 2: 50 });
    await f.observeDeploys(20);
    f.healthy(22);
    assert.deepEqual(await f.decide(25), { state: 'unknown', missing: ['active_version_not_single'] });
  });
  await t.test('the active deployment has no receipt', async t => {
    const f = await opened(t);
    f.deploy(10, { 2: 100 });
    await f.observeDeploys(20);
    f.db.prepare(`DELETE FROM cf_source_receipts WHERE json_extract(receipt_json, '$.occurred_ms') = ?`).run(at(10));
    f.healthy(22);
    assert.deepEqual(await f.decide(25), { state: 'unknown', missing: ['active_deployment_receipt_missing'] });
  });
  await t.test('deployments not observed since the episode opened', async t => {
    const f = fixture(t);
    f.deploy(-60, { 1: 100 });
    await f.observeDeploys(-30);
    await f.occur('a', 0);
    f.healthy(5);
    assert.deepEqual(await f.decide(10), { state: 'unknown', missing: ['deployments_not_observed_since_opening'] });
  });
  await t.test('the deployment the episode opened on is not recorded', async t => {
    const f = fixture(t);
    await f.occur('a', 0);
    f.deploy(10, { 2: 100 });
    await f.observeDeploys(20);
    f.healthy(22);
    assert.deepEqual(await f.decide(25), { state: 'unknown', missing: ['opening_deployment_unrecorded'] });
  });
  await t.test('the order of deployments since opening is not known', async t => {
    const f = await opened(t);
    f.deploy(10, { 2: 100 });
    f.deploy(10, { 3: 100 });
    await f.observeDeploys(20);
    f.healthy(22);
    assert.deepEqual(await f.decide(25), { state: 'unknown', missing: ['deployment_history_gap'] });
  });
  await t.test('an episode stored before this change has no opening time', async t => {
    const f = await opened(t);
    f.db.prepare('UPDATE section_incident_outbox SET opened_ms = NULL').run();
    assert.deepEqual(await f.decide(25), { state: 'unknown', missing: ['opening_time_unrecorded'] });
  });
  await t.test('the store cannot be read', async t => {
    const f = await opened(t);
    f.db.exec('DROP TABLE cf_source_receipts');
    assert.deepEqual(await f.decide(25), { state: 'unknown', missing: ['deployment_store_unreadable'] });
  });
});

test('a deployment change during the evidence read leaves the episode open and posts no recovery', async t => {
  const f = await opened(t);
  f.deploy(10, { 2: 100 });
  await f.observeDeploys(20);
  f.healthy(22);
  f.duringRead(async () => {
    f.deploy(23, { 3: 100 });
    await f.observeDeploys(24);
  });
  assert.deepEqual(await f.decide(25), { state: 'raced' });
  assert.equal(f.row().is_open, 1);
  assert.equal(f.row().recovered, 0);
  await f.drain(26);
  assert.equal(recoveryPosts(f).length, 0);
});

test('a cursor rewrite with the same active deployment still recovers', async t => {
  const f = await opened(t);
  f.deploy(10, { 2: 100 });
  await f.observeDeploys(20);
  f.healthy(22);
  f.duringRead(async () => {
    f.db.prepare('UPDATE cf_source_cursors SET revision = revision + 1').run();
  });
  const decision = await f.decide(25);
  assert.equal(decision.state, 'recovered');
  assert.equal(f.row().recovered_version, uid(10_002));
});

test('the sweep reaches the twenty-first open episode, and an inserted episode does not skip it', async t => {
  const f = fixture(t);
  for (let i = 1; i <= 21; i += 1) await f.occur(`open-${i}`, 0, `episode-${String(i).padStart(2, '0')}`, `operation-${i}`);
  assert.deepEqual(await f.pass(1), { recovered: 0, open: 0, unknown: 20, not_open: 0, not_found: 0, raced: 0 });
  let rows = f.rows();
  assert.equal(rows.filter(r => r.recovery_swept_ms != null).length, 20);
  assert.equal(rows.find(r => r.episode_id === 'episode-21')!.recovery_swept_ms, null);
  await f.occur('open-new', 1, 'episode-new', 'operation-new');
  assert.deepEqual(await f.pass(2), { recovered: 0, open: 0, unknown: 20, not_open: 0, not_found: 0, raced: 0 });
  rows = f.rows();
  assert.equal(rows.length, 22);
  assert.equal(rows.filter(r => r.recovery_swept_ms != null).length, 22);
  assert.ok(rows.find(r => r.episode_id === 'episode-21')!.recovery_swept_ms != null);
  assert.ok(rows.find(r => r.episode_id === 'episode-new')!.recovery_swept_ms != null);
});

test('an evidence failure marks that episode visited and the next pass still reaches it', async t => {
  const f = fixture(t);
  f.deploy(-60, { 1: 100 });
  await f.observeDeploys(-30);
  for (let i = 1; i <= 5; i += 1) await f.occur(`evidence-${i}`, 0, `episode-${String(i).padStart(2, '0')}`, `operation-${i}`);
  f.deploy(10, { 2: 100 });
  await f.observeDeploys(20);
  f.healthy(22, EVERY);
  f.failRead(3);
  assert.deepEqual(await f.pass(25), { recovered: 4, open: 0, unknown: 1, not_open: 0, not_found: 0, raced: 0 });
  let rows = f.rows();
  assert.equal(rows.filter(r => r.recovery_swept_ms != null).length, 5);
  assert.equal(rows.find(r => r.episode_id === 'episode-03')!.is_open, 1);
  assert.deepEqual(JSON.parse(rows.find(r => r.episode_id === 'episode-03')!.recovery_check), { state: 'unknown', missing: ['evidence_unreadable'] });
  f.healthy(23, EVERY);
  assert.deepEqual(await f.pass(26), { recovered: 1, open: 0, unknown: 0, not_open: 0, not_found: 0, raced: 0 });
  rows = f.rows();
  assert.equal(rows.find(r => r.episode_id === 'episode-03')!.is_open, 0);
  assert.equal(rows.find(r => r.episode_id === 'episode-03')!.recovered_version, uid(10_002));
});

test('one source of deployment truth: the recovery adds no deployment table and reads only the D5673 store', () => {
  const sql = migration(RECOVERY_MIGRATION);
  assert.doesNotMatch(sql, /CREATE\s+TABLE/i);
  const source = readFileSync(new URL('../src/services/sectionIncidentRecovery.ts', import.meta.url), 'utf8');
  const tables = new Set([...source.matchAll(/\b(?:FROM|UPDATE|INTO)\s+([a-z_]+)/g)].map(m => m[1]));
  assert.deepEqual([...tables].sort(), ['cf_source_cursors', 'cf_source_receipts', 'section_incident_outbox']);
});
