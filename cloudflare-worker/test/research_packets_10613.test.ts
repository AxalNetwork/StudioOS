/**
 * D10613 part 2 (#10613): the decision packet. Its producer freezes versions, the named reviewer accepts, returns or
 * declines the one in front of them, and the recipient reads a summary. Runs the real routes on the migrated schema.
 * Every person, fund and note is made up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { openSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { packetNamedRouter, packetProducerRouter } from '../src/routes/research_packets.ts';
import { compareItems } from '../src/services/researchPackets.ts';

const app = new Hono().route('/api/research/projects', packetProducerRouter).route('/api/research/packets', packetNamedRouter);
app.onError((e, c) => c.json({ error: e.message }, e.message === 'Unauthorized' ? 401 : 500));
const SECRET = ['unit', 'test', '10613', 'synthetic', 'seed'].join('-');
// 703 and 707 are the venture's co-founder and second founder account; 712 is a second accepted co-founder.
const OWNER = 701, REVIEWER = 703, ADVISOR = 704, STRANGER = 706, RECIPIENT = 707, OTHER = 712;
const NOTE = 'PRODUCER_NOTE_MARK called the partner', REASON = 'RETURN_REASON_MARK confirm it is still deploying';
const evidence = (key: string, over = {}) => ({ key, kind: 'evidence', title: `Fund ${key}`, body: `Why ${key}`, source_label: `${key} site`, source_date: '2026-12-09', gap: null, ...over });
const DRAFT = { report_version: 1, summary: 'Five seed investors fit.', next_action: 'Ask Fund a for a call.', work_minutes: 200,
  items: [evidence('a'), evidence('b', { gap: 'Fund size not recorded' }), { key: 'c', kind: 'assumption', body: 'The round closes in six months.' },
    { key: 'd', kind: 'question', body: 'Is Fund b deploying?', owner_user_id: OWNER, due_on: '2026-12-18' }] };

function fixture(t: any) {
  const db = openSchema();
  t.after(() => db.close());
  db.exec(`INSERT INTO founders(id,name,email) VALUES(3,'Fixture','owner@example.test'),(5,'Co','co@example.test'),(6,'Stranger','s@example.test');
    INSERT INTO users(id,email,name,role,founder_id,is_active) VALUES
      (701,'a@example.test','[Producer]','founder',3,1),(703,'c@example.test','[Reviewer]','founder',5,1),(704,'d@example.test','[Advisor]','founder',5,1),
      (706,'f@example.test','[Stranger]','founder',6,1),(707,'g@example.test','[Recipient]','founder',3,1),(712,'l@example.test','[Other]','founder',5,1);
    INSERT INTO projects(id,uid,name,founder_id) VALUES(81,'venture-a','A',3);
    INSERT INTO project_members(project_id,user_id,role,status) VALUES(81,703,'cofounder','accepted'),(81,704,'advisor','accepted'),(81,712,'cofounder','accepted');
    INSERT INTO research_projects(id,uid,owner_user_id,title,question,objective,created_by) VALUES(9,'study-one',701,'[Study]','Which five seed investors first?','O',701),
      (10,'study-two',706,'[Other study]','Q','O',706);
    INSERT INTO research_studies(project_id,owner_user_id,product,venture_project_id,created_by) VALUES(9,701,'Tool',81,701);
    INSERT INTO research_study_reports(id,uid,project_id,version,part_count,bytes,taken_by) VALUES(1,'report-one',9,1,1,2,701);`);
  const objects = new Map<string, string>();
  const FILES = { put: async (k: string, v: string) => { objects.set(k, v); return { key: k }; }, delete: async (k: string) => { objects.delete(k); },
    get: async (k: string) => (objects.has(k) ? { text: async () => objects.get(k)! } : null) };
  const env: any = { DB: d1Over(db), FILES, JWT_SECRET: SECRET, ENVIRONMENT: 'development' };
  async function req(path: string, opts: { method?: string; body?: any; who?: number; support?: boolean } = {}) {
    const token = await new SignJWT({ user_id: opts.who ?? OWNER, role: 'founder', ...(opts.support ? { impersonated_by: 9000 } : {}) })
      .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await app.request(path, { method: opts.method ?? (opts.body ? 'POST' : 'GET'), headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      ...(opts.body ? { body: JSON.stringify(opts.body) } : {}) }, env);
    const text = await res.text();
    return { status: res.status, body: JSON.parse(text), text };
  }
  const base = '/api/research/projects/study-one/study/packets';
  const ok = async (p: ReturnType<typeof req>, status = 200) => { const r = await p; assert.equal(r.status, status, r.text); return r.body; };
  const create = (over = {}) => req(base, { body: { title: 'Investor shortlist', purpose: 'Choose who to approach', reviewer_user_id: REVIEWER, recipient_user_id: RECIPIENT,
    rubric: ['Every investor fits', 'Every reason is dated', 'Gaps have an owner'], ...over } });
  const rev = (uid: string) => Number((db.prepare('SELECT revision FROM research_packets WHERE uid = ?').get(uid) as any).revision);
  const write = (uid: string, path: string, body: any, method = 'POST', who = OWNER) => req(`${base}/${uid}/${path}`, { method, who, body: { ...body, expected_revision: rev(uid) } });
  /** A packet with its draft saved and its first version frozen. */
  const frozen = async (draft: any = DRAFT, over = {}) => {
    const { uid } = await ok(create(over), 201);
    await ok(write(uid, 'draft', { draft }, 'PUT'));
    await ok(write(uid, 'versions', {}), 201);
    return uid as string;
  };
  const decide = (uid: string, body: any, who = REVIEWER, support = false) => req(`/api/research/packets/${uid}/decision`, { who, support, body: { version: 1, kind: 'accept', rubric_met: [0, 1, 2], request_id: 'request-0001', ...body } });
  const back = { kind: 'return', item_key: 'b', reason: REASON, next_owner_user_id: OWNER };
  const read = (uid: string, who = REVIEWER, path = '') => req(`/api/research/packets/${uid}${path}`, { who });
  const count = (table: string) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n);
  return { db, env, objects, req, base, ok, create, write, frozen, decide, back, read, count, rev };
}
const code = (r: { status: number; body: any }) => [r.status, r.body.error];

test('the reviewer reads the frozen version and accepts it once; a replay answers with the same receipt', async (t) => {
  const f = fixture(t);
  const uid = await f.frozen();
  assert.deepEqual((await f.ok(f.req('/api/research/packets', { who: REVIEWER }))).packets.map((p: any) => [p.uid, p.as, p.version, p.verdict]), [[uid, 'reviewer', 1, null]]);
  const seen = await f.ok(f.read(uid));
  assert.equal(seen.version.question, 'Which five seed investors first?');
  assert.deepEqual(seen.items.map((i: any) => [i.key, i.kind, i.source_date, i.gap, i.owner_name]),
    [['a', 'evidence', '2026-12-09', null, null], ['b', 'evidence', '2026-12-09', 'Fund size not recorded', null], ['c', 'assumption', null, null, null], ['d', 'question', null, null, '[Producer]']]);
  assert.equal(seen.locked, null);
  const first = await f.decide(uid, {});
  assert.equal(first.status, 201, first.text);
  const again = await f.decide(uid, {});
  assert.deepEqual([again.status, again.body.replay, again.body.decision.receipt_uid], [200, true, first.body.decision.receipt_uid]);
  // A new request, and the old id with other words, make no second receipt either.
  const fresh = await f.decide(uid, { request_id: 'request-0002' });
  assert.deepEqual([...code(fresh), fresh.body.decision.receipt_uid], [409, 'already_decided', first.body.decision.receipt_uid]);
  assert.deepEqual(code(await f.decide(uid, f.back)), [409, 'request_id_reused']);
  assert.equal(f.count('research_packet_decisions'), 1);
});

test('two identical sends at the same moment make one receipt and both read it', async (t) => {
  const f = fixture(t);
  const uid = await f.frozen();
  const [a, b] = await Promise.all([f.decide(uid, {}), f.decide(uid, {})]);
  assert.deepEqual([a.status, b.status].sort(), [200, 201]);
  assert.equal(a.body.decision.receipt_uid, b.body.decision.receipt_uid);
  assert.equal(f.count('research_packet_decisions'), 1);
});

test('the reviewer may write their minutes with the decision: stored as written, blank stays null (D10615)', async (t) => {
  const f = fixture(t);
  const uid = await f.frozen();
  for (const review_minutes of ['30', -1, 1.5, 100001]) assert.deepEqual(code(await f.decide(uid, { review_minutes })), [400, 'review_minutes_invalid'], String(review_minutes));
  assert.equal(f.count('research_packet_decisions'), 0);
  const r = await f.decide(uid, { review_minutes: 25 });
  assert.equal(r.status, 201);
  assert.equal('review_minutes' in r.body.decision, false, 'the receipt the producer also reads does not carry it');
  assert.deepEqual(code(await f.decide(uid, { review_minutes: 26 })), [409, 'request_id_reused']);
  const other = await f.frozen();
  await f.decide(other, { request_id: 'request-0003' });
  assert.deepEqual(f.db.prepare('SELECT review_minutes AS m FROM research_packet_decisions ORDER BY id').all().map((x: any) => x.m), [25, null]);
});

test('a decision never lands on a version or a reviewer that changed while the packet was open', async (t) => {
  const f = fixture(t);
  const uid = await f.frozen();
  await f.ok(f.write(uid, 'versions', {}), 201);
  const stale = await f.decide(uid, {});
  assert.deepEqual([...code(stale), stale.body.latest_version], [409, 'packet_version_stale', 2]);
  assert.match(stale.body.message, /Your decision on 1 was not applied/);
  await f.ok(f.write(uid, 'reviewer', { reviewer_user_id: OTHER }));
  const gone = await f.decide(uid, { version: 2 });
  assert.deepEqual([...code(gone), gone.body.reviewer_name], [409, 'packet_reassigned', '[Other]']);
  assert.deepEqual(code(await f.read(uid)), [409, 'packet_reassigned']);
  assert.deepEqual((await f.ok(f.req('/api/research/packets', { who: REVIEWER }))).packets, []);
  assert.equal(f.count('research_packet_decisions'), 0);
  assert.equal((await f.decide(uid, { version: 2 }, OTHER)).status, 201);
});

// The change commits after the route has read the packet and before its INSERT runs, so only the INSERT can refuse it.
const DECIDED = (request: string, then: string) => `INSERT INTO research_packet_decisions(uid,packet_id,version_id,reviewer_user_id,kind,rubric_met_json,request_id,request_sha256)
  SELECT 'race-decision',packet_id,id,703,'accept','[]','${request}',rendition_sha256 FROM research_packet_versions; ${then}`;
for (const [what, sql, want, left = 0] of [
  ['a newer version', `INSERT INTO research_packet_versions (uid,packet_id,version,report_id,title,purpose,recipient_user_id,rubric_json,rendition_key,rendition_sha256)
     SELECT 'race-version',packet_id,2,report_id,title,purpose,recipient_user_id,rubric_json,'k',rendition_sha256 FROM research_packet_versions WHERE version=1`, 'packet_version_stale'],
  ['a new reviewer', `UPDATE research_packet_reviewers SET ended_at=datetime('now'); INSERT INTO research_packet_reviewers(packet_id,reviewer_user_id) SELECT id,712 FROM research_packets`, 'packet_reassigned'],
  ['a reviewer who left the venture', "UPDATE project_members SET status='removed' WHERE user_id=703", 'packet_not_found'],
  ['a study linked elsewhere', 'UPDATE research_studies SET venture_project_id=NULL WHERE project_id=9', 'packet_not_found'],
  ['an archived study', "UPDATE research_projects SET status='archived', archived_at=datetime('now') WHERE id=9", 'project_archived'],
  ['a study moved to another venture', `INSERT INTO projects(id,uid,name,founder_id) VALUES(82,'venture-b','B',6);
     INSERT INTO project_members(project_id,user_id,role,status) VALUES(82,703,'cofounder','accepted'); UPDATE research_studies SET venture_project_id=82 WHERE project_id=9`, 'packet_changed'],
  ['a second decision on the version', DECIDED('other-request', ''), 'already_decided', 1],
  ['a request id used a moment before', DECIDED('request-0001', `INSERT INTO research_packet_reopenings(packet_id,decision_id,reason) SELECT packet_id,id,'r' FROM research_packet_decisions;`), 'request_id_reused', 1],
] as const) {
  test(`the decision's own write refuses ${what}`, async (t) => {
    const f = fixture(t);
    const uid = await f.frozen();
    const prepare = f.env.DB.prepare.bind(f.env.DB);
    let raced = false;
    f.env.DB.prepare = (q: string) => {
      if (!raced && q.startsWith('INSERT INTO research_packet_decisions')) { raced = true; f.db.exec(sql); }
      return prepare(q);
    };
    const r = await f.decide(uid, {});
    assert.ok(raced);
    assert.equal(r.body.error, want, r.text);
    assert.equal(f.count('research_packet_decisions'), left);
  });
}

test('five records stay apart, and the three StudioOS has no store for say Not recorded', async (t) => {
  const f = fixture(t);
  const uid = await f.frozen();
  const states = async () => Object.fromEntries(Object.entries((await f.ok(f.read(uid))).stages).map(([k, v]: any) => [k, v.state]));
  const rest = { buyer_acceptance: 'not_recorded', payment: 'not_recorded', investment_decision: 'not_recorded' };
  assert.deepEqual(await states(), { work: 'done', verdict: 'not_yet', ...rest });
  await f.decide(uid, {});
  assert.deepEqual(await states(), { work: 'done', verdict: 'accept', ...rest });
});

test('a return needs one of the version’s items, a reason and a next owner; a decline needs the last two', async (t) => {
  const f = fixture(t);
  const uid = await f.frozen();
  for (const [over, want] of [[{ item_key: null }, 'item_required'], [{ item_key: 'zz' }, 'item_required'], [{ reason: '  ' }, 'reason_required'], [{ next_owner_user_id: null }, 'next_owner_required'],
    [{ next_owner_user_id: STRANGER }, 'next_owner_required'], [{ next_owner_user_id: ADVISOR }, 'next_owner_required']] as const) {
    assert.deepEqual(code(await f.decide(uid, { ...f.back, ...over })), [400, want], JSON.stringify(over));
  }
  assert.deepEqual(code(await f.decide(uid, { kind: 'decline', next_owner_user_id: OWNER })), [400, 'reason_required']);
  assert.deepEqual(code(await f.decide(uid, { kind: 'decline', reason: 'Paused' })), [400, 'next_owner_required']);
  assert.equal(f.count('research_packet_decisions'), 0);
  const r = await f.decide(uid, f.back);
  assert.equal(r.status, 201, r.text);
  assert.deepEqual([r.body.decision.item, r.body.decision.reason, r.body.decision.next_owner_name], [{ key: 'b', title: 'Fund b' }, REASON, '[Producer]']);
  assert.deepEqual(code(await f.write(uid, 'reopen', { reason: 'x' })), [409, 'nothing_to_reopen']);
  // The correction loop: the producer changes the item and freezes version 2, and the time already spent is kept.
  const items = DRAFT.items.map((i) => (i.key === 'b' ? { ...i, gap: null, source_date: '2026-12-13' } : i)).filter((i) => i.key !== 'c').concat([evidence('e') as any]);
  await f.ok(f.write(uid, 'draft', { draft: { ...DRAFT, work_minutes: 180, items } }, 'PUT'));
  const made = await f.ok(f.write(uid, 'versions', {}), 201);
  assert.deepEqual([made.work, made.draft.work_minutes, made.versions.map((v: any) => v.version)], [{ minutes: 380, versions_without: 0 }, null, [2, 1]]);
  const diff = await f.ok(f.read(uid, REVIEWER, '/compare?with=1'));
  assert.deepEqual(diff.before.items.map((i: any) => [i.key, i.change]), [['a', 'unchanged'], ['b', 'changed'], ['c', 'removed'], ['d', 'unchanged']]);
  assert.deepEqual(diff.after.items.map((i: any) => [i.key, i.change, i.fields]), [['a', 'unchanged', []], ['b', 'changed', ['source_date', 'gap']], ['d', 'unchanged', []], ['e', 'added', []]]);
  assert.equal((await f.decide(uid, { version: 2, request_id: 'request-0002' })).status, 201);
});

test('reopening keeps the first receipt and the time, and lets the same version be decided again', async (t) => {
  const f = fixture(t);
  const uid = await f.frozen();
  assert.deepEqual(code(await f.write(uid, 'reopen', { reason: 'x' })), [409, 'nothing_to_reopen']);
  const receipt = (await f.decide(uid, {})).body.decision.receipt_uid;
  assert.deepEqual(code(await f.write(uid, 'versions', {})), [409, 'packet_decided']);
  assert.deepEqual(code(await f.write(uid, 'reopen', { reason: ' ' })), [400, 'reason_required']);
  await f.ok(f.write(uid, 'reopen', { reason: 'New fund data' }));
  const seen = await f.ok(f.read(uid));
  assert.equal(seen.decision, null);
  assert.deepEqual(seen.history.map((d: any) => [d.receipt_uid, d.kind, d.reopened.reason]), [[receipt, 'accept', 'New fund data']]);
  assert.deepEqual(seen.work, { minutes: 200, versions_without: 0 });
  assert.equal(seen.stages.verdict.state, 'not_yet');
  const second = await f.decide(uid, { kind: 'decline', reason: 'Paused', next_owner_user_id: RECIPIENT, request_id: 'request-0002' });
  assert.equal(second.status, 201, second.text);
  assert.equal(f.count('research_packet_decisions'), 2);
});

test('the producer’s notes, a return’s reason and earlier versions never reach the recipient, nor the notes the reviewer or R2', async (t) => {
  const f = fixture(t);
  const uid = await f.frozen();
  await f.ok(f.write(uid, 'notes', { notes: NOTE }, 'PUT'));
  await f.decide(uid, f.back);
  await f.ok(f.write(uid, 'versions', {}), 201);
  const own = await f.ok(f.req(`${f.base}/${uid}`));
  assert.equal(own.notes, NOTE);
  const summary = await f.read(uid, RECIPIENT, '/recipient');
  assert.equal(summary.status, 200, summary.text);
  assert.deepEqual(summary.body.summary, { title: 'Investor shortlist', purpose: 'Choose who to approach', question: 'Which five seed investors first?', summary: DRAFT.summary, next_action: DRAFT.next_action,
    entries: [{ title: 'Fund a', source_label: 'a site', source_date: '2026-12-09' }, { title: 'Fund b', source_label: 'b site', source_date: '2026-12-09' }], gaps: [{ title: 'Fund b', gap: 'Fund size not recorded' }] });
  assert.deepEqual(own.preview, summary.body.summary);
  const recipient = [summary, await f.read(uid, RECIPIENT), await f.req('/api/research/packets', { who: RECIPIENT })];
  const reviewer = [await f.read(uid), await f.read(uid, REVIEWER, '/compare?with=1'), await f.read(uid, REVIEWER, '/recipient'), await f.req('/api/research/packets', { who: REVIEWER })];
  for (const r of [...recipient, ...reviewer]) { assert.equal(r.status, 200, r.text); assert.ok(!r.text.includes('PRODUCER_NOTE_MARK')); }
  for (const r of recipient) assert.ok(!r.text.includes('RETURN_REASON_MARK') && !r.text.includes('earlier_versions'), r.text);
  assert.ok(reviewer[0].text.includes('RETURN_REASON_MARK'));
  assert.equal(f.objects.size, 2);
  for (const [k, v] of f.objects) { assert.match(k, new RegExp(`^research/${OWNER}/packets/${uid}/`)); assert.ok(!v.includes('_MARK')); }
  const logged = JSON.stringify(f.db.prepare("SELECT details FROM activity_logs WHERE action LIKE 'research_packet%'").all());
  assert.ok(logged.includes(uid) && !/_MARK|Investor shortlist|Fund /.test(logged));
  // The recipient can read, and cannot compare or decide.
  assert.deepEqual(code(await f.read(uid, RECIPIENT, '/compare?with=1')), [403, 'not_the_reviewer']);
  const denied = await f.decide(uid, { version: 2 }, RECIPIENT);
  assert.deepEqual([...code(denied), denied.body.reviewer_name], [403, 'not_the_reviewer', '[Reviewer]']);
});

test('losing the venture, or no longer being the recipient, blocks the next read', async (t) => {
  const f = fixture(t);
  const uid = await f.frozen();
  for (const who of [STRANGER, ADVISOR, OTHER, OWNER]) assert.deepEqual(code(await f.read(uid, who)), [404, 'packet_not_found'], String(who));
  f.db.exec("UPDATE project_members SET status='removed' WHERE user_id=703");
  for (const path of ['', '/recipient', '/compare?with=1']) assert.deepEqual(code(await f.read(uid, REVIEWER, path)), [404, 'packet_not_found'], path);
  assert.deepEqual(code(await f.decide(uid, {})), [404, 'packet_not_found']);
  assert.deepEqual((await f.ok(f.req('/api/research/packets', { who: REVIEWER }))).packets, []);
  await f.ok(f.read(uid, RECIPIENT, '/recipient'));
  await f.ok(f.write(uid, 'details', { purpose: 'P', recipient_user_id: OTHER }, 'PUT'));
  assert.deepEqual(code(await f.read(uid, RECIPIENT, '/recipient')), [404, 'packet_not_found']);
  // The new recipient reads nothing until a version is frozen for them.
  assert.deepEqual(code(await f.read(uid, OTHER, '/recipient')), [404, 'packet_not_found']);
  await f.ok(f.write(uid, 'versions', {}), 201);
  assert.equal((await f.read(uid, OTHER, '/recipient')).status, 200);
});

test('a summary that is missing or was altered is unreadable, never an empty one', async (t) => {
  const f = fixture(t);
  const uid = await f.frozen();
  const [key, kept] = [...f.objects][0];
  f.objects.set(key, kept.replace('Five', 'Six'));
  assert.deepEqual(code(await f.read(uid, RECIPIENT, '/recipient')), [503, 'packet_unreadable']);
  f.objects.delete(key);
  assert.deepEqual(code(await f.read(uid, RECIPIENT, '/recipient')), [503, 'packet_unreadable']);
});

test('a packet with no recipient cannot be accepted, and can still be returned', async (t) => {
  const f = fixture(t);
  const uid = await f.frozen(DRAFT, { recipient_user_id: null });
  assert.equal((await f.ok(f.read(uid))).locked, 'recipient_not_recorded');
  assert.deepEqual(code(await f.decide(uid, {})), [409, 'recipient_not_recorded']);
  assert.equal((await f.decide(uid, f.back)).status, 201);
});

test('who can be named: the venture’s founder and accepted co-founders, never the producer', async (t) => {
  const f = fixture(t);
  assert.deepEqual((await f.ok(f.req(f.base))).naming.people.map((p: any) => p.user_id), [OTHER, RECIPIENT, REVIEWER]);
  for (const who of [ADVISOR, STRANGER, 9999]) {
    assert.deepEqual(code(await f.create({ reviewer_user_id: who })), [403, 'not_a_teammate']);
    assert.deepEqual(code(await f.create({ recipient_user_id: who })), [403, 'not_a_teammate']);
  }
  assert.deepEqual(code(await f.create({ reviewer_user_id: OWNER })), [400, 'cannot_name_self']);
  assert.deepEqual(code(await f.create({ rubric: [] })), [400, 'rubric_invalid']);
  assert.deepEqual(code(await f.create({ title: ' ' })), [400, 'title_required']);
  assert.equal(f.count('research_packets'), 0);
  const uid = await f.frozen();
  assert.deepEqual(code(await f.write(uid, 'reviewer', { reviewer_user_id: ADVISOR })), [403, 'not_a_teammate']);
  assert.deepEqual(code(await f.write(uid, 'details', { purpose: 'P', recipient_user_id: STRANGER }, 'PUT')), [403, 'not_a_teammate']);
  assert.deepEqual(code(await f.write(uid, 'draft', { draft: { ...DRAFT, items: [{ key: 'q', kind: 'question', body: 'x', owner_user_id: STRANGER }] } }, 'PUT')), [403, 'not_a_teammate']);
});

test('the producer’s routes are the study owner’s alone, and refuse a support session, an archived study and an old revision', async (t) => {
  const f = fixture(t);
  const uid = await f.frozen();
  for (const who of [REVIEWER, RECIPIENT, STRANGER]) {
    assert.equal((await f.req(`${f.base}/${uid}`, { who })).status, 404);
    assert.equal((await f.write(uid, 'notes', { notes: 'x' }, 'PUT', who)).status, 404);
  }
  assert.deepEqual(code(await f.req(`/api/research/projects/study-two/study/packets/${uid}`, { who: STRANGER })), [404, 'packet_not_found']);
  assert.deepEqual(code(await f.req(`${f.base}/${uid}/notes`, { method: 'PUT', support: true, body: { notes: 'x', expected_revision: f.rev(uid) } })), [403, 'support_read_only']);
  assert.deepEqual(code(await f.decide(uid, {}, REVIEWER, true)), [403, 'support_read_only']);
  for (const [path, method, body] of [['notes', 'PUT', { notes: 'x' }], ['draft', 'PUT', { draft: DRAFT }], ['details', 'PUT', { purpose: 'P' }], ['versions', 'POST', {}], ['reviewer', 'POST', { reviewer_user_id: OTHER }]] as const) {
    assert.deepEqual(code(await f.req(`${f.base}/${uid}/${path}`, { method, body: { ...body, expected_revision: f.rev(uid) - 1 } })), [409, 'packet_changed'], path);
  }
  f.db.exec("UPDATE research_projects SET status='archived', archived_at=datetime('now') WHERE id=9");
  assert.deepEqual(code(await f.write(uid, 'notes', { notes: 'x' }, 'PUT')), [409, 'project_archived']);
  assert.deepEqual(code(await f.decide(uid, {})), [409, 'project_archived']);
  assert.equal((await f.read(uid)).body.locked, 'project_archived');
});

test('a freeze that loses to another save writes no version and leaves no object behind', async (t) => {
  const f = fixture(t);
  const uid = await f.frozen();
  const put = f.env.FILES.put;
  f.env.FILES.put = async (k: string, v: string) => { const stored = await put(k, v); f.db.exec('UPDATE research_packets SET revision = revision + 1'); return stored; };
  assert.deepEqual(code(await f.write(uid, 'versions', {})), [409, 'packet_changed']);
  assert.deepEqual([f.count('research_packet_versions'), f.objects.size], [1, 1]);
});

test('a freeze whose answer was lost after it committed keeps the summary its row names', async (t) => {
  const f = fixture(t);
  const uid = await f.frozen();
  const batch = f.env.DB.batch.bind(f.env.DB);
  let lost = false;
  f.env.DB.batch = async (s: any[]) => { const r = await batch(s); if (!lost && s.length === 4) { lost = true; throw new Error('D1 connection lost'); } return r; };
  assert.equal((await f.write(uid, 'versions', {})).status, 500);
  assert.deepEqual([f.count('research_packet_versions'), f.objects.size], [2, 2]);
  assert.equal((await f.read(uid, RECIPIENT, '/recipient')).status, 200);
});

test('a version is frozen only when it is complete, and nothing in it can change afterwards', async (t) => {
  const f = fixture(t);
  const { uid, work } = await f.ok(f.create(), 201);
  assert.deepEqual(work, { minutes: null, versions_without: 0 });
  for (const [over, want] of [[{ report_version: null }, /report version/], [{ summary: '' }, /summary/], [{ next_action: '' }, /next action/], [{ items: [] }, /evidence/],
    [{ items: [evidence('a', { source_date: null })] }, /“Fund a”/], [{ items: [evidence('a'), { key: 'q', kind: 'question', body: 'Who?' }] }, /owner/]] as const) {
    await f.ok(f.write(uid, 'draft', { draft: { ...DRAFT, ...over } }, 'PUT'));
    const r = await f.write(uid, 'versions', {});
    assert.deepEqual(code(r), [409, 'packet_incomplete']);
    assert.match(r.body.message, want);
  }
  assert.deepEqual(code(await f.write(uid, 'draft', { draft: { ...DRAFT, items: [evidence('a', { source_date: '2026-02-30' })] } }, 'PUT')), [400, 'item_date_invalid']);
  assert.deepEqual(code(await f.write(uid, 'draft', { draft: { ...DRAFT, items: [evidence('a'), evidence('a')] } }, 'PUT')), [400, 'item_key_invalid']);
  assert.equal(f.objects.size, 0);
  await f.ok(f.write(uid, 'draft', { draft: DRAFT }, 'PUT'));
  await f.ok(f.write(uid, 'versions', {}), 201);
  await f.decide(uid, f.back);
  assert.throws(() => f.db.exec("UPDATE research_packet_versions SET purpose = 'other'"), /research_packet_version_frozen/);
  assert.throws(() => f.db.exec("UPDATE research_packet_decisions SET reason = 'other'"), /research_packet_decision_append_only/);
  // A departed next owner is let go; the decision stays.
  f.db.exec('UPDATE research_packet_decisions SET next_owner_user_id = NULL');
});

test('comparing by key names the fields that changed', () => {
  const a = { key: 'x', kind: 'evidence', title: 'T', body: null, source_label: 'S', source_date: '2026-01-01', gap: null, owner_user_id: null, due_on: null } as const;
  const { after } = compareItems([a as any], [{ ...a, source_date: '2026-01-02' } as any]);
  assert.deepEqual(after.map((i) => [i.change, i.fields]), [['changed', ['source_date']]]);
});
