/**
 * D10633 part 2 (#10633): review cases. The five records move on their own, one decision is accepted per revision, an
 * effect is confirmed only by reading the source back, and a person who lost the case learns nothing more about it.
 * Runs the real routes on the migrated schema.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, ADVISOR, DETAILS, KEY, OTHER, OWNER, PRIVATE, REASON, REVIEWER, STRANGER, code, fixture } from './_review_cases_10633.ts';
import { applyEffect, diffItems } from '../src/services/reviewCases.ts';
import { compareItems } from '../src/services/researchPackets.ts';
import { listItems } from '../src/services/partnerBookingFollowups.ts';

/** The state of each record, in the order the page shows them. */
const states = (c: any) => [c.records.delivered.state, c.records.read.state, c.records.assigned.state, c.records.decided.state, c.records.effect.state];
const uids = (list: any[]) => list.map((r) => r.uid);

test('a send freezes what the sender sees, names the reviewer and says who it waits on', async (t) => {
  const f = fixture(t);
  const source = await f.ok(f.req('/source?kind=shortlist&project=study-one'));
  assert.deepEqual([source.case, source.review, source.blocked, source.items_total], [null, null, null, 2]);
  assert.deepEqual(source.reviewers, [{ user_id: REVIEWER, name: '[Reviewer A]' }, { user_id: OTHER, name: '[Reviewer B]' }]);
  const { uid } = await f.sent({ action_item_id: 71 });
  const c = await f.view(uid);
  assert.deepEqual(c.items, source.items);
  assert.deepEqual(c.items.map((i: any) => [i.key, i.name, i.reason]), [['fund:fund-a', 'Fund A', 'Leads seed rounds'], ['fund:fund-b', 'Fund B', 'First cheque fits']]);
  assert.deepEqual([c.as, c.revision, c.sent_revision, c.changed, c.due_at, c.from_follow_up_on, c.change], ['reviewer', 1, 1, false, '2026-12-03T09:00:00Z', '2026-11-28', null]);
  assert.deepEqual([c.waiting_on, c.waiting_next], [{ you: true, name: '[Reviewer A]' }, '[Founder A]']);
  assert.deepEqual(c.actions, { accept: null, return: null, reassign: null, retry_effect: 'not_decided' });
  assert.deepEqual(c.reassign_to, [{ user_id: OTHER, name: '[Reviewer B]' }]);
  const mine = await f.ok(f.req('', { who: REVIEWER }));
  assert.deepEqual([uids(mine.mine), uids(mine.others), mine.access_ended], [[uid], [], 0]);
  const owner = await f.ok(f.req(''));
  assert.deepEqual([uids(owner.mine), uids(owner.others)], [[], [uid]]);
});

test('each of the five records moves alone', async (t) => {
  const f = fixture(t);
  const stop = f.breakWrites('INSERT INTO notifications_inbox');
  const { uid } = await f.sent();
  stop();
  assert.deepEqual(states(await f.view(uid)), ['failed', 'none', 'done', 'none', 'none']);
  await f.ok(f.req(`/${uid}/read`, { who: REVIEWER, body: { revision: 1 } }));
  assert.deepEqual(states(await f.view(uid)), ['failed', 'done', 'done', 'none', 'none']);
  await f.tick('2026-12-01T09:05:00Z');
  assert.deepEqual(states(await f.view(uid)), ['done', 'done', 'done', 'none', 'none']);
  const crash = f.breakWrites('SELECT d.id AS decision_id');
  assert.equal((await f.decide(uid)).status, 201);
  crash();
  assert.deepEqual(states(await f.view(uid)), ['done', 'done', 'done', 'done', 'pending']);
  assert.deepEqual(f.events('effect_failed'), []);
  await f.tick('2026-12-01T09:10:00Z');
  assert.deepEqual(states(await f.view(uid)), ['done', 'done', 'done', 'done', 'confirmed']);
});

test('reading is one event, and a read that fails changes nothing else', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent();
  const before = await f.view(uid);
  const stop = f.breakWrites('INSERT INTO review_case_events');
  assert.equal((await f.req(`/${uid}/read`, { who: REVIEWER, body: { revision: 1 } })).status, 500);
  stop();
  assert.deepEqual(await f.view(uid), before);
  const first = await f.ok(f.req(`/${uid}/read`, { who: REVIEWER, body: { revision: 1 } }));
  f.at('2026-12-01T10:00:00Z');
  assert.deepEqual(await f.ok(f.req(`/${uid}/read`, { who: REVIEWER, body: { revision: 1 } })), first);
  assert.deepEqual(first, { read: { at: '2026-12-01T09:00:00Z', revision: 1 } });
  assert.equal(f.events('read').length, 1);
  const after = await f.view(uid);
  assert.deepEqual([after.waiting_on, after.actions], [before.waiting_on, before.actions]);
  assert.deepEqual(code(await f.req(`/${uid}/read`, { who: REVIEWER, body: { revision: 2 } })), [400, 'revision_required']);
  assert.deepEqual(code(await f.req(`/${uid}/read`, { body: { revision: 1 } })), [403, 'not_the_reviewer']);
});

for (const [kind, outcome] of [['accept', 'accepted'], ['return', 'returned']] as const) {
  test(`a shortlist ${kind} reaches the sender's page and changes no entry`, async (t) => {
    const f = fixture(t);
    const { uid } = await f.sent();
    const notes = f.rows('SELECT * FROM research_project_subject_notes');
    const c = (await f.ok(f.decide(uid, { kind, reason: REASON }), 201)).case;
    assert.deepEqual([c.records.effect.state, c.decision.kind, c.decision.reason, c.decision.by_name, c.decision.by_you], ['confirmed', kind, REASON, '[Reviewer A]', true]);
    const s = await f.ok(f.req('/source?kind=shortlist&project=study-one'));
    assert.deepEqual(s.review, { revision: 1, outcome, by_name: '[Reviewer A]', recorded_at: '2026-12-01T09:00:00Z' });
    assert.deepEqual([s.case.revision, s.case.decided, s.case.waiting_on, s.changed_since_sent], [1, true, kind === 'return' ? '[Founder A]' : null, false]);
    assert.deepEqual(f.rows('SELECT * FROM research_project_subject_notes'), notes);
    const owner = await f.ok(f.req(''));
    assert.deepEqual(uids(owner.mine), kind === 'return' ? [uid] : []);
    assert.deepEqual(uids((await f.ok(f.req('', { who: REVIEWER }))).mine), []);
  });
}

test('a diligence accept matches the file, answers the request and logs both, once', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent(f.DD);
  assert.deepEqual((await f.view(uid)).items.map((i: any) => [i.key, i.name, i.reason]), [['request', 'Customer contracts', null], ['file', 'contracts.pdf', 'PDF, 2 KB']]);
  assert.deepEqual(f.rows('SELECT dd_request_id FROM data_room_files WHERE id=61'), [{ dd_request_id: null }]);
  const c = (await f.ok(f.decide(uid), 201)).case;
  assert.deepEqual([c.records.effect.state, c.closed, c.waiting_on], ['confirmed', null, null]);
  const landed = () => [f.rows('SELECT dd_request_id FROM data_room_files WHERE id=61'), f.rows('SELECT state, response_note FROM dd_requests WHERE id=51'),
    f.rows("SELECT entity_id, user_id, action FROM activity_logs WHERE entity_type='raise.data-room'"), f.rows('SELECT actor_user_id, action FROM dd_audit_log'), f.rows('SELECT revision, outcome FROM review_case_results')];
  const want = [[{ dd_request_id: 51 }], [{ state: 'received', response_note: null }], [{ entity_id: '61', user_id: REVIEWER, action: 'file_updated' }],
    [{ actor_user_id: REVIEWER, action: 'request_answered_by_file' }], [{ revision: 1, outcome: 'accepted' }]];
  assert.deepEqual(landed(), want);
  // The Worker stopped after the effect landed and before it was recorded: the sweep confirms it and repeats nothing.
  f.db.exec("DELETE FROM review_case_events WHERE kind='effect_confirmed'");
  assert.equal((await f.view(uid)).records.effect.state, 'pending');
  await f.tick('2026-12-01T09:05:00Z');
  assert.equal((await f.view(uid)).records.effect.state, 'confirmed');
  assert.deepEqual(landed(), want);
});

test('a diligence return leaves the request open and is confirmed only when the sender can see it', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent(f.DD);
  const stop = f.breakWrites('INSERT INTO review_case_results');
  const c = (await f.ok(f.decide(uid, f.back), 201)).case;
  stop();
  assert.deepEqual([c.records.effect.state, c.records.effect.code, c.records.decided.state], ['failed', 'store_error', 'done']);
  assert.equal((await f.ok(f.req('/source?kind=diligence&venture=venture-a&request=51'))).review, null);
  // The founder matches the file by hand meanwhile. The return is still shown to them.
  f.db.exec("UPDATE data_room_files SET dd_request_id=51 WHERE id=61; UPDATE dd_requests SET state='received' WHERE id=51");
  const again = (await f.ok(f.req(`/${uid}/effect`, { who: REVIEWER, body: { decision: c.decision.uid } }))).case;
  assert.equal(again.records.effect.state, 'confirmed');
  assert.equal((await f.ok(f.req('/source?kind=diligence&venture=venture-a&request=51'))).review.outcome, 'returned');
});

test('a store that fails half way through an accept leaves no half of it, and Retry finishes it for the reviewer or the sender', async (t) => {
  for (const who of [REVIEWER, OWNER]) {
    const f = fixture(t);
    const { uid } = await f.sent(f.DD);
    const stop = f.breakWrites('INSERT INTO review_case_results');
    const c = (await f.ok(f.decide(uid), 201)).case;
    stop();
    assert.deepEqual([c.records.effect.state, c.decision.kind], ['failed', 'accept']);
    assert.deepEqual([f.rows('SELECT dd_request_id FROM data_room_files WHERE id=61'), f.rows('SELECT state FROM dd_requests'), f.rows('SELECT * FROM dd_audit_log')], [[{ dd_request_id: null }], [{ state: 'requested' }], []]);
    assert.deepEqual([uids((await f.ok(f.req('', { who: REVIEWER }))).mine), uids((await f.ok(f.req(''))).mine)], [[uid], [uid]]);
    const v = await f.view(uid, who);
    assert.equal(v.actions.retry_effect, null);
    assert.equal((await f.ok(f.req(`/${uid}/effect`, { who, body: { decision: v.decision.uid } }))).case.records.effect.state, 'confirmed');
    assert.deepEqual(f.rows('SELECT state FROM dd_requests'), [{ state: 'received' }]);
    assert.deepEqual(code(await f.req(`/${uid}/effect`, { who, body: { decision: v.decision.uid } })), [409, 'effect_confirmed']);
  }
});

// The source moves after the decision is recorded and before its effect runs.
for (const [what, kind, sql, want] of [
  ['a withdrawn request', 'accept', "UPDATE dd_requests SET withdrawn_at='2026-12-01'", 'request_withdrawn'],
  ['a withdrawn request, on a return', 'return', "UPDATE dd_requests SET withdrawn_at='2026-12-01'", 'request_withdrawn'],
  ['a request someone else answered', 'accept', "UPDATE dd_requests SET state='received', response_note='by hand'", 'request_already_answered'],
  ['a replaced file', 'accept', "UPDATE data_room_files SET r2_key='data-room/venture-a/new' WHERE id=61", 'file_changed'],
  ['a file in Trash', 'accept', "UPDATE data_room_files SET removed_at='2026-12-01' WHERE id=61", 'file_removed'],
  ['a file matched to another request', 'accept', "INSERT INTO dd_requests(id,case_id,title) VALUES(52,5,'Other'); UPDATE data_room_files SET dd_request_id=52 WHERE id=61", 'file_matched_elsewhere'],
  ['a venture with a new owner', 'accept', 'UPDATE projects SET founder_id=6', 'not_the_owner'],
] as const) {
  test(`diligence: ${what} is not applied, and says so`, async (t) => {
    const f = fixture(t);
    const { uid } = await f.sent(f.DD);
    const done = f.race('SELECT d.id AS decision_id', sql);
    const r = await f.decide(uid, kind === 'return' ? f.back : {});
    done();
    assert.equal(r.status, 201, r.text);
    assert.deepEqual([r.body.case.records.decided.state, r.body.case.records.effect.state, r.body.case.records.effect.code], ['done', 'failed', want]);
    assert.deepEqual([f.rows('SELECT * FROM review_case_results'), f.rows('SELECT * FROM dd_audit_log')], [[], []]);
  });
}
for (const [what, sql, want] of [
  ['an archived project', "UPDATE research_projects SET status='archived', archived_at=datetime('now')", 'project_archived'],
  ['a study unlinked from the venture', 'UPDATE research_studies SET venture_project_id=NULL', 'venture_unlinked'],
  ['a project with a new owner', 'UPDATE research_projects SET owner_user_id=706', 'not_the_owner'],
  ['a deleted venture', "UPDATE projects SET deleted_at='2026-12-01'", 'venture_deleted'],
] as const) {
  test(`shortlist: ${what} is not applied, and says so`, async (t) => {
    const f = fixture(t);
    const { uid } = await f.sent();
    const done = f.race('SELECT d.id AS decision_id', sql);
    await f.decide(uid);
    done();
    assert.deepEqual(f.events('effect_failed').map((e) => e.detail), [want]);
    assert.deepEqual([f.rows('SELECT * FROM review_case_results'), f.events('effect_confirmed'), f.events('decided').length], [[], [], 1]);
  });
}

test('someone matching the same file by hand first still ends as the accepted answer', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent(f.DD);
  const done = f.race('SELECT d.id AS decision_id', "UPDATE data_room_files SET dd_request_id=51 WHERE id=61; UPDATE dd_requests SET state='received'");
  assert.equal((await f.ok(f.decide(uid), 201)).case.records.effect.state, 'confirmed');
  done();
  assert.deepEqual(f.rows('SELECT * FROM dd_audit_log'), []);
});

test('revisions, decisions and events cannot be rewritten, and leave with the people and sources they belong to', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent();
  await f.sent({ ...f.DD, expected_revision: 0, expected_assignment: null });
  await f.ok(f.decide(uid, { revision: 1 }), 201);
  for (const sql of ["UPDATE review_case_revisions SET title='x'", "UPDATE review_case_revisions SET due_at=NULL, reminder_policy='none'", "UPDATE review_case_decisions SET kind='return', reason='x'", "UPDATE review_case_events SET detail='x'", 'UPDATE review_case_events SET actor_user_id=712']) {
    assert.throws(() => f.db.exec(sql), /frozen|append_only/, sql);
  }
  assert.throws(() => f.db.exec("INSERT INTO review_case_decisions(uid,case_id,revision,assignment_id,reviewer_user_id,kind,request_id,request_sha256) SELECT lower(hex(randomblob(16))),case_id,revision,assignment_id,712,kind,'another-id',request_sha256 FROM review_case_decisions"), /UNIQUE/);
  f.db.exec('DELETE FROM data_room_files WHERE id=61');
  assert.deepEqual(f.rows("SELECT file_id, file_r2_key FROM review_case_revisions WHERE file_r2_key IS NOT NULL"), [{ file_id: null, file_r2_key: KEY }]);
  f.db.exec('DELETE FROM dd_requests');
  assert.equal(f.rows('SELECT * FROM review_cases').length, 1);
  // Only the platform wrote no actor: the person who was told is cleared, and the event stays.
  f.db.exec('UPDATE review_case_events SET recipient_user_id=NULL, actor_user_id=NULL');
  f.db.exec('DELETE FROM research_projects');
  for (const table of ['review_cases', 'review_case_revisions', 'review_case_assignments', 'review_case_decisions', 'review_case_events', 'review_case_results']) assert.deepEqual(f.rows(`SELECT * FROM ${table}`), [], table);
});

test('a stale link opens the current case with what changed since its revision', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent();
  f.db.exec("UPDATE research_project_subject_notes SET rationale='Leads smaller rounds' WHERE subject_id=1");
  await f.sent();
  f.db.exec("UPDATE research_project_subject_notes SET status='set_aside' WHERE subject_id=2; UPDATE research_project_subject_notes SET status='shortlisted' WHERE subject_id=3");
  await f.sent();
  const c = await f.view(uid, REVIEWER, 1);
  assert.deepEqual([c.revision, c.sent_revision, c.changed, c.waiting_on], [3, 1, true, { you: true, name: '[Reviewer A]' }]);
  assert.deepEqual([c.change.from, c.change.to, c.change.same], [1, 3, 0]);
  assert.deepEqual([c.change.added.map((i: any) => i.name), c.change.removed.map((i: any) => i.name)], [['Fund C'], ['Fund B']]);
  assert.deepEqual(c.change.changed.map((i: any) => [i.before.reason, i.after.reason]), [['Leads seed rounds', 'Leads smaller rounds']]);
  const second = await f.view(uid, REVIEWER, 2);
  assert.deepEqual([second.change.from, second.change.same], [2, 1]);
  assert.equal((await f.view(uid, REVIEWER, 3)).change, null);
  for (const rev of ['9', 'x', '-1', '0']) assert.equal((await f.view(uid, REVIEWER, rev)).change.from, 1, `rev=${rev}`);
});

test('a reviewer named later never reads a revision from before they were named; the sender does', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent();
  f.db.exec("UPDATE research_project_subject_notes SET status='set_aside', rationale='REMOVED_REASON_MARK' WHERE subject_id=2");
  await f.sent({ reviewer_user_id: OTHER });
  assert.equal((await f.view(uid, OTHER, 1)).change, null);
  f.db.exec("UPDATE research_project_subject_notes SET status='shortlisted' WHERE subject_id=3");
  await f.sent({ reviewer_user_id: OTHER });
  const c = await f.view(uid, OTHER, 1);
  assert.deepEqual([c.change.from, c.change.removed, c.change.added.map((i: any) => i.name)], [2, [], ['Fund C']]);
  assert.deepEqual((await f.view(uid, OWNER, 1)).change.removed.map((i: any) => i.name), ['Fund B']);
  // A reviewer named, replaced and named again may read back to the first time.
  await f.ok(f.reassign(uid, REVIEWER, OTHER));
  assert.equal((await f.view(uid, REVIEWER, 1)).change.from, 1);
});

test('two decisions at once: one is recorded, the other is told which, and only one effect runs', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent(f.DD);
  const [a, b] = await Promise.all([f.decide(uid), f.decide(uid, f.back)]);
  const [won, lost] = a.status === 201 ? [a, b] : [b, a];
  assert.equal(won.status, 201, won.text);
  assert.deepEqual([...code(lost), lost.body.decision.uid], [409, 'already_decided', won.body.case.decision.uid]);
  for (const table of ['review_case_decisions', 'review_case_results']) assert.equal(f.rows(`SELECT * FROM ${table}`).length, 1, table);
  assert.equal(f.events('decided').length + f.events('effect_confirmed').length, 2);
});

test('a decision recorded between the read and the write leaves one decision, and the second is told', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent();
  const done = f.race('INSERT INTO review_case_decisions', `INSERT INTO review_case_decisions(uid,case_id,revision,assignment_id,reviewer_user_id,kind,reason,request_id,request_sha256)
    SELECT 'f0000000000000000000000000000000',a.case_id,1,a.id,703,'return','First','race-request',r.request_sha256 FROM review_case_assignments a JOIN review_case_revisions r ON r.case_id=a.case_id`);
  const r = await f.decide(uid);
  done();
  assert.deepEqual([...code(r), r.body.decision.kind, r.body.decision.reason], [409, 'already_decided', 'return', 'First']);
  assert.deepEqual([f.rows('SELECT uid FROM review_case_decisions'), f.events('decided'), f.inbox(OWNER)], [[{ uid: 'f0000000000000000000000000000000' }], [], []]);
});

test('the same request sent again answers with the first decision; other words under it are refused', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent();
  const request_id = 'request-same';
  const [a, b] = await Promise.all([f.decide(uid, { request_id }), f.decide(uid, { request_id })]);
  assert.deepEqual([a.status, b.status].sort(), [200, 201]);
  assert.equal(a.body.case.decision.uid, b.body.case.decision.uid);
  assert.deepEqual([a.body.replay, b.body.replay].sort(), [false, true]);
  assert.deepEqual(code(await f.decide(uid, { request_id, ...f.back })), [409, 'request_id_reused']);
  // The project is archived since: Send again still learns what was recorded.
  f.db.exec("UPDATE research_projects SET status='archived', archived_at=datetime('now')");
  assert.equal((await f.ok(f.decide(uid, { request_id }))).replay, true);
  assert.equal(f.rows('SELECT * FROM review_case_decisions').length, 1);
});

// Each change commits after the route has read the case and before the decision's own INSERT runs.
for (const [what, sql, want] of [
  ['a new reviewer', `UPDATE review_case_assignments SET ended_at='2026-12-01 09:00:00'; INSERT INTO review_case_assignments(uid,case_id,reviewer_user_id,revision,assigned_at) SELECT lower(hex(randomblob(16))),id,712,1,'2026-12-01 09:00:00' FROM review_cases`, [409, 'case_reassigned']],
  ['a newer revision', `INSERT INTO review_case_revisions(case_id,revision,title,items_json,items_sha256,reminder_policy,request_id,request_sha256,sender_user_id) SELECT case_id,2,title,items_json,items_sha256,'none','race-request',request_sha256,701 FROM review_case_revisions`, [409, 'case_revision_stale']],
  ['a reviewer who left', "UPDATE project_members SET status='removed' WHERE user_id=703", [403, 'case_access_ended']],
  ['an archived project', "UPDATE research_projects SET status='archived', archived_at=datetime('now')", [409, 'case_closed']],
  ['a study linked elsewhere', 'UPDATE research_studies SET venture_project_id=NULL', [403, 'case_access_ended']],
] as const) {
  test(`the decision's own write refuses ${what}`, async (t) => {
    const f = fixture(t);
    const { uid } = await f.sent();
    const done = f.race('INSERT INTO review_case_decisions', sql);
    assert.deepEqual(code(await f.decide(uid)), want);
    done();
    assert.deepEqual([f.rows('SELECT * FROM review_case_decisions'), f.events('decided'), f.rows('SELECT * FROM decision_guard')], [[], [], []]);
  });
}
for (const [what, sql, want] of [
  ['a replaced file', "UPDATE data_room_files SET r2_key='data-room/venture-a/new' WHERE id=61", [409, 'case_evidence_changed']],
  ['a withdrawn request', "UPDATE dd_requests SET withdrawn_at='2026-12-01'", [409, 'case_closed']],
] as const) {
  test(`a diligence accept's own write refuses ${what}`, async (t) => {
    const f = fixture(t);
    const { uid } = await f.sent(f.DD);
    const done = f.race('INSERT INTO review_case_decisions', sql);
    assert.deepEqual(code(await f.decide(uid)), want);
    done();
    assert.deepEqual(f.rows('SELECT * FROM review_case_decisions'), []);
    // A changed file blocks Accept only: it can still be returned.
    if (want[1] === 'case_evidence_changed') assert.equal((await f.decide(uid, f.back)).status, 201);
  });
}

test('a reassign that meets a decision, in either order, leaves one of them', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent();
  const l = f.live();
  const done = f.race('UPDATE review_case_assignments SET ended_at', `INSERT INTO review_case_decisions(uid,case_id,revision,assignment_id,reviewer_user_id,kind,request_id,request_sha256)
    SELECT lower(hex(randomblob(16))),a.case_id,1,a.id,703,'accept','race-request',r.request_sha256 FROM review_case_assignments a JOIN review_case_revisions r ON r.case_id=a.case_id`);
  assert.deepEqual(code(await f.reassign(uid, OTHER, OWNER, l.assignment)), [409, 'already_decided']);
  done();
  assert.deepEqual([f.live().assignment, f.rows('SELECT * FROM review_case_assignments').length], [l.assignment, 1]);
  const g = fixture(t);
  const s = await g.sent();
  await g.ok(g.reassign(s.uid, OTHER));
  assert.deepEqual(code(await g.decide(s.uid)), [409, 'case_reassigned']);
  assert.equal((await g.decide(s.uid, {}, OTHER)).status, 201);
});

test('a reassign that meets a newer revision leaves the case with the reviewer it had', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent();
  const l = f.live();
  const done = f.race('UPDATE review_case_assignments SET ended_at', `INSERT INTO review_case_revisions(case_id,revision,title,items_json,items_sha256,reminder_policy,request_id,request_sha256,sender_user_id)
    SELECT case_id,2,title,items_json,items_sha256,'none','race-request',request_sha256,701 FROM review_case_revisions`);
  const r = await f.reassign(uid, OTHER, OWNER, l.assignment);
  done();
  assert.deepEqual([...code(r), r.body.revision, r.body.assignment_uid], [409, 'case_changed', 2, l.assignment]);
  assert.deepEqual([f.live().assignment, f.live().reviewer, f.rows('SELECT * FROM review_case_assignments').length], [l.assignment, REVIEWER, 1]);
});

const RACED_DECISION = `INSERT INTO review_case_decisions(uid,case_id,revision,assignment_id,reviewer_user_id,kind,reason,request_id,request_sha256)
    SELECT 'f0000000000000000000000000000000',a.case_id,1,a.id,703,'return','First','race-request',r.request_sha256 FROM review_case_assignments a JOIN review_case_revisions r ON r.case_id=a.case_id`;
// Each change commits after the route has read the source and before the revision's own INSERT runs.
for (const [what, diligence, sql] of [
  ['a decision the sender never saw', false, RACED_DECISION],
  ['a study with a new owner', false, 'UPDATE research_projects SET owner_user_id=703'],
  ['an archived study', false, "UPDATE research_projects SET status='archived', archived_at=datetime('now')"],
  ['a study linked elsewhere', false, 'UPDATE research_studies SET venture_project_id=NULL'],
  ['a replaced file', true, "UPDATE data_room_files SET r2_key='data-room/venture-a/new' WHERE id=61"],
  ['a file matched by hand', true, 'UPDATE data_room_files SET dd_request_id=51 WHERE id=61'],
  ['a file in Trash', true, "UPDATE data_room_files SET removed_at='2026-12-01' WHERE id=61"],
  ['a withdrawn request', true, "UPDATE dd_requests SET withdrawn_at='2026-12-01'"],
  ['an answered request', true, "UPDATE dd_requests SET state='received'"],
] as const) {
  test(`a send's own write refuses ${what}`, async (t) => {
    const f = fixture(t);
    await f.sent(diligence ? f.DD : {});
    const l = f.live();
    const done = f.race('INSERT INTO review_case_revisions', sql);
    assert.deepEqual(code(await f.post(diligence ? f.DD : {})), [409, 'case_changed']);
    done();
    assert.deepEqual([f.live().revision, f.live().assignment, f.rows('SELECT * FROM decision_guard')], [1, l.assignment, []]);
  });
}

test('a send from a page that never showed the decision is refused, and the reason stays readable', async (t) => {
  for (const body of [{ kind: 'return', reason: REASON }, { kind: 'accept' }]) {
    const f = fixture(t);
    const { uid } = await f.sent();
    const { case: seen } = await f.ok(f.req('/source?kind=shortlist&project=study-one'));
    assert.deepEqual([seen.decided, seen.decision_uid], [false, null]);
    await f.ok(f.decide(uid, body), 201);
    const stale = { expected_revision: seen.revision, expected_assignment: seen.assignment_uid };
    const decision = (await f.view(uid, OWNER)).decision;
    for (const expected_decision of [seen.decision_uid, undefined, 'f'.repeat(32)]) {
      const r = await f.post({ ...stale, expected_decision });
      assert.deepEqual([...code(r), r.body.decision_uid], [409, 'case_changed', decision.uid]);
    }
    assert.deepEqual([f.live().revision, (await f.view(uid, OWNER)).decision], [1, decision]);
    // Once the page has shown it, the next revision goes out.
    const now = (await f.ok(f.req('/source?kind=shortlist&project=study-one'))).case;
    assert.equal(now.decision_uid, decision.uid);
    assert.equal((await f.ok(f.post({ ...stale, expected_decision: now.decision_uid }), 201)).case.revision, 2);
  }
});

for (const read of ['SELECT * FROM user_settings', 'SELECT c.id, c.uid, c.kind']) {
  test(`a committed write is not an error when "${read}" fails after it`, async (t) => {
    const f = fixture(t);
    /** The read fails from the moment the write itself is made. */
    const failing = async (write: string, run: () => ReturnType<typeof f.req>) => {
      const done = f.race(write, () => { f.breakWrites(read); });
      const r = await run();
      done();
      return r;
    };
    const sent = await failing('INSERT INTO review_cases', () => f.post({ request_id: 'request-send' }));
    const { uid, assignment } = f.live();
    assert.deepEqual([sent.status, sent.body], [201, { case: { uid, revision: 1 }, recorded: true, replay: false }]);
    const moved = await failing('UPDATE review_case_assignments SET ended_at', () => f.reassign(uid, OTHER, REVIEWER, assignment));
    assert.deepEqual([moved.status, moved.body, f.live().reviewer], [200, { case: { uid, revision: 1 }, recorded: true }, OTHER]);
    const request_id = 'request-decide';
    const decided = await failing('INSERT INTO review_case_decisions', () => f.decide(uid, { ...f.back, request_id }, OTHER));
    const { decision } = f.live();
    assert.deepEqual([decided.status, decided.body], [201, { case: { uid, revision: 1 }, decision, recorded: true, replay: false }]);
    assert.equal(f.events('effect_confirmed').length, 1);
    // Sent again it answers with what was recorded, whether or not the settings can be read.
    if (read.includes('user_settings')) {
      const stop = f.breakWrites(read);
      const again = await f.decide(uid, { ...f.back, request_id }, OTHER);
      const resent = await f.post({ request_id: 'request-send', expected_revision: 0, expected_assignment: null, expected_decision: null });
      stop();
      assert.deepEqual([again.status, again.body], [200, { case: { uid, revision: 1 }, decision, recorded: true, replay: true }]);
      assert.deepEqual([resent.status, resent.body], [200, { case: { uid, revision: 1 }, recorded: true, replay: true }]);
    }
    assert.equal((await f.ok(f.decide(uid, { ...f.back, request_id }, OTHER))).case.decision.uid, decision);
  });
}

test('a send that meets a reassign is told the case changed', async (t) => {
  for (const to of [REVIEWER, OTHER]) {
    const f = fixture(t);
    const { uid } = await f.sent();
    const done = f.race('INSERT INTO review_case_revisions', `UPDATE review_case_assignments SET ended_at='2026-12-01 09:00:00'; INSERT INTO review_case_assignments(uid,case_id,reviewer_user_id,revision,assigned_at) SELECT lower(hex(randomblob(16))),id,712,1,'2026-12-01 09:00:00' FROM review_cases`);
    const r = await f.post({ reviewer_user_id: to });
    done();
    assert.deepEqual([...code(r), r.body.revision, r.body.assignment_uid], [409, 'case_changed', 1, f.live().assignment]);
    assert.deepEqual([f.live().revision, f.live().reviewer, f.rows('SELECT * FROM review_case_assignments').length], [1, OTHER, 2]);
    assert.equal((await f.view(uid, OTHER)).as, 'reviewer');
  }
  // What the sender's page showed is out of date before anything is written.
  const f = fixture(t);
  await f.sent();
  assert.deepEqual(code(await f.post({ expected_revision: 0, expected_assignment: null })), [409, 'case_changed']);
});

test('two first sends at once make one case, and the same request twice makes one revision', async (t) => {
  const f = fixture(t);
  const [a, b] = await Promise.all([f.post(), f.post({ reviewer_user_id: OTHER })]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409], a.text + b.text);
  assert.equal((a.status === 409 ? a : b).body.error, 'case_changed');
  assert.deepEqual([f.rows('SELECT * FROM review_cases').length, f.rows('SELECT * FROM review_case_revisions').length, f.rows('SELECT * FROM review_case_assignments').length], [1, 1, 1]);
  const l = f.live(), same = { request_id: 'request-same', expected_revision: l.revision, expected_assignment: l.assignment, reviewer_user_id: l.reviewer };
  const [c, d] = await Promise.all([f.post(same), f.post(same)]);
  assert.deepEqual([c.status, d.status].sort(), [200, 201], c.text + d.text);
  assert.equal(f.live().revision, 2);
  // Sent again after its due time has passed, it still answers with what was recorded.
  f.at('2026-12-20T09:00:00Z');
  assert.equal((await f.ok(f.post(same))).replay, true);
  assert.deepEqual(code(await f.post({ ...same, due_at: null })), [409, 'request_id_reused']);
});

test('a decision that has not taken effect blocks the next send; one that failed does not', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent();
  const crash = f.breakWrites('SELECT d.id AS decision_id');
  await f.ok(f.decide(uid, f.back), 201);
  crash();
  assert.equal((await f.ok(f.req('/source?kind=shortlist&project=study-one'))).blocked, 'effect_pending');
  assert.deepEqual(code(await f.post()), [409, 'effect_pending']);
  const stop = f.breakWrites('INSERT INTO review_case_results');
  await f.tick('2026-12-01T09:05:00Z');
  stop();
  const decision = (await f.view(uid)).decision.uid;
  await f.ok(f.post(), 201);
  const c = await f.view(uid);
  assert.deepEqual([c.revision, c.decision, c.waiting_on.you], [2, null, true]);
  assert.deepEqual(code(await f.req(`/${uid}/effect`, { body: { decision } })), [409, 'case_revision_stale']);
  // Applied late, it does not replace what the newer revision shows.
  assert.deepEqual(await applyEffect(f.env, decision, new Date('2026-12-01T10:00:00Z')), { failed: 'case_revision_stale' });
  assert.deepEqual(f.rows('SELECT * FROM review_case_results'), []);
});

test('a replaced reviewer learns who has it and nothing more', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent({ action_item_id: 71 });
  await f.ok(f.req(`/${uid}/read`, { who: REVIEWER, body: { revision: 1 } }));
  f.at('2026-12-01T11:00:00Z');
  const { case: mine } = await f.ok(f.reassign(uid, OTHER));
  assert.equal(mine.as, 'former');
  f.db.exec("UPDATE research_projects SET title='LATER_TITLE'; UPDATE research_project_subject_notes SET rationale='LATER_REASON'");
  await f.sent({ reviewer_user_id: OTHER });
  const r = await f.open(uid, REVIEWER, 1);
  const c = r.body.case;
  assert.deepEqual([c.as, c.items, c.change, c.reassign_to, c.due_at, c.reminder.stopped, c.reassigned], ['former', [], null, [], null, 'reassigned', { name: '[Reviewer B]', at: '2026-12-01T11:00:00Z' }]);
  assert.deepEqual(Object.values(c.actions), ['case_reassigned', 'case_reassigned', 'case_reassigned', 'case_reassigned']);
  assert.deepEqual([c.records.assigned.state, c.records.read.state, c.title, 'correlation_id' in c], ['ended', 'done', 'TITLE_MARK seed investors', false]);
  assert.doesNotMatch(r.text, /LATER_|Fund|Leads/);
  for (const [path, body] of [['read', { revision: 1 }], ['decision', { kind: 'accept', revision: 2, request_id: 'request-late' }], ['reassign', { reviewer_user_id: REVIEWER, expected_assignment: f.live().assignment }], ['effect', { decision: 'x' }]] as const) {
    const no = await f.req(`/${uid}/${path}`, { who: REVIEWER, body });
    assert.deepEqual([...code(no), no.body.reviewer_name], [409, 'case_reassigned', '[Reviewer B]'], path);
  }
  assert.deepEqual(uids((await f.ok(f.req('', { who: REVIEWER }))).others), [uid]);
  await f.ok(f.decide(uid, f.back, OTHER), 201);
  const after = await f.open(uid);
  assert.deepEqual([after.body.case.decision.kind, 'reason' in after.body.case.decision], ['return', false]);
  assert.doesNotMatch(after.text, new RegExp(REASON));
  // Replaced, and then removed from the venture: nothing of it is left to read.
  f.db.exec("UPDATE project_members SET status='removed' WHERE user_id=703");
  const gone = await f.open(uid, REVIEWER, 1), list = await f.req('', { who: REVIEWER });
  assert.deepEqual(code(gone), [403, 'case_access_ended']);
  assert.deepEqual([list.body.mine, list.body.others], [[], []]);
  for (const x of [gone, list]) assert.doesNotMatch(x.text, /TITLE|VENTURE_MARK|Reviewer|Founder A|return/);
});

test('reassigning: who may, to whom, and a lost answer sent again', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent();
  const first = f.live().assignment;
  for (const to of [REVIEWER, OWNER, ADVISOR, STRANGER, ADMIN]) assert.deepEqual(code(await f.reassign(uid, to)), [409, 'reviewer_not_allowed'], String(to));
  await f.ok(f.reassign(uid, OTHER, OWNER));
  assert.equal((await f.ok(f.reassign(uid, OTHER, OWNER, first))).case.reviewer_name, '[Reviewer B]');
  assert.deepEqual(code(await f.reassign(uid, REVIEWER, OWNER, first)), [409, 'case_reassigned']);
  assert.equal(f.rows('SELECT * FROM review_case_assignments').length, 2);
  await f.ok(f.decide(uid, {}, OTHER), 201);
  assert.deepEqual(code(await f.reassign(uid, REVIEWER, OTHER)), [409, 'already_decided']);
});

for (const [what, sql] of [
  ['removed from the venture', "UPDATE project_members SET status='removed' WHERE user_id=703"],
  ['only advising it now', "UPDATE project_members SET role='advisor' WHERE user_id=703"],
  ['and the study is unlinked', 'UPDATE research_studies SET venture_project_id=NULL'],
  ['and the venture is deleted', "UPDATE projects SET deleted_at='2026-12-01'"],
] as const) {
  test(`a reviewer ${what} gets no detail of the case`, async (t) => {
    const f = fixture(t);
    const { uid } = await f.sent();
    f.db.exec(sql);
    const r = await f.open(uid);
    assert.deepEqual(code(r), [403, 'case_access_ended']);
    const list = await f.req('', { who: REVIEWER });
    assert.deepEqual([list.body.mine, list.body.others, list.body.access_ended, list.body.next_reminder], [[], [], 1, null]);
    const writes = [await f.decide(uid), await f.req(`/${uid}/read`, { who: REVIEWER, body: { revision: 1 } }), await f.reassign(uid, OTHER)];
    for (const w of writes) assert.deepEqual(code(w), [403, 'case_access_ended']);
    for (const x of [r, list, ...writes]) assert.doesNotMatch(x.text, /TITLE_MARK|VENTURE_MARK|Fund|Founder A/);
    assert.deepEqual(f.rows('SELECT * FROM review_case_decisions'), []);
  });
}

test('an inactive account is refused before anything is read', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent();
  f.db.exec('UPDATE users SET is_active=0 WHERE id=703');
  const r = await f.open(uid);
  assert.ok(r.status === 401 || r.status === 403, r.text);
  assert.doesNotMatch(r.text, /TITLE_MARK|VENTURE_MARK/);
});

test('a stranger, an adviser and an admin are told nothing exists', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent();
  for (const who of [STRANGER, ADVISOR, ADMIN, OTHER]) {
    assert.deepEqual(code(await f.open(uid, who)), [404, 'case_not_found'], String(who));
    assert.deepEqual(code(await f.decide(uid, {}, who)), [404, 'case_not_found']);
    assert.deepEqual(uids([...(await f.ok(f.req('', { who }))).mine, ...(await f.ok(f.req('', { who }))).others]), []);
    assert.deepEqual(code(await f.req('/source?kind=shortlist&project=study-one', { who })), [404, 'source_not_found']);
    assert.deepEqual(code(await f.req('/source?kind=diligence&venture=venture-a&request=51', { who })), [404, 'source_not_found']);
  }
  assert.deepEqual(code(await f.open('0'.repeat(32))), [404, 'case_not_found']);
});

test('the sender may be an adviser of the venture or an admin; a reviewer may not', async (t) => {
  const f = fixture(t);
  for (const owner of [ADVISOR, ADMIN]) {
    f.db.exec(`UPDATE research_projects SET owner_user_id=${owner} WHERE id=9`);
    for (const to of [ADVISOR, ADMIN, STRANGER]) assert.deepEqual(code(await f.post({ reviewer_user_id: to }, owner)), [409, 'reviewer_not_allowed'], `${owner} to ${to}`);
    const r = await f.post({}, owner);
    assert.equal(r.status, 201, r.text);
    assert.deepEqual([(await f.view(r.body.case.uid, owner)).as, (await f.view(r.body.case.uid, owner)).actions.accept], ['sender', 'not_the_reviewer']);
    // Someone who cannot read the venture cannot name its people, or open the case they sent.
    if (owner === ADVISOR) {
      f.db.exec("UPDATE project_members SET status='removed' WHERE user_id=704");
      assert.deepEqual(code(await f.req('/source?kind=shortlist&project=study-one', { who: ADVISOR })), [409, 'venture_not_readable']);
      assert.deepEqual(code(await f.post({}, ADVISOR)), [409, 'venture_not_readable']);
      assert.deepEqual(code(await f.open(r.body.case.uid, ADVISOR)), [403, 'case_access_ended']);
    }
  }
});

test('a study moved to another venture starts its own case there', async (t) => {
  const f = fixture(t);
  const a = await f.sent();
  await f.sent();
  await f.ok(f.decide(a.uid), 201);
  f.db.exec("INSERT INTO projects(id,uid,name,founder_id) VALUES(82,'venture-b','B',3); INSERT INTO project_members(project_id,user_id,role,status) VALUES(82,712,'cofounder','accepted'); UPDATE research_studies SET venture_project_id=82");
  const b = await f.sent({ reviewer_user_id: OTHER, expected_revision: 0, expected_assignment: null, expected_decision: null });
  assert.notEqual(b.uid, a.uid);
  assert.equal((await f.ok(f.decide(b.uid, { revision: 1 }, OTHER), 201)).case.records.effect.state, 'confirmed');
  assert.deepEqual((await f.ok(f.req('/source?kind=shortlist&project=study-one'))).review.revision, 1);
  assert.equal((await f.view(a.uid, OWNER)).closed, 'venture_unlinked');
});

test('what cannot be sent, and why', async (t) => {
  const f = fixture(t);
  const cases: Array<[any, number, string]> = [
    [{ request_id: 'x' }, 400, 'request_id_required'], [{ reviewer_user_id: null }, 400, 'reviewer_required'], [{ expected_revision: undefined }, 400, 'revision_required'],
    [{ expected_decision: 'x' }, 400, 'decision_invalid'], [{ due_at: '2026-12-03' }, 400, 'due_invalid'], [{ due_at: '2026-12-03T09:00:00' }, 400, 'due_invalid'], [{ due_at: '2026-02-30T09:00:00Z' }, 400, 'due_invalid'], [{ due_at: '2026-12-01T09:00:00Z' }, 400, 'due_in_past'],
    [{ kind: 'packet' }, 400, 'kind_invalid'], [{ project: 'study-two' }, 404, 'source_not_found'], [{ reviewer_user_id: OWNER }, 409, 'reviewer_not_allowed'], [{ action_item_id: 72 }, 404, 'follow_up_not_found'],
    [{ ...f.DD, file_uid: undefined }, 404, 'file_not_found'], [{ ...f.DD, file_uid: 'nope' }, 404, 'file_not_found'], [{ ...f.DD, dd_request_id: 99 }, 404, 'source_not_found'],
  ];
  for (const [over, status, error] of cases) assert.deepEqual(code(await f.post(over)), [status, error], JSON.stringify(over));
  const after = async (sql: string, over: any, want: [number, string]) => { f.db.exec(sql); assert.deepEqual(code(await f.post(over)), want, sql); };
  // A founder-record member can review a shortlist, but only a co-founder of the room can review its answer.
  f.db.exec("UPDATE project_members SET role='owner' WHERE user_id=703");
  assert.deepEqual(code(await f.post(f.DD)), [409, 'reviewer_not_allowed']);
  await after("UPDATE project_members SET role='cofounder' WHERE user_id=703; UPDATE data_room_files SET dd_request_id=51 WHERE id=61", f.DD, [409, 'file_already_matched']);
  await after("UPDATE data_room_files SET dd_request_id=NULL; UPDATE dd_requests SET state='received'", f.DD, [409, 'request_closed']);
  await after("UPDATE research_project_subject_notes SET status='considering'", {}, [409, 'shortlist_empty']);
  f.db.exec(`WITH RECURSIVE n(i) AS (SELECT 100 UNION ALL SELECT i+1 FROM n WHERE i<200) INSERT INTO research_project_subjects(id,project_id,owner_user_id,kind,directory_uid,name,created_by) SELECT i,9,701,'fund','f-'||i,'F',701 FROM n;
    INSERT INTO research_project_subject_notes(subject_id,status) SELECT id,'shortlisted' FROM research_project_subjects WHERE id>=100`);
  const source = await f.ok(f.req('/source?kind=shortlist&project=study-one'));
  assert.deepEqual([source.items_total, source.items.length, source.blocked], [101, 100, 'shortlist_too_long']);
  await after('SELECT 1', {}, [409, 'shortlist_too_long']);
  await after("UPDATE research_projects SET status='archived', archived_at=datetime('now')", {}, [409, 'project_archived']);
  await after('UPDATE research_studies SET venture_project_id=NULL', {}, [409, 'venture_not_linked']);
  assert.deepEqual(f.rows('SELECT * FROM review_cases'), []);
});

test('a decision is refused without its revision, reason or request id, and in a support session', async (t) => {
  const f = fixture(t);
  const { uid } = await f.sent();
  for (const [body, error] of [[{ kind: 'decline' }, 'decision_invalid'], [{ revision: undefined }, 'revision_required'], [{ request_id: 'x' }, 'request_id_required'], [{ kind: 'return' }, 'reason_required'], [{ kind: 'return', reason: 'x'.repeat(2001) }, 'reason_too_long']] as const) {
    assert.deepEqual(code(await f.decide(uid, body)), [400, error]);
  }
  assert.deepEqual(code(await f.decide(uid, {}, REVIEWER, true)), [403, 'support_read_only']);
  assert.deepEqual(code(await f.req(`/${uid}/read`, { who: REVIEWER, support: true, body: { revision: 1 } })), [403, 'support_read_only']);
  assert.equal((await f.ok(f.req(`/${uid}`, { who: REVIEWER, support: true }))).case.actions.accept, 'support_read_only');
  assert.deepEqual(code(await f.decide(uid, {}, OWNER)), [403, 'not_the_reviewer']);
});

test('an unreadable store is never an empty list', async (t) => {
  const f = fixture(t);
  await f.sent();
  const stop = f.breakWrites('SELECT c.id, c.uid, c.kind');
  assert.deepEqual(code(await f.req('', { who: REVIEWER })), [503, 'cases_unreadable']);
  stop();
});

test('no answer holds the private note, the next action, the request details or the stored key', async (t) => {
  const f = fixture(t);
  const a = await f.sent(), b = await f.sent({ ...f.DD, expected_revision: 0, expected_assignment: null });
  for (const who of [OWNER, REVIEWER]) { await f.open(a.uid, who); await f.open(b.uid, who); await f.req('', { who }); }
  await f.req('/source?kind=shortlist&project=study-one');
  await f.req('/source?kind=diligence&venture=venture-a&request=51&file=file-one');
  await f.decide(b.uid, { revision: 1 });
  assert.ok(f.responses.length >= 11);
  for (const text of f.responses) for (const mark of [PRIVATE, DETAILS, KEY, 'NEXT_ACTION_MARK']) assert.ok(!text.includes(mark), `${mark} in ${text.slice(0, 200)}`);
});

test('the follow-up links to its case for the founder who sent it, and the partner is not told', async (t) => {
  const f = fixture(t);
  await f.sent();
  // Chosen on a later send, it is kept too.
  const { uid } = await f.sent({ action_item_id: 71 });
  const founder: any = await listItems(f.env, 41, { id: OWNER, role: 'founder' } as any);
  assert.deepEqual(founder.items.map((i: any) => [i.id, i.review_case_uid]), [[71, uid]]);
  const partner: any = await listItems(f.env, 41, { id: 720, role: 'partner', partner_id: 7 } as any);
  assert.equal(partner.items.length, 1);
  assert.ok(!('review_case_uid' in partner.items[0]));
  assert.equal((await f.ok(f.req('/source?kind=shortlist&project=study-one'))).changed_since_sent, false);
  f.db.exec("UPDATE research_project_subject_notes SET rationale='New words' WHERE subject_id=1");
  assert.equal((await f.ok(f.req('/source?kind=shortlist&project=study-one'))).changed_since_sent, true);
});

test('compareItems keeps the packet’s fields by default, and takes others', () => {
  const item = (over = {}) => ({ key: 'a', kind: 'evidence', title: 'T', name: 'N', ...over });
  assert.equal(compareItems([item()], [item({ name: 'M' })]).after[0].change, 'unchanged');
  assert.deepEqual(compareItems([item()], [item({ title: 'U' })]).after[0].fields, ['title']);
  assert.deepEqual(compareItems([item()], [item({ name: 'M' })], ['name']).after[0].fields, ['name']);
  const one = { key: 'a', name: 'N', reason: null, stamp: null };
  assert.deepEqual(diffItems([one], [{ ...one, stamp: 'x' }]), { added: [], removed: [], changed: [{ before: one, after: { ...one, stamp: 'x' } }], same: 0 });
});
