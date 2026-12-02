/**
 * D8989 part 1 (#8989): HQ's read of every facilitator's wellness group sessions, for the Group sessions tab of the
 * Wellbeing console (`/admin/wellbeing`). Admins only (`requireAdmin`, the gate the cancel route already uses for HQ).
 *
 *   GET  /api/wellbeing/admin/group-sessions?state=upcoming|past|cancelled&facilitator=<expert uid>&support_type=
 *        every facilitator's sessions in that state, newest-relevant first, with seat counts and never a name
 *   GET  /api/wellbeing/admin/group-sessions/:uid
 *        one session with its seat count, never a name
 *   POST /api/wellbeing/admin/group-sessions/:uid/attendees
 *        who reserved (name, email, reserved at). The owner's answer to Q1 (A): names are read one session at a
 *        time, on request, and every read is recorded. The audit row is written first; if it cannot be written,
 *        no name is returned (503 `attendee_read_not_recorded`). It is a POST because it writes that record, so a
 *        prefetch or a cache never reads names, or records a read nobody made.
 *
 * HQ cancels through the shared route, `POST /api/wellbeing/group-sessions/:uid/cancel`. HQ does not schedule a
 * session for a facilitator (Q2, A), and a scheduled session is not edited (Q3, A).
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { requireAdmin } from '../auth';
import { refuse } from '../util/refusal';
import { adminAuditStatement } from '../services/adminAudit';
import { ensureAdminAuditLogTable } from './admin';
import wellbeing from './wellbeing';
import { memberSession } from './wellbeing_group_sessions';
import { SUPPORT_TYPE_KEYS } from '../services/wellbeing/recommend';

const hq = new Hono<{ Bindings: Env }>();

export const HQ_STATES = ['upcoming', 'past', 'cancelled'] as const;
export type HqState = typeof HQ_STATES[number];
export const HQ_LIST_LIMIT = 200;
export const ATTENDEE_READ_ACTION = 'wellbeing_group_attendees_viewed';

/** A session as HQ's list reads it: the member's view, plus who runs it and who cancelled. Never a name of a member. */
export function hqSession(s: any) {
  return {
    ...memberSession(s),
    facilitator: {
      uid: s.expert_uid, name: s.expert_name, headline: s.expert_headline,
      listed: !!Number(s.expert_eligible), hidden_by_hq: !!Number(s.expert_hidden ?? 0),
    },
    reserved: Number(s.reserved),
    cancelled_by: s.status === 'cancelled' ? (s.cancelled_by ?? null) : null,
  };
}

const NOW = () => new Date().toISOString();

hq.get('/', async (c) => {
  await requireAdmin(c);
  const state = (c.req.query('state') || 'upcoming') as HqState;
  if (!(HQ_STATES as readonly string[]).includes(state)) {
    return refuse(c, 400, { code: 'invalid_state', message: 'state is upcoming, past or cancelled.' });
  }
  const type = c.req.query('support_type') || '';
  if (type && !(SUPPORT_TYPE_KEYS as string[]).includes(type)) {
    return refuse(c, 400, { code: 'invalid_support_type', message: 'Unknown kind of support.' });
  }
  const facilitatorUid = c.req.query('facilitator') || '';
  const now = NOW();
  try {
    // One statement per state, each a complete literal (no interpolation into SQL). A session is upcoming while it
    // is scheduled and has not started, past once a scheduled session has started, and cancelled whatever its time.
    const rows = await c.env.DB.prepare(
      `SELECT s.*, e.uid AS expert_uid, e.name AS expert_name, e.headline AS expert_headline, e.user_id AS expert_user_id,
              COALESCE(e.hidden_by_admin, 0) AS expert_hidden,
              CASE WHEN e.is_active = 1 AND e.verified = 1 AND COALESCE(e.hidden_by_admin, 0) = 0
                AND COALESCE(e.profile_completion_pct, 0) >= 70 AND substr(e.uid, 1, 5) <> 'seed_' THEN 1 ELSE 0 END AS expert_eligible,
              (SELECT COUNT(*) FROM wellbeing_group_reservations r WHERE r.session_id = s.id AND r.status = 'reserved') AS reserved,
              CASE WHEN s.status = 'cancelled' THEN 'cancelled'
                   WHEN datetime(s.starts_at) > datetime(?) THEN 'upcoming' ELSE 'past' END AS hq_state
         FROM wellbeing_group_sessions s JOIN experts e ON e.id = s.expert_id
        WHERE (? = '' OR e.uid = ?) AND (? = '' OR s.support_type = ?)
        ORDER BY s.starts_at DESC LIMIT 2000`,
    ).bind(now, facilitatorUid, facilitatorUid, type, type).all<any>();
    if (!rows.success || !Array.isArray(rows.results)) throw new Error('group sessions were not returned');
    const all = rows.results;
    const counts = { upcoming: 0, past: 0, cancelled: 0 };
    for (const r of all) counts[r.hq_state as HqState] += 1;
    const inState = all.filter((r) => r.hq_state === state);
    // Upcoming reads soonest first; past and cancelled, most recent first.
    if (state === 'upcoming') inState.sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
    const listed = inState.slice(0, HQ_LIST_LIMIT);
    const facilitators = new Map<string, string>();
    for (const r of all) facilitators.set(r.expert_uid, r.expert_name);
    return c.json({
      state,
      counts,
      seats: {
        reserved: inState.reduce((n, r) => n + Number(r.reserved), 0),
        capacity: inState.reduce((n, r) => n + Number(r.capacity), 0),
      },
      truncated: inState.length > listed.length,
      facilitators: [...facilitators].map(([uid, name]) => ({ uid, name })).sort((a, b) => String(a.name).localeCompare(String(b.name))),
      sessions: listed.map(hqSession),
    });
  } catch (e) {
    return refuse(c, 503, { code: 'group_sessions_unreadable', message: 'Group sessions could not be read. This is not a claim that there are none.', raw: e });
  }
});

async function hqSessionByUid(env: Env, uid: string) {
  return env.DB.prepare(
    `SELECT s.*, e.uid AS expert_uid, e.name AS expert_name, e.headline AS expert_headline, e.user_id AS expert_user_id,
            COALESCE(e.hidden_by_admin, 0) AS expert_hidden,
            CASE WHEN e.is_active = 1 AND e.verified = 1 AND COALESCE(e.hidden_by_admin, 0) = 0
              AND COALESCE(e.profile_completion_pct, 0) >= 70 AND substr(e.uid, 1, 5) <> 'seed_' THEN 1 ELSE 0 END AS expert_eligible,
            (SELECT COUNT(*) FROM wellbeing_group_reservations r WHERE r.session_id = s.id AND r.status = 'reserved') AS reserved
       FROM wellbeing_group_sessions s JOIN experts e ON e.id = s.expert_id WHERE s.uid = ?`,
  ).bind(uid).first<any>();
}

hq.get('/:uid', async (c) => {
  await requireAdmin(c);
  const s = await hqSessionByUid(c.env, c.req.param('uid'));
  if (!s) return refuse(c, 404, { code: 'group_session_not_found', message: 'No such session.' });
  return c.json(hqSession(s));
});

hq.post('/:uid/attendees', async (c) => {
  const actor = await requireAdmin(c);
  const s = await hqSessionByUid(c.env, c.req.param('uid'));
  if (!s) return refuse(c, 404, { code: 'group_session_not_found', message: 'No such session.' });
  const at = NOW();
  try {
    await ensureAdminAuditLogTable(c.env);
    await adminAuditStatement(c.env, actor.id, ATTENDEE_READ_ACTION, { session_uid: s.uid, reserved: Number(s.reserved), at }).run();
  } catch (e) {
    return refuse(c, 503, {
      code: 'attendee_read_not_recorded',
      message: 'Who reserved could not be shown, because the read could not be recorded. Nothing was shown. Try again.',
      raw: e,
    });
  }
  const att = await c.env.DB.prepare(
    `SELECT u.name, u.email, r.reserved_at FROM wellbeing_group_reservations r JOIN users u ON u.id = r.user_id
      WHERE r.session_id = ? AND r.status = 'reserved' ORDER BY r.reserved_at`,
  ).bind(s.id).all<{ name: string | null; email: string | null; reserved_at: string }>();
  return c.json({
    session_uid: s.uid,
    attendees: (att.results || []).map((a) => ({ name: a.name ?? null, email: a.email ?? null, reserved_at: a.reserved_at })),
    recorded: { by: { id: actor.id, name: (actor as any).name ?? null }, at },
  });
});

export default hq;

export const mount: RouteMount = { path: '/api/wellbeing/admin/group-sessions', router: hq, before: [wellbeing] };
