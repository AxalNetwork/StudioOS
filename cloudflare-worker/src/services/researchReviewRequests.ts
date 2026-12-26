/**
 * D10614 part 4 (#10614): a member asks a reviewer to look at one source of an Ask answer that changed, was withdrawn,
 * or has no version to compare. The request is stored and read at Research › Library › Corrections (a Super Admin only);
 * nobody is messaged (owner answers 1A and 2A, 2026-12-23), and the member sees its state under the answer.
 *
 * WHAT A REVIEWER IS SHOWN. The member's note, who asked, and the source reference: the document's own id, the citation
 * number and the versions. Never the passage, the document's title, the question or the answer. What the request is
 * about is worked out here from the source as it stands, never taken from the caller.
 */
import type { Env } from '../types';
import { branchOf } from '../util/branch';
import type { conclusionsOf } from './citedConclusions';

export const REVIEW_SUBJECTS = ['correction', 'withdrawal', 'no_version'] as const;
export type ReviewSubject = typeof REVIEW_SUBJECTS[number];
export const REVIEW_NOTE_LIMIT = 1000;

/** One citation as it is served now (`servable`, then `markCited`). */
export type ServedCitation = {
  n?: number | null; cited?: boolean; document_uid?: unknown;
  withheld?: { reason?: unknown } | null;
  source_version?: { state?: unknown; cited?: { version: number } | null; current?: { version: number } | null } | null;
};
type Conclusions = ReturnType<typeof conclusionsOf>;

/** What a review of this citation would be about, or null when there is nothing to review. */
export function reviewSubject(citation: ServedCitation): ReviewSubject | null {
  // Retrieved context the answer never relied on, and a check that failed, are not a change to review.
  if (citation.cited !== true || citation.withheld?.reason === 'unreadable') return null;
  if (citation.withheld) return 'withdrawal';
  const state = citation.source_version?.state;
  return state === 'changed' ? 'correction' : state === 'not_recorded' ? 'no_version' : null;
}

interface Row {
  id: number; uid: string; answer_id: number; citation_n: number; document_uid: string | null; subject: ReviewSubject;
  withheld_reason: string | null; cited_version: number | null; current_version: number | null;
  dependent: number | null; independent: number | null; note: string | null; created_at: string; reviewed_at: string | null;
  requested_by_user_id: number; requested_by_name?: string | null; reviewed_by_name?: string | null; reviewed_by_user_id: number | null;
}

/** A request as its own author reads it. */
const ownDto = (r: Row) => ({ uid: r.uid, n: r.citation_n, subject: r.subject, note: r.note, requested_at: r.created_at, reviewed_at: r.reviewed_at });

/** A request as a reviewer reads it. */
export const reviewerDto = (r: Row) => ({
  uid: r.uid, n: r.citation_n, subject: r.subject, source: r.document_uid, withheld_reason: r.withheld_reason,
  cited_version: r.cited_version, current_version: r.current_version, dependent: r.dependent, independent: r.independent,
  note: r.note, requested_at: r.created_at, requested_by: { id: r.requested_by_user_id, name: r.requested_by_name ?? null },
  reviewed_at: r.reviewed_at, reviewed_by: r.reviewed_by_user_id == null ? null : { id: r.reviewed_by_user_id, name: r.reviewed_by_name ?? null },
});

export type AnswerReviews = {
  /** `not_offered`: a branch deployment, which has no reviewer. `unreadable`: the requests could not be read. */
  state: 'ready' | 'unreadable' | 'not_offered';
  /** Citations the member may ask about now: something moved, and no request for it is open. */
  offered: Array<{ n: number; subject: ReviewSubject }>;
  items: Array<ReturnType<typeof ownDto>>;
};

/** Every request `userId` made about these answers, by answer id. Null when they could not be read. */
export async function requestsFor(env: Env, userId: number, answerIds: number[]): Promise<Map<number, Row[]> | null> {
  const out = new Map<number, Row[]>();
  if (!answerIds.length || branchOf(env)) return out;
  try {
    const rows = (await env.DB.prepare(
      `SELECT * FROM research_review_requests
        WHERE requested_by_user_id = ? AND answer_id IN (SELECT value FROM json_each(?)) ORDER BY id`,
    ).bind(userId, JSON.stringify(answerIds)).all<Row>()).results || [];
    for (const row of rows) out.set(row.answer_id, [...(out.get(row.answer_id) ?? []), row]);
    return out;
  } catch (e) {
    console.error('[researchReviewRequests] requests unreadable', (e as Error)?.name);
    return null;
  }
}

/** What one answer's own page shows about reviews. */
export function answerReviews(env: Env, citations: ServedCitation[], requests: Row[] | null): AnswerReviews {
  if (branchOf(env)) return { state: 'not_offered', offered: [], items: [] };
  if (!requests) return { state: 'unreadable', offered: [], items: [] };
  const open = new Set(requests.filter((r) => !r.reviewed_at).map((r) => r.citation_n));
  const offered = citations.flatMap((c, i) => {
    const n = numberOf(c, i), subject = reviewSubject(c);
    return subject && !open.has(n) ? [{ n, subject }] : [];
  });
  return { state: 'ready', offered, items: requests.map(ownDto) };
}

const numberOf = (c: ServedCitation, i: number) => (Number.isInteger(c?.n) && (c.n as number) > 0 ? (c.n as number) : i + 1);

export type ReviewRefusal = 'citation_not_found' | 'nothing_to_review' | 'already_requested';

/**
 * Store one request. `citations` and `conclusions` are the caller's own answer as served now. The insert decides a race:
 * a second open request for the same citation writes nothing.
 */
export async function requestReview(env: Env, userId: number, answer: {
  id: number; citations: ServedCitation[]; conclusions: Conclusions;
}, n: number, note: string | null): Promise<{ refused: ReviewRefusal } | { uid: string; subject: ReviewSubject }> {
  const citation = answer.citations.find((c, i) => numberOf(c, i) === n);
  if (!citation) return { refused: 'citation_not_found' };
  const subject = reviewSubject(citation);
  if (!subject) return { refused: 'nothing_to_review' };
  const relying = answer.conclusions.filter((c) => c.refs.some((r) => r.n === n));
  const count = (state: string) => (subject === 'no_version' ? null : relying.filter((c) => c.state === state).length);
  const uid = crypto.randomUUID().replace(/-/g, '');
  const written = await env.DB.prepare(
    `INSERT INTO research_review_requests
       (uid, requested_by_user_id, answer_id, citation_n, document_uid, subject, withheld_reason, cited_version, current_version, dependent, independent, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (answer_id, citation_n) WHERE reviewed_at IS NULL DO NOTHING`,
  ).bind(
    uid, userId, answer.id, n, typeof citation.document_uid === 'string' ? citation.document_uid : null, subject,
    typeof citation.withheld?.reason === 'string' ? citation.withheld.reason : null,
    citation.source_version?.cited?.version ?? null, citation.source_version?.current?.version ?? null,
    count('affected'), count('independent'), note,
  ).run();
  return Number(written.meta?.changes ?? 0) === 1 ? { uid, subject } : { refused: 'already_requested' };
}

/** The reviewer's list, newest first: the open requests, or the reviewed ones. One row past `limit` says there is more. */
export async function listRequests(env: Env, { reviewed, before, limit }: { reviewed: boolean; before: number | null; limit: number }) {
  const from = before ?? Number.MAX_SAFE_INTEGER;
  const rows = reviewed
    ? await env.DB.prepare(
      `SELECT r.*, a.name AS requested_by_name, b.name AS reviewed_by_name FROM research_review_requests r
       LEFT JOIN users a ON a.id = r.requested_by_user_id LEFT JOIN users b ON b.id = r.reviewed_by_user_id WHERE r.reviewed_at IS NOT NULL AND r.id < ? ORDER BY r.id DESC LIMIT ?`,
    ).bind(from, limit + 1).all<Row>()
    : await env.DB.prepare(
      `SELECT r.*, a.name AS requested_by_name, b.name AS reviewed_by_name FROM research_review_requests r
       LEFT JOIN users a ON a.id = r.requested_by_user_id LEFT JOIN users b ON b.id = r.reviewed_by_user_id WHERE r.reviewed_at IS NULL AND r.id < ? ORDER BY r.id DESC LIMIT ?`,
    ).bind(from, limit + 1).all<Row>();
  return rows.results || [];
}

export async function countOpen(env: Env): Promise<number> {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM research_review_requests WHERE reviewed_at IS NULL').first<{ n: number }>();
  return Number(row!.n);
}

/** Mark one request reviewed. The first reviewer stands: a repeat changes nothing. Null when there is no such request. */
export async function markReviewed(env: Env, reviewerId: number, uid: string): Promise<{ row: ReturnType<typeof reviewerDto>; changed: boolean } | null> {
  const done = await env.DB.prepare(
    `UPDATE research_review_requests SET reviewed_at = datetime('now'), reviewed_by_user_id = ? WHERE uid = ? AND reviewed_at IS NULL`,
  ).bind(reviewerId, uid).run();
  const row = await env.DB.prepare(
      `SELECT r.*, a.name AS requested_by_name, b.name AS reviewed_by_name FROM research_review_requests r
       LEFT JOIN users a ON a.id = r.requested_by_user_id LEFT JOIN users b ON b.id = r.reviewed_by_user_id WHERE r.uid = ?`,
  ).bind(uid).first<Row>();
  return row ? { row: reviewerDto(row), changed: Number(done.meta?.changes ?? 0) === 1 } : null;
}
