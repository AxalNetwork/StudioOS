/**
 * D10448 (#10448): Super Admin's read of unresolved operations across the platform —
 * per kind how many items are stuck, the oldest, and why; and one kind's items by
 * keyset page. GET only: nothing here repairs, retries or closes anything. A kind whose
 * source cannot be read answers `blocked`, never zero (services/unresolvedOperations.ts).
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { requireSuperAdmin } from '../auth';
import { refuse } from '../util/refusal';
import { decodeCursor } from '../util/keyset';
import { KINDS, isKind, itemLimit, listUnresolved, summarizeUnresolved } from '../services/unresolvedOperations';

const adminUnresolvedOperations = new Hono<{ Bindings: Env }>();

adminUnresolvedOperations.get('/', async (c) => {
  await requireSuperAdmin(c);
  const now = new Date();
  const kinds = await summarizeUnresolved(c.env, now);
  return c.json({ read_at: now.toISOString(), kinds });
});

adminUnresolvedOperations.get('/items', async (c) => {
  await requireSuperAdmin(c);
  const kind = c.req.query('kind');
  if (!isKind(kind)) {
    return refuse(c, 400, { code: 'unknown_kind', message: `Choose one of the listed kinds: ${KINDS.join(', ')}.` });
  }
  let cursor: [string, string | number] | null;
  try {
    const keys = decodeCursor(c.req.query('cursor'), 2);
    if (keys && typeof keys[0] !== 'string') throw new Error('cursor age is not a timestamp');
    cursor = keys as [string, string | number] | null;
  } catch {
    return refuse(c, 400, { code: 'invalid_cursor', message: 'That page cursor is not valid. Reload the list from the start.' });
  }
  const page = await listUnresolved(c.env, kind, new Date(), cursor, itemLimit(c.req.query('limit')));
  return c.json(page);
});

export const mount: RouteMount = { path: '/api/admin/unresolved-operations', router: adminUnresolvedOperations };
export default adminUnresolvedOperations;
