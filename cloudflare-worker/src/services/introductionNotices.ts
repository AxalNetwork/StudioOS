/**
 * D10104 (#10104): in-app notices for introduction requests (D7673), read from the event log and delivered once.
 *
 * Every write on a request calls `deliverIntroNotices` after it commits. For each event nobody has been told of, the
 * requester (requester-visible events) and the operator side get one `notifications_inbox` row each. The operator side
 * is the operator assigned to the request or, while there is none, everyone who holds the operator grant.
 *
 * EXACTLY ONCE. `network_intro_notice_deliveries` is keyed by event, audience and person, and is written in one batch
 * with the inbox row, so a retry, a replay or a second writer adds neither. Dismissing a notice does not bring it back.
 * A failed delivery never fails the write that caused it: the next write on any request within a day picks the event
 * up again, and after that it is dropped, so an operator named later is not told of old news.
 *
 * NEVER. No email and no provider. Never the target, even one whose directory entry is linked to an operator's own
 * account: a target is reached only by the operator's recorded act (D7673).
 * A notice names no person: its words come from the event's type alone. Nothing is sent while the switch is off, which
 * is how it ships; a Super Admin turns it on (`setIntroNotices`), and events from before that are never sent.
 */
import type { Env } from '../types';
import { adminAuditStatement } from './adminAudit';
import { IntroRefusal, notificationFor } from './introductionRequests';

type NoticeEnv = Pick<Env, 'DB'>;
type EventRow = { id: number; request_uid: string; event_type: string; visibility: string; to_state: string | null };
export const NOTICE_TYPE = 'intro_request';
/** The most events one call looks at: this request's first, then older ones a failed delivery left behind. */
const SWEEP = 50;

const REQUESTER_WORDS: Record<string, string> = {
  readiness_needed: 'Your introduction request needs more about you first',
  submitted: 'Your introduction request was submitted',
  assigned: 'An Axal operator took your introduction request',
  information_supplied: 'Your answer was added to your introduction request',
  contact_attempted: 'Axal contacted the person you asked to meet',
  moved_needs_information: 'Axal has a question about your introduction request',
  moved_outreach_ready: 'Your introduction request is ready for outreach',
  moved_awaiting_target: 'Your introduction request is waiting for a reply',
  moved_declined: 'Your introduction request was declined',
  moved_unavailable: 'The person you asked to meet is not available',
  moved_agreed: 'The person you asked to meet agreed',
  moved_introduction_made: 'Your introduction was made',
  moved_closed: 'Your introduction request was closed',
  withdrawn: 'Your introduction request was withdrawn',
};
const OPERATOR_WORDS: Record<string, string> = {
  readiness_needed: 'An introduction request is waiting on the requester’s readiness',
  submitted: 'A new introduction request was submitted',
  assigned: 'An introduction request was assigned to you',
  information_supplied: 'A requester answered your question',
  withdrawn: 'An introduction request was withdrawn',
  recipient_identified: 'The recipient of an introduction request was identified',
  contact_attempted: 'A contact was recorded on an introduction request',
  contact_reconciled: 'A contact attempt on an introduction request was settled',
};
/** An event type with no words of its own still tells its audience, plainly. */
export const noticeTitle = (audience: 'requester' | 'operator', type: string): string => audience === 'requester'
  ? REQUESTER_WORDS[type] ?? 'Your introduction request changed' : OPERATOR_WORDS[type] ?? 'An introduction request changed';

// Who is told, decided inside the write's own transaction: ?1 event, ?2 audience. The switch is read there too.
const RECORD_SQL = `INSERT INTO network_intro_notice_deliveries (event_id, audience, user_id)
  SELECT e.id, ?2, u.id
    FROM network_intro_events e
    JOIN network_intro_requests r ON r.uid = e.request_uid
    JOIN network_intro_notice_switch s ON s.id = 1 AND s.enabled = 1 AND e.id > s.from_event_id
    JOIN users u ON u.is_active = 1 AND (
      (?2 = 'requester' AND e.visibility = 'requester' AND u.id = r.requester_user_id)
      OR (?2 = 'operator' AND LOWER(u.role) = 'admin' AND (r.operator_user_id IS NULL OR u.id = r.operator_user_id)
        AND EXISTS (SELECT 1 FROM network_intro_staff_grants g WHERE g.user_id = u.id AND g.kind = 'operator' AND g.revoked_at IS NULL)))
   WHERE e.id = ?1 AND NOT EXISTS (SELECT 1 FROM network_intro_notice_deliveries d WHERE d.event_id = e.id AND d.audience = ?2)
     AND NOT EXISTS (SELECT 1 FROM network_directory_entries t WHERE t.linked_user_id = u.id
       AND (t.uid = r.target_entry_uid OR t.uid = (SELECT p.resolved_entry_uid FROM network_intro_provisional_targets p WHERE p.uid = r.target_provisional_uid)))`;
// Runs next in the same batch: `changes()` is what the statement above recorded, so a replay writes no notice.
const NOTICE_SQL = `INSERT INTO notifications_inbox (user_id, type, title, body, link, payload, channel, category, cta_url)
  SELECT d.user_id, ?3, ?4, 'Open the request to see where it stands.', ?5, ?6, 'in_app', 'network', ?5
    FROM network_intro_notice_deliveries d WHERE d.event_id = ?1 AND d.audience = ?2 AND changes() > 0`;

/** Tell each audience of every event nobody has been told of, `requestUid`'s first. Never throws. */
export async function deliverIntroNotices(env: NoticeEnv, requestUid: string): Promise<void> {
  try {
    const events = (await env.DB.prepare(
      `SELECT e.id, e.request_uid, e.event_type, e.visibility, e.to_state FROM network_intro_events e
         JOIN network_intro_notice_switch s ON s.id = 1 AND s.enabled = 1 AND e.id > s.from_event_id
        WHERE e.event_type NOT IN ('draft_created', 'draft_updated') AND datetime(e.created_at) > datetime('now', '-1 day')
          AND (NOT EXISTS (SELECT 1 FROM network_intro_notice_deliveries d WHERE d.event_id = e.id AND d.audience = 'operator')
            OR (e.visibility = 'requester' AND NOT EXISTS (SELECT 1 FROM network_intro_notice_deliveries d WHERE d.event_id = e.id AND d.audience = 'requester')))
        ORDER BY e.request_uid = ? DESC, e.id LIMIT ?`,
    ).bind(requestUid, SWEEP).all<EventRow>()).results ?? [];
    for (const e of events) {
      for (const audience of ['requester', 'operator'] as const) {
        const n = notificationFor(e, audience);
        if (!n) continue;
        try {
          await env.DB.batch([
            env.DB.prepare(RECORD_SQL).bind(e.id, audience),
            env.DB.prepare(NOTICE_SQL).bind(e.id, audience, NOTICE_TYPE, noticeTitle(audience, e.event_type), n.link,
              JSON.stringify({ request_uid: n.request_uid, event_type: n.event_type, state: n.state, audience })),
          ]);
        } catch {
          console.warn('[intro-notices] delivery_failed'); // both rows rolled back; the next write tries again
        }
      }
    }
  } catch {
    console.warn('[intro-notices] events_unreadable');
  }
}

const switchView = (r: any) => ({ enabled: Number(r.enabled) === 1, updated_at: r.updated_at ?? null, updated_by_name: r.updated_by_name ?? null });
async function readSwitch(db: NoticeEnv['DB']) {
  const r = await db.prepare('SELECT s.enabled, s.updated_at, u.name AS updated_by_name FROM network_intro_notice_switch s LEFT JOIN users u ON u.id = s.updated_by WHERE s.id = 1').first();
  if (!r) throw new Error('intro notice switch missing');
  return switchView(r);
}
/** Whether notices are on. A switch that cannot be read is refused, never answered as off. */
export async function introNoticeSwitch(db: NoticeEnv['DB']) {
  try {
    return await readSwitch(db);
  } catch {
    throw new IntroRefusal(503, 'notice_switch_unavailable', 'The notice switch could not be read just now. Nothing was changed; try again.');
  }
}

/** A Super Admin turns notices on or off, with an audit row. Setting what is already set changes and records nothing. */
export async function setIntroNotices(env: NoticeEnv, superAdminId: number, body: any) {
  if (typeof body?.enabled !== 'boolean') throw new IntroRefusal(400, 'enabled_required', 'Say whether notices are on: true or false.');
  const on = body.enabled ? 1 : 0;
  const [update] = await env.DB.batch([
    // Switching on starts from the newest event, so nobody is told of what happened while it was off.
    env.DB.prepare(`UPDATE network_intro_notice_switch SET enabled = ?1, updated_by = ?2, updated_at = datetime('now'),
      from_event_id = CASE WHEN ?1 = 1 THEN (SELECT COALESCE(MAX(id), 0) FROM network_intro_events) ELSE from_event_id END
      WHERE id = 1 AND enabled != ?1`).bind(on, superAdminId),
    adminAuditStatement(env as Env, superAdminId, 'network_intro_notices', { enabled: body.enabled }, { onlyIfChanged: true }),
  ]);
  return { notices: await introNoticeSwitch(env.DB), already: !update.meta?.changes };
}
