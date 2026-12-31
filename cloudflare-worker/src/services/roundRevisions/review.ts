/**
 * D10647 part 5 (#10647): sending a revision to a named reviewer, their verdict, and making an accepted revision the
 * investor view (RRV-06). Each is one immutable row, and each INSERT holds its own rule, so of two people acting at once
 * one is refused and stores nothing.
 *
 *   - A reviewer can open the round and is neither the person who made the revision nor the one who sends it.
 *   - A verdict is about the version its reviewer was shown. A later revision, a withdrawn request or figures that moved
 *     since stop it.
 *   - Accepting does not issue. The owner replaces the investor view, and only with the latest accepted revision.
 */
import type { Env } from '../../types';
import { notify } from '../notify';
import type { Person } from './access';
import type { Scope } from './position';
import { moved, packetOf, readPacket, type Packet } from './packet';
import { revisionRead } from './read';
import { RoundRefusal, invalid } from './refusal';
import { audit, hashOf, isUnique, known, requestKey, reused, revisionByUid, type RevisionRow } from './store';

const changed = () => new RoundRefusal(409, 'revision_changed', 'This revision changed since you opened it. Nothing was saved. Read it again.');
const late = (r: RevisionRow, now: number) => new RoundRefusal(409, 'revision_superseded', `That was for r${r.revision}; r${now} is the current draft. Nothing was saved.`, { current_revision: now });
const latestNumber = async (env: Env, roundId: number) => Number((await env.DB.prepare('SELECT MAX(revision) AS n FROM raise_round_revisions WHERE round_id = ?').bind(roundId).first<{ n: number }>())?.n ?? 0);

/** What the revision adds up to now, and who may review it. A part that cannot be read stops the write: nothing is guessed. */
async function now(env: Env, s: Scope, uid: string, today: string): Promise<{ packet: Packet; reviewers: Person[] }> {
  const d = await revisionRead(env, s, uid, today), p = packetOf(d);
  if (!p.ok) throw new RoundRefusal(503, 'packet_unreadable', `${p.reason} Nothing was saved. Try again.`);
  if (d.reviewers.state === 'unreadable') throw new RoundRefusal(503, 'people_unreadable', `${d.reviewers.reason} Nothing was saved. Try again.`);
  return { packet: p.packet, reviewers: d.reviewers.items };
}

/** An in-app notice. A notice that does not go out never undoes what was saved, so the answer says whether it did. */
async function tell(env: Env, s: Scope, userId: number, type: string, title: string): Promise<boolean> {
  try { return (await notify(env, { userId, type, category: 'deals', channels: ['in_app'], title, link: `/raise/status?project_id=${s.projectId}` })) !== null; } catch { return false; }
}

/** Send the latest revision to one reviewer, or withdraw that request. */
export async function setReview(env: Env, s: Scope, uid: string, body: Record<string, unknown>, today: string) {
  known(body, ['state', 'expected_seq', 'reviewer_user_id']);
  const to = body.state;
  if (to !== 'in_review' && to !== 'withdrawn') throw new RoundRefusal(400, 'state_invalid', 'A revision can be sent for review, or that request withdrawn. Accepting one is its reviewer’s decision.');
  if (typeof body.expected_seq !== 'number' || !Number.isInteger(body.expected_seq) || body.expected_seq < 0) throw new RoundRefusal(400, 'expected_seq_required', 'Read the revision again, then change it.');
  const r = await revisionByUid(env, s.projectId, uid), asked = r.review_state === 'in_review' && r.review_id !== null, reviewer = body.reviewer_user_id;
  if (to === 'in_review' && (typeof reviewer !== 'number' || !Number.isInteger(reviewer))) throw new RoundRefusal(400, 'reviewer_required', 'Choose who reviews this revision.', { field: 'reviewer_user_id' });
  if (r.latest && !r.verdict && (to === 'withdrawn' ? r.review_state === to : asked && r.reviewer_user_id === reviewer)) return { state: 'unchanged' as const, uid, review: to, seq: r.review_seq, told: false };
  if (!r.latest) throw new RoundRefusal(409, 'revision_superseded', 'A later revision exists. Only the latest one can be sent for review.');
  if (to === 'withdrawn' && r.review_state !== 'in_review') throw new RoundRefusal(409, 'not_in_review', 'This revision is not in review, so there is no request to withdraw.');
  if (to === 'withdrawn' && r.verdict) throw new RoundRefusal(409, 'verdict_given', 'Its reviewer has already decided, so there is no request to withdraw.');
  if (to === 'in_review' && asked && !r.verdict) throw new RoundRefusal(409, 'already_in_review', 'This revision is with another reviewer. Withdraw that request first.');
  let packet: Packet | null = null;
  if (to === 'in_review') {
    if (r.issued_seq !== null) throw new RoundRefusal(409, 'already_issued', `r${r.revision} is the investor view already.`);
    const read = await now(env, s, uid, today);
    if (!read.reviewers.some((p) => p.user_id === reviewer)) throw new RoundRefusal(400, 'reviewer_cannot_review', 'Choose another founder on this venture. The person who made or sends a revision does not review it.', { field: 'reviewer_user_id' });
    if (r.verdict === 'accepted') {
      const was = readPacket(r.packet_json);
      if (was && !moved(was, read.packet)) throw new RoundRefusal(409, 'already_accepted', `r${r.revision} is accepted already. It can replace the investor view.`);
    }
    packet = read.packet;
  }
  const seq = body.expected_seq + 1, reviewUid = crypto.randomUUID();
  const statements = [
    // A verdict that lands first keeps a withdrawal out: `verdict_given` above says the same to a slower press.
    env.DB.prepare(`INSERT INTO raise_round_revision_events (project_id, revision_id, seq, state, actor_user_id)
        SELECT r.project_id, r.id, m.n + 1, ?, ? FROM raise_round_revisions r JOIN raise_rounds d ON d.id = r.round_id AND d.status = 'active',
            (SELECT COALESCE(MAX(seq), 0) AS n FROM raise_round_revision_events WHERE revision_id = ?) m
         WHERE r.id = ? AND r.project_id = ? AND m.n = ? AND r.revision = (SELECT MAX(revision) FROM raise_round_revisions WHERE round_id = r.round_id)
           AND (? = 'in_review' OR NOT EXISTS (SELECT 1 FROM raise_round_verdicts v WHERE v.review_id = ?))`)
      .bind(to, s.user.id, r.id, r.id, s.projectId, body.expected_seq, to, r.review_id ?? 0),
  ];
  if (packet) statements.push(env.DB.prepare(`INSERT INTO raise_round_reviews (uid, project_id, revision_id, event_id, reviewer_user_id, asked_by_user_id, packet_json)
      SELECT ?, e.project_id, e.revision_id, e.id, ?, ?, ? FROM raise_round_revision_events e WHERE changes() > 0 AND e.revision_id = ? AND e.seq = ?`)
    .bind(reviewUid, reviewer, s.user.id, JSON.stringify(packet), r.id, seq));
  statements.push(audit(env, s, packet ? 'round_revision_sent_for_review' : 'round_revision_review_withdrawn', packet ? `Sent round r${r.revision} for review.` : `Withdrew the review request for round r${r.revision}.`, uid));
  try {
    const [ins] = await env.DB.batch(statements);
    if (!ins.meta.changes) throw changed();
  } catch (e) { if (isUnique(e)) throw changed(); throw e; }
  const told = packet ? await tell(env, s, Number(reviewer), 'round_review_asked', `You are asked to review round revision r${r.revision}.`)
    : r.reviewer_user_id !== null && r.review_id !== null ? await tell(env, s, r.reviewer_user_id, 'round_review_withdrawn', `The request to review round revision r${r.revision} was withdrawn.`) : false;
  return { state: 'saved' as const, uid, review: to, seq, told };
}

type ReviewRow = { id: number; revision_uid: string; reviewer_user_id: number; reviewer_name: string | null; asked_by_user_id: number };
const VERDICTS = ['accepted', 'returned', 'declined'] as const;

/** The reviewer's one decision on the version they were sent. */
export async function decide(env: Env, s: Scope, reviewUid: string, body: Record<string, unknown>, today: string) {
  known(body, ['verdict', 'reason', 'request_key']);
  const q = await env.DB.prepare(`SELECT q.id, r.uid AS revision_uid, q.reviewer_user_id, u.name AS reviewer_name, q.asked_by_user_id FROM raise_round_reviews q
      JOIN raise_round_revisions r ON r.id = q.revision_id LEFT JOIN users u ON u.id = q.reviewer_user_id WHERE q.uid = ? AND q.project_id = ?`).bind(reviewUid, s.projectId).first<ReviewRow>();
  if (!q) throw new RoundRefusal(404, 'review_not_found', 'That review is not on this venture.');
  if (q.reviewer_user_id !== s.user.id) throw new RoundRefusal(403, 'not_the_reviewer', `Only ${q.reviewer_name || 'the named reviewer'} decides on this revision.`);
  const key = requestKey(body), hash = await hashOf({ ...body, review: reviewUid });
  const again = async () => {
    const v = await env.DB.prepare('SELECT verdict, request_hash FROM raise_round_verdicts WHERE project_id = ? AND request_key = ?').bind(s.projectId, key).first<{ verdict: string; request_hash: string }>();
    if (v && v.request_hash !== hash) throw reused();
    return v ? { state: 'repeated' as const, uid: q.revision_uid, verdict: v.verdict, told: false } : null;
  };
  const done = await again();
  if (done) return done;
  const verdict = body.verdict as typeof VERDICTS[number];
  if (!VERDICTS.includes(verdict)) throw invalid('A verdict is accepted, returned or declined.', 'verdict');
  // Line breaks are kept: a reason can be a list.
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length > 1000 || (body.reason != null && typeof body.reason !== 'string')) throw invalid('A reason is text of up to 1,000 characters.', 'reason');
  if (verdict !== 'accepted' && !reason) throw invalid('Say what has to change, or why it is declined.', 'reason');
  const r = await revisionByUid(env, s.projectId, q.revision_uid);
  const stands = async (row: RevisionRow) => {
    if (!row.latest) throw late(row, await latestNumber(env, row.round_id));
    // The row holds the review of its last event, and a withdrawal has none.
    if (row.review_id !== q.id) throw new RoundRefusal(409, 'request_withdrawn', 'This request was withdrawn. Nothing was saved.');
    if (row.verdict) throw new RoundRefusal(409, 'verdict_given', 'You have already decided on this version. A decision is not changed.');
  };
  await stands(r);
  if (verdict === 'accepted') await still(env, s, r, today, 'accepted');
  let wrote = 0;
  try {
    const [ins] = await env.DB.batch([
      env.DB.prepare(`INSERT INTO raise_round_verdicts (project_id, review_id, verdict, reason, reviewer_user_id, request_key, request_hash)
          SELECT q.project_id, q.id, ?, ?, ?, ?, ? FROM raise_round_reviews q JOIN raise_round_revision_events e ON e.id = q.event_id
              JOIN raise_round_revisions r ON r.id = q.revision_id JOIN raise_rounds d ON d.id = r.round_id AND d.status = 'active'
           WHERE q.id = ? AND q.reviewer_user_id = ? AND e.seq = (SELECT MAX(seq) FROM raise_round_revision_events WHERE revision_id = r.id)
             AND r.revision = (SELECT MAX(revision) FROM raise_round_revisions WHERE round_id = r.round_id)`)
        .bind(verdict, reason || null, s.user.id, key, hash, q.id, s.user.id),
      audit(env, s, `round_revision_${verdict}`, `${{ accepted: 'Accepted', returned: 'Returned', declined: 'Declined' }[verdict]} round r${r.revision} as its reviewer.`, r.uid),
    ]);
    wrote = Number(ins.meta.changes);
  } catch (e) { if (!isUnique(e)) throw e; }
  if (!wrote) {
    const twin = await again();
    if (twin) return twin;
    await stands(await revisionByUid(env, s.projectId, q.revision_uid));
    throw changed();
  }
  const told = await tell(env, s, q.asked_by_user_id, `round_review_${verdict}`, `Round revision r${r.revision} was ${verdict} by its reviewer.`);
  return { state: 'saved' as const, uid: r.uid, verdict, told };
}

/** Refuses when what the reviewer was shown is not what the round adds up to now. */
async function still(env: Env, s: Scope, r: RevisionRow, today: string, word: string) {
  const was = readPacket(r.packet_json);
  if (!was) throw new RoundRefusal(503, 'packet_unreadable', 'What the reviewer was shown could not be read. Nothing was saved.');
  if (moved(was, (await now(env, s, r.uid, today)).packet)) throw new RoundRefusal(409, 'packet_changed', `The cap table or the plan changed since r${r.revision} was sent, so it cannot be ${word} on the figures its reviewer was shown. Send it for review again.`);
}

/** Make the latest accepted revision the investor view. It is a record in StudioOS: nobody is sent anything. */
export async function issue(env: Env, s: Scope, uid: string, body: Record<string, unknown>, today: string) {
  known(body, ['review_uid']);
  if (typeof body.review_uid !== 'string' || !body.review_uid) throw invalid('Say which accepted review this rests on.', 'review_uid');
  const r = await revisionByUid(env, s.projectId, uid);
  if (r.issued_now) return { state: 'unchanged' as const, uid, revision: r.revision };
  if (!r.latest) throw late(r, await latestNumber(env, r.round_id));
  if (r.verdict !== 'accepted') throw new RoundRefusal(409, 'not_accepted', `r${r.revision} is not accepted. An unapproved revision cannot replace the investor view.`);
  if (r.review_uid !== body.review_uid) throw changed();
  await still(env, s, r, today, 'issued');
  let wrote = 0;
  try {
    const [ins] = await env.DB.batch([
      env.DB.prepare(`INSERT INTO raise_round_issued (project_id, round_id, seq, revision_id, review_id, issued_by_user_id)
          SELECT r.project_id, r.round_id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM raise_round_issued WHERE round_id = r.round_id), r.id, q.id, ?
            FROM raise_round_revisions r JOIN raise_rounds d ON d.id = r.round_id AND d.status = 'active' JOIN raise_round_reviews q ON q.revision_id = r.id
              JOIN raise_round_revision_events e ON e.id = q.event_id JOIN raise_round_verdicts v ON v.review_id = q.id AND v.verdict = 'accepted'
           WHERE r.id = ? AND q.id = ? AND e.seq = (SELECT MAX(seq) FROM raise_round_revision_events WHERE revision_id = r.id)
             AND r.revision = (SELECT MAX(revision) FROM raise_round_revisions WHERE round_id = r.round_id)`).bind(s.user.id, r.id, r.review_id),
      audit(env, s, 'round_revision_issued', `Made round r${r.revision} the investor view.`, uid),
    ]);
    wrote = Number(ins.meta.changes);
  } catch (e) { if (!isUnique(e)) throw e; }
  if (wrote) return { state: 'saved' as const, uid, revision: r.revision };
  const after = await revisionByUid(env, s.projectId, uid);
  if (after.issued_now) return { state: 'unchanged' as const, uid, revision: r.revision };
  if (!after.latest) throw late(after, await latestNumber(env, r.round_id));
  throw changed();
}
