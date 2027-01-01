/** D11250 (#11250): reopening an advisor's own blocked hours, one slot or a range. Blocking is in routes/advisors.ts. */
import { Hono } from 'hono';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { requireMyAdvisor } from '../services/advisorPractice';
import { ensureAdvisorStoresSchema } from '../services/advisorStoresSchema';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { mapError, trimOrNull } from './_t13t14t15_helpers';
import advisors from './advisors';

const slots = new Hono<{ Bindings: Env }>();

/** `{ slot_id }`, or the `{ from, until }` a block takes. Answers how many slots reopened; an open slot is not counted. */
slots.post('/me/slots/unblock', async (c) => {
  try {
    const user = await requireAuth(c);
    await ensureAdvisorStoresSchema(c.env);
    const m = await requireMyAdvisor(c, user);
    const body = await readJsonObject(c);
    if (body instanceof Response) return body;
    const from = trimOrNull(body.from, 40);
    const until = trimOrNull(body.until, 40);
    const one = body.slot_id !== undefined;
    if (one ? !Number.isSafeInteger(body.slot_id) || Number(body.slot_id) < 1 : !from || !until || !(from < until)) {
      return refuse(c, 400, { code: 'unblock_range_required', message: 'Name the slot to reopen, or a start and a later end.' });
    }
    const wrote = await c.env.DB.prepare(
      `UPDATE advisor_office_hour_slots SET blocked_reason = NULL
        WHERE advisor_id = ? AND is_cancelled = 0 AND blocked_reason IS NOT NULL
          AND (id = ? OR (starts_at >= ? AND starts_at < ?))`,
    ).bind(m.id, one ? Number(body.slot_id) : null, one ? null : from, one ? null : until).run();
    return c.json({ reopened: Number(wrote.meta?.changes ?? 0) });
  } catch (e) { return mapError(c, e); }
});

// Ahead of `advisors`, whose `/:uid` routes share the prefix.
export const mount: RouteMount[] = [
  { path: '/api/advisors', router: slots, before: [advisors] },
  { path: '/api/mentors', router: slots, before: [advisors] },
];
export default slots;
