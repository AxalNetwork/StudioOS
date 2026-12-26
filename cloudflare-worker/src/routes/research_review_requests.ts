/**
 * D10614 part 4 (#10614): "Request review" on an Ask answer, and the reviewer's list, at /api/research-review-requests.
 *
 * A signed-in member asks about their own answer only: another member's answer is a 404 like one that does not exist.
 * The list and "Mark reviewed" are `requireSuperAdmin`, on HQ. A branch deployment has no reviewer, so it takes no
 * request. Nobody is messaged. The store and what a reviewer may see are in `services/researchReviewRequests.ts`.
 */
import { Hono, type Context } from 'hono';
import type { Env } from '../types';
import { requireAuth, requireSuperAdmin } from '../auth';
import { logAdminAction } from '../services/adminAudit';
import { REVIEW_NOTE_LIMIT, countOpen, listRequests, markReviewed, requestReview, reviewerDto } from '../services/researchReviewRequests';
import { branchOf } from '../util/branch';
import { readJsonObject } from '../util/jsonBody';
import { decodeCursor, encodeCursor, trimPage } from '../util/keyset';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { ownAnswer } from './research';

const r = new Hono<{ Bindings: Env }>();
const PAGE = 50;

/** Our sentence for each code this router sends. */
export const REVIEW_REFUSALS = Object.freeze({
  support_read_only: 'A support session cannot ask for a review.',
  reviews_not_offered: 'This site has no reviewer, so nothing was sent.',
  request_invalid: 'Name the answer and the citation to review.',
  note_too_long: `A note may be at most ${REVIEW_NOTE_LIMIT} characters. Nothing was sent.`,
  answer_not_found: 'There is no such answer in your history.',
  citation_not_found: 'That answer has no such citation.',
  nothing_to_review: 'This source has not changed and can still be read, so there is nothing to review.',
  already_requested: 'You already asked for a review of this citation. It is waiting for a reviewer.',
  request_not_found: 'There is no such request.',
  list_invalid: 'That list address is not valid. Reload the page.',
  storage_unavailable: 'The requests could not be reached. Try again.',
});
type Code = keyof typeof REVIEW_REFUSALS;
const no = (c: Context<{ Bindings: Env }>, status: 400 | 403 | 404 | 409 | 503, code: Code) => refuse(c, status, { code, message: REVIEW_REFUSALS[code] });
const failed = (c: Context<{ Bindings: Env }>, e: unknown) => {
  console.error('[research_review_requests] failed', (e as Error)?.name ?? 'unknown');
  return no(c, 503, 'storage_unavailable');
};

/** `{ answer_uid, n, note? }`. Answers the answer as it reads now, so the page shows the request beside it. */
r.post('/', async (c) => {
  const user = await requireAuth(c);
  if (user.support_session) return no(c, 403, 'support_read_only');
  if (branchOf(c.env)) return no(c, 409, 'reviews_not_offered');
  const body = await readJsonObject(c);
  if (body instanceof Response) return body;
  const n = body.n, note = body.note ?? '';
  if (typeof body.answer_uid !== 'string' || !body.answer_uid || !Number.isSafeInteger(n) || (n as number) < 1 || typeof note !== 'string') return no(c, 400, 'request_invalid');
  if (note.trim().length > REVIEW_NOTE_LIMIT) return no(c, 400, 'note_too_long');
  try {
    const answer = await ownAnswer(c.env, user.id, body.answer_uid);
    if (!answer) return no(c, 404, 'answer_not_found');
    const sent = await requestReview(c.env, user.id, { id: answer.id, citations: answer.item.citations, conclusions: answer.item.conclusions }, n as number, note.trim() || null);
    if ('refused' in sent) return no(c, sent.refused === 'citation_not_found' ? 404 : 409, sent.refused);
    await logAdminAction(c.env, user.id, user.email, 'research_review_requested', { request_uid: sent.uid, answer_uid: body.answer_uid, n, subject: sent.subject });
    return c.json({ reviews: (await ownAnswer(c.env, user.id, body.answer_uid))!.item.reviews }, 201);
  } catch (e) { return failed(c, e); }
});

/** The reviewer's list: `?state=open` (the default) or `reviewed`, newest first, a page at a time. */
r.get('/', async (c) => {
  await requireSuperAdmin(c);
  const state = c.req.query('state') ?? 'open';
  let after: ReturnType<typeof decodeCursor>;
  try { after = decodeCursor(c.req.query('cursor'), 1); } catch { return no(c, 400, 'list_invalid'); }
  const before = after ? Number(after[0]) : null;
  if (!['open', 'reviewed'].includes(state) || (before !== null && !Number.isSafeInteger(before))) return no(c, 400, 'list_invalid');
  try {
    const [rows, open] = await Promise.all([listRequests(c.env, { reviewed: state === 'reviewed', before, limit: PAGE }), countOpen(c.env)]);
    const page = trimPage(rows, PAGE);
    return c.json({
      state, open, items: page.rows.map(reviewerDto),
      next_cursor: page.hasMore ? encodeCursor([page.rows[page.rows.length - 1].id]) : null,
    });
  } catch (e) { return failed(c, e); }
});

/** Mark one request reviewed. The member then reads "Reviewed" under their answer. */
r.post('/:uid/reviewed', async (c) => {
  const user = await requireSuperAdmin(c);
  try {
    const done = await markReviewed(c.env, user.id, c.req.param('uid'));
    if (!done) return no(c, 404, 'request_not_found');
    if (done.changed) await logAdminAction(c.env, user.id, user.email, 'research_review_marked', { request_uid: done.row.uid });
    return c.json({ item: done.row });
  } catch (e) { return failed(c, e); }
});

export const mount: RouteMount = { path: '/api/research-review-requests', router: r };
export default r;
