/**
 * D10640 part 6 (#10640) — opens a Grow › Feedback item from an opportunity's dispute or loss. The Worker writes its
 * words from the records: the reasons, the deliverable's title and the buyer's criterion. Never an amount, a contact, a
 * customer's name or a note, and nothing the request sends.
 */
import type { Env, User } from '../types';
import { oneOf, Refused } from './growWriters';
import { logOpportunity, opportunityId } from './growOpportunityDelivery';
import type { Access } from './growOpportunityAccess';

type Source = { key: string; deliverable: number | null; lines: [string, string | null][] };

async function disputeOf(env: Env, opp: number, uid: unknown): Promise<Source> {
  const d = await env.DB.prepare(`SELECT d.id, d.title, e.revision, e.reason FROM grow_opportunity_deliverables d LEFT JOIN grow_opportunity_delivery_events e ON e.deliverable_id = d.id AND e.kind = 'disputed'
    WHERE d.uid = ? AND d.opportunity_id = ? ORDER BY e.revision DESC LIMIT 1`).bind(typeof uid === 'string' ? uid : '', opp).first<{ id: number; title: string; revision: number | null; reason: string | null }>();
  if (!d) throw new Refused(404, 'No such deliverable', 'deliverable_uid');
  if (d.revision == null) throw new Refused(409, 'The buyer has not disputed this deliverable', 'deliverable_uid', { code: 'nothing_to_review' });
  return { key: `dispute:${d.id}:${d.revision}`, deliverable: d.id, lines: [['Disputed deliverable', d.title], ['Reason', d.reason]] };
}

async function lossOf(env: Env, opp: number): Promise<Source> {
  const o = (await env.DB.prepare(`SELECT o.stage, o.lost_reason,
      (SELECT MAX(revision) FROM grow_opportunity_events WHERE opportunity_id = o.id AND json_extract(changes_json, '$.lost_reason.to') IS NOT NULL) AS revision,
      (SELECT e.reason FROM grow_opportunity_delivery_events e JOIN grow_opportunity_deliverables d ON d.id = e.deliverable_id WHERE d.opportunity_id = o.id AND e.kind = 'recovery' ORDER BY e.id DESC LIMIT 1) AS support
    FROM grow_opportunities o WHERE o.id = ?`).bind(opp).first<{ stage: string; lost_reason: string | null; revision: number | null; support: string | null }>())!;
  if (o.stage !== 'lost') throw new Refused(409, 'This customer is not lost', 'kind', { code: 'nothing_to_review' });
  return { key: `lost:${o.revision}`, deliverable: null, lines: [['Why the customer was lost', o.lost_reason], ['Support problem', o.support]] };
}

export async function openReview(env: Env, pid: number, user: User, uid: string, b: Record<string, unknown>, access: Access, now = new Date()): Promise<{ feedback_uid: string; repeated: boolean }> {
  const opp = await opportunityId(env, pid, uid);
  const kind = oneOf(b.kind, ['dispute', 'lost'] as const, 'kind', true)!;
  // The reason is shared with everyone who reads Feedback, so only a person who can see it may share it.
  if (kind === 'lost' && access.sees?.renewal === 'denied') throw new Refused(403, 'Why this customer was lost is not part of what you do here', 'kind', { code: 'function_denied' });
  const s = kind === 'dispute' ? await disputeOf(env, opp, b.deliverable_uid) : await lossOf(env, opp);
  const existing = () => env.DB.prepare('SELECT f.uid FROM grow_opportunity_reviews r JOIN product_feedback f ON f.id = r.feedback_id WHERE r.opportunity_id = ? AND r.reason_key = ?').bind(opp, s.key).first<{ uid: string }>();
  const before = await existing();
  if (before) return { feedback_uid: before.uid, repeated: true };
  const criterion = await env.DB.prepare('SELECT buyer_criterion FROM grow_opportunities WHERE id = ?').bind(opp).first<{ buyer_criterion: string | null }>();
  const body = [...s.lines, ['Buyer’s criterion', criterion?.buyer_criterion ?? null]].filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('\n');
  const id = crypto.randomUUID().replace(/-/g, '');
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO product_feedback (uid, project_id, body, source, status, origin, created_by, updated_by) VALUES (?, ?, ?, 'customer', 'open', 'typed', ?, ?)").bind(id, pid, body, user.id, user.id),
      env.DB.prepare('INSERT INTO grow_opportunity_reviews (opportunity_id, feedback_id, deliverable_id, kind, reason_key, opened_by, opened_at) SELECT ?, id, ?, ?, ?, ?, ? FROM product_feedback WHERE uid = ?')
        .bind(opp, s.deliverable, kind, s.key, user.id, now.toISOString(), id),
      logOpportunity(env, pid, user, uid, 'grow_opportunity_review_opened', 'Product review opened in Feedback'),
    ]);
  } catch (e) {
    const other = String((e as Error).message).toLowerCase().includes('unique') ? await existing() : null;
    if (!other) throw e;
    return { feedback_uid: other.uid, repeated: true };
  }
  return { feedback_uid: id, repeated: false };
}

/** The reviews opened from one opportunity, oldest first, each with where its feedback item stands now. */
export async function reviewsOf(env: Env, opp: number) {
  return (await env.DB.prepare(`SELECT r.kind, f.uid AS feedback_uid, f.status AS feedback_status, d.uid AS deliverable_uid, r.opened_at FROM grow_opportunity_reviews r
    JOIN product_feedback f ON f.id = r.feedback_id LEFT JOIN grow_opportunity_deliverables d ON d.id = r.deliverable_id WHERE r.opportunity_id = ? ORDER BY r.id`).bind(opp)
    .all<{ kind: 'dispute' | 'lost'; feedback_uid: string; feedback_status: string; deliverable_uid: string | null; opened_at: string }>()).results ?? [];
}
