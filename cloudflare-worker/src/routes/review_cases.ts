/**
 * D10633 part 2 (#10633): review cases. The owner of a Research Project's shortlist, or of a venture's data room, sends
 * it to one named reviewer, who accepts it, returns it or hands it to someone else. The rows, who may see them and the
 * one-transition writes are in services/reviewCases.ts; the notices are in services/reviewCaseNotices.ts.
 *
 *   GET  /api/review-cases                      my cases: waiting on me, and the others I may see
 *   GET  /api/review-cases/source               what would be sent now, and who can review it (the source's owner)
 *   POST /api/review-cases                      send it, or send it again as the next revision (the source's owner)
 *   GET  /api/review-cases/:case?rev=n          the case as it is now; `rev` is the revision the link was made at
 *   POST /api/review-cases/:case/read           { revision }
 *   POST /api/review-cases/:case/decision       { kind: 'accept' | 'return', revision, reason?, request_id }
 *   POST /api/review-cases/:case/reassign       { reviewer_user_id, expected_assignment }
 *   POST /api/review-cases/:case/effect         { decision }: apply a recorded decision again
 *
 * A person with no part in a case gets 404, as for one that does not exist. One whose access has ended gets 403 with
 * nothing about the case in it. Every write is refused in a support session. A decision and a send carry a request id,
 * and sending the same one again answers with what was recorded, before anything about the present is asked. When a
 * send, a decision or a reassign committed and the case cannot be read back, the answer is no error:
 * `{ case: { uid, revision }, recorded: true }`.
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import { checkProjectOwner } from './research_projects';
import { roomProject } from './data_room';
import { studyBody } from './research_study_questions';
import { studyVenture } from './research_study_reviews';
import { canAccessProject } from '../services/projectAccess';
import { memberTimeZone } from '../services/agents/workBurnup';
import { getUserSettings, isInQuietHours } from '../services/userSettings';
import {
  REASON_MAX, SHORTLIST_MAX, actionCodes, applyEffect, canReview, caseDto, caseEvents, caseOfSource, changedSinceSent, decisionByRequest, decisionDto, diligenceSnapshot, effectOf,
  isoOf, listCases, newCaseUid, openFollowUps, ownFollowUp, reassignCase, recordDecision, recordRead, requireCaseViewAccess, resultOf, reviewDecisionSha, reviewersFor,
  roomFileByUid, sendRevision, sentByRequest, shortlistSnapshot, sourceClosed, stampOf, ventureRequest,
  type CaseKind, type CaseRow, type CaseView, type ProposedFile, type Reader, type ReviewDecisionKind, type ReviewItem,
} from '../services/reviewCases';
import { sendNoticeNow } from '../services/reviewCaseNotices';
import { sha256Hex } from '../services/researchPackets';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';

type Ctx = Context<{ Bindings: Env }>;
/** The one clock these routes read, so a test can hold it. */
export const caseClock = { now: () => new Date() };

const REQUEST_RE = /^[A-Za-z0-9_-]{8,64}$/;
const UID_RE = /^[a-f0-9]{32}$/;
const DUE_RE = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

const bad = (c: Ctx, code: string, message: string) => refuse(c, 400, { code, message });
const personId = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 1;
const caseNotFound = (c: Ctx) => refuse(c, 404, { code: 'case_not_found', message: 'No case is shared with you here.' });
const accessEnded = (c: Ctx) => refuse(c, 403, { code: 'case_access_ended', message: 'You no longer have access to this case.' });
const sourceNotFound = (c: Ctx) => refuse(c, 404, { code: 'source_not_found', message: 'There is nothing here that you can send for review.' });
const supportOnly = (c: Ctx) => refuse(c, 403, { code: 'support_read_only', message: 'Support sessions cannot change a review case.' });
const unreadable = (c: Ctx, raw: unknown) => refuse(c, 503, { code: 'cases_unreadable', message: 'The review cases could not be read. That is not a sign that nothing is waiting.', raw });
const nameOf = (id: number | null, name: string | null) => (id == null ? null : name || `User ${id}`);

/** The reader's clock and quiet hours. Quiet is asked once per tick, however many cases ask. */
async function readerOf(env: Env, user: User): Promise<Reader & { window: { start: string; end: string; time_zone: string } | null }> {
  const [settings, timeZone] = await Promise.all([getUserSettings(env, user.id), memberTimeZone(env, user.id)]);
  const seen = new Map<number, boolean>();
  const quiet = (at: Date) => {
    const t = at.getTime();
    if (!seen.has(t)) seen.set(t, isInQuietHours(settings, at));
    return seen.get(t)!;
  };
  const { quiet_hours_start: start, quiet_hours_end: end } = settings;
  return { user, now: caseClock.now(), timeZone, quiet, window: start && end && start !== end ? { start, end, time_zone: settings.quiet_hours_tz || 'UTC' } : null };
}

/* ------------------------------------------------------------------ the source */

type Source = {
  kind: CaseKind; venture: { id: number; founder_id: number | null }; researchProjectId: number | null; requestId: number | null; title: string;
  items: ReviewItem[]; total: number; file: ProposedFile | null; existing: CaseRow | null; blocked: string | null;
};
type Asked = { kind: unknown; project?: unknown; venture?: unknown; request?: unknown; file?: unknown };

/** The caller's own source, or the refusal. Someone else's reads as none. `replay` is asked once ownership is known and before the present is. */
async function sourceFor(c: Ctx, user: User, a: Asked, replay: () => Promise<Response | null>): Promise<Source | Response> {
  const env = c.env;
  if (a.kind === 'shortlist') {
    const project = typeof a.project === 'string' ? await checkProjectOwner(env, a.project, user.id) : null;
    if (!project) return sourceNotFound(c);
    const earlier = await replay();
    if (earlier) return earlier;
    const venture = await studyVenture(env, project.id);
    if (!venture) return refuse(c, 409, { code: 'venture_not_linked', message: 'Link this project’s study to a venture first. Its founder and co-founders can then review the shortlist.' });
    if (!(await canAccessProject(env, user, venture))) return refuse(c, 409, { code: 'venture_not_readable', message: 'You cannot read the linked venture now, so you cannot name its teammates.' });
    const { items, total } = await shortlistSnapshot(env, project.id);
    return { kind: 'shortlist', venture, researchProjectId: project.id, requestId: null, title: project.title, items, total, file: null,
      existing: await caseOfSource(env, { projectId: venture.id, researchProjectId: project.id }),
      blocked: project.status === 'archived' ? 'project_archived' : !total ? 'shortlist_empty' : total > SHORTLIST_MAX ? 'shortlist_too_long' : null };
  }
  if (a.kind !== 'diligence') return bad(c, 'kind_invalid', 'Choose a shortlist or a diligence request.');
  const room = typeof a.venture === 'string' ? await roomProject(c, user, a.venture) : null;
  const request = room?.role === 'owner' && personId(a.request) ? await ventureRequest(env, Number(room.project.id), a.request) : null;
  if (!room || !request) return sourceNotFound(c);
  const earlier = await replay();
  if (earlier) return earlier;
  const ventureId = Number(room.project.id);
  const file = typeof a.file === 'string' && a.file ? await roomFileByUid(env, ventureId, a.file) : null;
  if (a.file != null && a.file !== '' && !file) return refuse(c, 404, { code: 'file_not_found', message: 'That file is not in this data room.' });
  const items = await diligenceSnapshot(request, file);
  return { kind: 'diligence', venture: { id: ventureId, founder_id: user.founder_id == null ? null : Number(user.founder_id) }, researchProjectId: null, requestId: Number(request.id),
    title: request.title.trim().slice(0, 200) || 'Diligence request', items, total: items.length, file, existing: await caseOfSource(env, { projectId: ventureId, requestId: Number(request.id) }),
    blocked: request.withdrawn_at || request.state !== 'requested' ? 'request_closed' : file?.dd_request_id != null ? 'file_already_matched' : null };
}
const BLOCKED: Record<string, string> = {
  project_archived: 'This project is archived. Restore it before you send its shortlist.',
  shortlist_empty: 'No entry is marked Shortlisted yet.',
  shortlist_too_long: `A review holds at most ${SHORTLIST_MAX} entries. Set some aside first.`,
  request_closed: 'This request has already been answered or withdrawn.',
  file_already_matched: 'This file already answers a request.',
  effect_pending: 'The last decision has not taken effect yet. Try again in a moment.',
};

/** The latest decision has neither taken effect nor failed to. */
async function effectPending(env: Env, row: CaseRow | null): Promise<boolean> {
  return !!row?.decision_uid && effectOf((await caseEvents(env, [row.id])).get(row.id)!, row.decision_uid).state === 'pending';
}

const cases = new Hono<{ Bindings: Env }>();

cases.get('/', async (c) => {
  const user = await requireAuth(c);
  try {
    const reader = await readerOf(c.env, user);
    return c.json({ as_of: isoOf(stampOf(reader.now)), time_zone: reader.timeZone, quiet: reader.window, ...await listCases(c.env, reader) });
  } catch (e) { return unreadable(c, e); }
});

cases.get('/source', async (c) => {
  const user = await requireAuth(c);
  try {
    const q = (k: string) => c.req.query(k);
    const s = await sourceFor(c, user, { kind: q('kind'), project: q('project'), venture: q('venture'), request: Number(q('request')), file: q('file') }, async () => null);
    if (s instanceof Response) return s;
    const row = s.existing;
    const events = row ? (await caseEvents(c.env, [row.id])).get(row.id)! : [];
    const pending = !!row?.decision_uid && effectOf(events, row.decision_uid).state === 'pending';
    const waiting = !row || sourceClosed(row) ? null : row.decision_kind === 'return' ? nameOf(row.sender_user_id, row.sender_name) : row.decision_kind ? null : nameOf(row.reviewer_user_id, row.reviewer_name);
    return c.json({
      case: row ? { uid: row.uid, revision: row.revision, assignment_uid: row.assignment_uid, waiting_on: waiting, decided: !!row.decision_uid, decision_uid: row.decision_uid } : null,
      reviewers: await reviewersFor(c.env, { kind: s.kind, project_id: s.venture.id, founder_id: s.venture.founder_id }, [user.id]),
      items: s.items, items_total: s.total, changed_since_sent: row ? await changedSinceSent(c.env, row, s.kind === 'shortlist' ? s.items : null) : null,
      review: row ? await resultOf(c.env, row.id) : null, follow_ups: await openFollowUps(c.env, user.id), time_zone: await memberTimeZone(c.env, user.id),
      blocked: user.support_session ? 'support_read_only' : s.blocked ?? (pending ? 'effect_pending' : null),
    });
  } catch (e) { return unreadable(c, e); }
});

/** The due instant as the table holds it; null when none was given; undefined when it is not one. */
function dueOf(v: unknown): string | null | undefined {
  if (v == null || v === '') return null;
  const m = typeof v === 'string' ? DUE_RE.exec(v) : null;
  const at = m ? Date.parse(v as string) : Number.NaN;
  if (!m || Number.isNaN(at) || new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).toISOString().slice(0, 10) !== `${m[1]}-${m[2]}-${m[3]}`) return undefined;
  return stampOf(new Date(at));
}

/** What a write left behind, for an answer whose case cannot be read back. */
type Recorded = { revision: number; decision?: string };
/**
 * The case as this person sees it after a write, or the refusal if their part ended meanwhile. With `recorded` the
 * write has committed, so a read that fails is no error: the answer says it is recorded, and the page reads the case again.
 */
async function answer(c: Ctx, user: User, uid: string, status: 200 | 201, extra: Record<string, unknown> = {}, recorded: Recorded | null = null) {
  try {
    const v = await requireCaseViewAccess(c.env, user, uid);
    if (v === null) return caseNotFound(c);
    if (v === 'ended') return accessEnded(c);
    return c.json({ case: await caseDto(c.env, v, await readerOf(c.env, user)), ...extra }, status);
  } catch (e) {
    if (!recorded) throw e;
    console.error('[review_cases] recorded, and not read back', (e as Error)?.message);
    return c.json({ case: { uid, revision: recorded.revision }, ...(recorded.decision ? { decision: recorded.decision } : {}), recorded: true, ...extra }, status);
  }
}

cases.post('/', async (c) => {
  const user = await requireAuth(c);
  if (user.support_session) return supportOnly(c);
  const body = await studyBody(c) ?? {};
  const { request_id, reviewer_user_id, action_item_id = null, expected_revision, expected_assignment = null, expected_decision = null } = body;
  if (typeof request_id !== 'string' || !REQUEST_RE.test(request_id)) return bad(c, 'request_id_required', 'Send this request’s own id.');
  if (!personId(reviewer_user_id)) return bad(c, 'reviewer_required', 'Choose one reviewer.');
  if (!Number.isSafeInteger(expected_revision) || Number(expected_revision) < 0) return bad(c, 'revision_required', 'Send the revision you were looking at, or 0 for a first send.');
  if (expected_assignment !== null && (typeof expected_assignment !== 'string' || !UID_RE.test(expected_assignment))) return bad(c, 'assignment_invalid', 'Send the assignment you were looking at, or none for a first send.');
  if (expected_decision !== null && (typeof expected_decision !== 'string' || !UID_RE.test(expected_decision))) return bad(c, 'decision_invalid', 'Send the decision you were looking at, or none.');
  if (action_item_id !== null && !personId(action_item_id)) return bad(c, 'follow_up_invalid', 'Choose one of your open follow-ups, or none.');
  const due = dueOf(body.due_at);
  if (due === undefined) return bad(c, 'due_invalid', 'Write the due time as a date and time with its timezone.');
  const sha = await sha256Hex(JSON.stringify([body.kind, body.project ?? null, body.venture ?? null, body.dd_request_id ?? null, body.file_uid ?? null, reviewer_user_id, due, action_item_id, expected_revision, expected_assignment, expected_decision]));
  /** What this person already sent under this id: its case, or a refusal when the words differ. */
  const replay = async (): Promise<Response | null> => {
    const was = await sentByRequest(c.env, user.id, request_id);
    if (!was) return null;
    return was.request_sha256 === sha ? answer(c, user, was.uid, 200, { replay: true }, { revision: was.revision })
      : refuse(c, 409, { code: 'request_id_reused', message: 'This request id was used for something else. Send it again as a new one.' });
  };
  const s = await sourceFor(c, user, { kind: body.kind, project: body.project, venture: body.venture, request: body.dd_request_id, file: body.file_uid }, replay);
  if (s instanceof Response) return s;
  if (s.kind === 'diligence' && !s.file) return refuse(c, 404, { code: 'file_not_found', message: 'Choose the file that answers this request.' });
  if (s.blocked) return refuse(c, 409, { code: s.blocked, message: BLOCKED[s.blocked] });
  const now = caseClock.now();
  if (due && due <= stampOf(now)) return bad(c, 'due_in_past', 'Choose a due time that is still ahead.');
  if (action_item_id !== null && !(await ownFollowUp(c.env, user.id, action_item_id))) return refuse(c, 404, { code: 'follow_up_not_found', message: 'That follow-up is not one of yours.' });
  const place = { kind: s.kind, project_id: s.venture.id, founder_id: s.venture.founder_id };
  if (reviewer_user_id === user.id || !(await canReview(c.env, place, reviewer_user_id))) {
    return refuse(c, 409, { code: 'reviewer_not_allowed', message: s.kind === 'shortlist' ? 'Name the venture’s founder or an accepted co-founder, not yourself.' : 'Name an accepted co-founder of this venture.' });
  }
  const moved = (row: CaseRow | null) => refuse(c, 409, { code: 'case_changed', message: 'This case changed since you opened it. Read it again before sending.',
    extra: { revision: row?.revision ?? 0, assignment_uid: row?.assignment_uid ?? null, decision_uid: row?.decision_uid ?? null } });
  if (await effectPending(c.env, s.existing)) return refuse(c, 409, { code: 'effect_pending', message: BLOCKED.effect_pending });
  if ((s.existing?.revision ?? 0) !== expected_revision || (s.existing?.assignment_uid ?? null) !== expected_assignment || (s.existing?.decision_uid ?? null) !== expected_decision) return moved(s.existing);
  const sent = await sendRevision(c.env, { kind: s.kind, ventureId: s.venture.id, researchProjectId: s.researchProjectId, requestId: s.requestId, existing: s.existing, senderId: user.id, reviewerId: reviewer_user_id,
    title: s.title, items: s.items, file: s.file, dueAt: due, actionItemId: action_item_id, expectedRevision: Number(expected_revision), expectedAssignment: expected_assignment, expectedDecision: expected_decision, clientRequestId: request_id, sha, now: stampOf(now) });
  if (!sent) return await replay() ?? moved(await caseOfSource(c.env, s.kind === 'shortlist' ? { projectId: s.venture.id, researchProjectId: s.researchProjectId! } : { projectId: s.venture.id, requestId: s.requestId! }));
  // A later revision is told at once only when no reminder will say so: the earlier one was decided, or nothing is due.
  if (sent.newReviewer) await sendNoticeNow(c.env, { caseUid: sent.caseUid, noticeKey: `notice:assigned:${sent.assignmentUid}` }, now);
  else if (!due || s.existing?.decision_uid) await sendNoticeNow(c.env, { caseUid: sent.caseUid, noticeKey: `notice:revision:${sent.revision}` }, now);
  return answer(c, user, sent.caseUid, 201, { replay: false }, { revision: sent.revision });
});

/* ------------------------------------------------------------------ one case */

cases.get('/:case', async (c) => {
  const user = await requireAuth(c);
  try {
    const v = await requireCaseViewAccess(c.env, user, c.req.param('case'));
    if (v === null) return caseNotFound(c);
    if (v === 'ended') return accessEnded(c);
    const rev = c.req.query('rev');
    const found = await caseDto(c.env, v, await readerOf(c.env, user), rev && /^[1-9]\d{0,8}$/.test(rev) ? Number(rev) : null);
    if (user.support_session) for (const k of ['accept', 'return', 'reassign', 'retry_effect'] as const) found.actions[k] ??= 'support_read_only';
    return c.json({ case: found });
  } catch (e) { return unreadable(c, e); }
});

/** A write to a case this person has a part in, or the refusal. */
async function writeScope(c: Ctx, uid: string) {
  const user = await requireAuth(c);
  const view = await requireCaseViewAccess(c.env, user, uid);
  if (view === null) return { refused: caseNotFound(c) };
  if (view === 'ended') return { refused: accessEnded(c) };
  if (user.support_session) return { refused: supportOnly(c) };
  return { user, view, body: await studyBody(c) ?? {} };
}
const reassigned = (c: Ctx, row: CaseRow) => refuse(c, 409, { code: 'case_reassigned', message: 'Someone else is the reviewer of this case now. Nothing was changed.',
  extra: { reviewer_name: nameOf(row.reviewer_user_id, row.reviewer_name), at: isoOf(row.assigned_at) } });
const notTheReviewer = (c: Ctx, row: CaseRow) => refuse(c, 403, { code: 'not_the_reviewer', message: 'Only the named reviewer can do this.', extra: { reviewer_name: nameOf(row.reviewer_user_id, row.reviewer_name) } });
const alreadyDecided = (c: Ctx, row: CaseRow, userId: number) => refuse(c, 409, { code: 'already_decided', message: 'This revision already holds a decision. Nothing was changed.', extra: { decision: decisionDto(row, userId) } });
const caseClosed = (c: Ctx, row: CaseRow) => refuse(c, 409, { code: 'case_closed', message: 'This case takes no more review. Its source was closed.', extra: { reason: sourceClosed(row) } });
const caseMoved = (c: Ctx, row: CaseRow) => refuse(c, 409, { code: 'case_changed', message: 'This case changed since you opened it. Read it again.', extra: { revision: row.revision, assignment_uid: row.assignment_uid } });

cases.post('/:case/read', async (c) => {
  const s = await writeScope(c, c.req.param('case'));
  if ('refused' in s) return s.refused;
  const { row, as, tie } = s.view;
  if (as === 'former') return reassigned(c, row);
  if (as === 'sender') return notTheReviewer(c, row);
  const revision = s.body.revision;
  if (!personId(revision) || revision > row.revision || revision < Math.min(...tie.namings.map((n) => n.revision))) return bad(c, 'revision_required', 'Send the revision you read.');
  const read = await recordRead(c.env, { row, userId: s.user.id, revision, now: stampOf(caseClock.now()) });
  return read ? c.json({ read }) : reassigned(c, row);
});

cases.post('/:case/decision', async (c) => {
  const s = await writeScope(c, c.req.param('case'));
  if ('refused' in s) return s.refused;
  const { user, view, body } = s;
  if (body.kind !== 'accept' && body.kind !== 'return') return bad(c, 'decision_invalid', 'Choose Accept or Return.');
  const kind: ReviewDecisionKind = body.kind, revision = body.revision, request_id = body.request_id;
  if (!personId(revision)) return bad(c, 'revision_required', 'Send the revision you are deciding on.');
  if (typeof request_id !== 'string' || !REQUEST_RE.test(request_id)) return bad(c, 'request_id_required', 'Send this decision’s own request id.');
  if (body.reason != null && typeof body.reason !== 'string') return bad(c, 'reason_required', 'Write the reason.');
  const reason = (body.reason as string | null | undefined)?.trim() || null;
  if (reason && reason.length > REASON_MAX) return bad(c, 'reason_too_long', `Keep the reason under ${REASON_MAX.toLocaleString('en-US')} characters.`);
  if (kind === 'return' && !reason) return bad(c, 'reason_required', 'Say why you are returning it.');
  const uid = view.row.uid, sha = await reviewDecisionSha(uid, kind, revision, reason);
  // Before any check of what is true now: a lost answer is sent again to learn what was recorded then.
  const replay = async (): Promise<Response | null> => {
    const was = await decisionByRequest(c.env, user.id, request_id);
    if (!was) return null;
    return was.case_uid === uid && was.request_sha256 === sha ? answer(c, user, uid, 200, { replay: true }, { revision, decision: was.uid })
      : refuse(c, 409, { code: 'request_id_reused', message: 'This request id was used for another decision. Send it again as a new one.' });
  };
  const earlier = await replay();
  if (earlier) return earlier;
  /** Why it does not apply now, or null. Asked before the write, and again when the write finds the case changed. */
  const blocked = ({ row, as }: CaseView): Response | null => {
    if (as === 'former') return reassigned(c, row);
    if (as === 'sender') return notTheReviewer(c, row);
    if (revision !== row.revision) return refuse(c, 409, { code: 'case_revision_stale', message: `Revision ${row.revision} is newer. Your decision on ${revision} was not applied.`, extra: { latest_revision: row.revision } });
    const code = actionCodes(row, as, effectOf([], null))[kind];
    if (code === 'already_decided') return alreadyDecided(c, row, user.id);
    if (code === 'case_closed') return caseClosed(c, row);
    return code ? refuse(c, 409, { code, message: 'The file changed after it was sent. Return the case, or ask for it to be sent again.' }) : null;
  };
  const no = blocked(view);
  if (no) return no;
  const now = caseClock.now(), decision = newCaseUid();
  if (!(await recordDecision(c.env, { uid: decision, caseUid: uid, reviewerId: user.id, kind, revision, reason, requestId: request_id, sha, assignmentUid: view.row.assignment_uid, now: stampOf(now) }))) {
    const twice = await replay();
    if (twice) return twice;
    const after = await requireCaseViewAccess(c.env, user, uid);
    return after === null ? caseNotFound(c) : after === 'ended' ? accessEnded(c) : blocked(after) ?? caseMoved(c, after.row);
  }
  // The decision stands from here. What follows is recorded on its own, and the five-minute sweep finishes what fails.
  try { await applyEffect(c.env, decision, now); } catch (e) { console.error('[review_cases] effect not applied', (e as Error)?.message); }
  await sendNoticeNow(c.env, { caseUid: uid, noticeKey: `notice:decided:${decision}` }, now);
  return answer(c, user, uid, 201, { replay: false }, { revision, decision });
});

cases.post('/:case/reassign', async (c) => {
  const s = await writeScope(c, c.req.param('case'));
  if ('refused' in s) return s.refused;
  const { user, view: { row, as }, body } = s;
  const to = body.reviewer_user_id, expected = body.expected_assignment;
  if (!personId(to)) return bad(c, 'reviewer_required', 'Choose the new reviewer.');
  if (typeof expected !== 'string' || !UID_RE.test(expected)) return bad(c, 'assignment_invalid', 'Send the assignment you were looking at.');
  // A lost answer sent again: the case is already with that person.
  if (expected !== row.assignment_uid && row.reviewer_user_id === to) return answer(c, user, row.uid, 200, {}, { revision: row.revision });
  if (as === 'former' || expected !== row.assignment_uid) return reassigned(c, row);
  if (row.decision_uid) return alreadyDecided(c, row, user.id);
  if (sourceClosed(row)) return caseClosed(c, row);
  if (to === row.reviewer_user_id || to === row.sender_user_id || !(await canReview(c.env, row, to))) {
    return refuse(c, 409, { code: 'reviewer_not_allowed', message: 'That person cannot review this case.' });
  }
  const now = caseClock.now();
  const assignment = await reassignCase(c.env, { row, expected, reviewerId: to, byUserId: user.id, now: stampOf(now) });
  if (!assignment) {
    const after = await requireCaseViewAccess(c.env, user, row.uid);
    if (after === null) return caseNotFound(c);
    if (after === 'ended') return accessEnded(c);
    return after.row.assignment_uid !== expected ? reassigned(c, after.row) : after.row.decision_uid ? alreadyDecided(c, after.row, user.id) : caseMoved(c, after.row);
  }
  await sendNoticeNow(c.env, { caseUid: row.uid, noticeKey: `notice:assigned:${assignment}` }, now);
  return answer(c, user, row.uid, 200, {}, { revision: row.revision });
});

cases.post('/:case/effect', async (c) => {
  const s = await writeScope(c, c.req.param('case'));
  if ('refused' in s) return s.refused;
  const { user, view: { row, as }, body } = s;
  if (as === 'former') return reassigned(c, row);
  if (typeof body.decision !== 'string' || body.decision !== row.decision_uid) {
    return refuse(c, 409, { code: 'case_revision_stale', message: 'That decision is not on the current revision.', extra: { latest_revision: row.revision } });
  }
  if (effectOf((await caseEvents(c.env, [row.id])).get(row.id)!, row.decision_uid).state === 'confirmed') return refuse(c, 409, { code: 'effect_confirmed', message: 'This decision has already taken effect.' });
  try { await applyEffect(c.env, body.decision, caseClock.now()); } catch (e) { console.error('[review_cases] effect not applied', (e as Error)?.message); }
  return answer(c, user, row.uid, 200);
});

export { cases as reviewCasesRouter };

export const mount: RouteMount[] = [{ path: '/api/review-cases', router: cases }];
