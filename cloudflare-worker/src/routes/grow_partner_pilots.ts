/** D10644 (#10644) — a draft pilot on one Grow partner at /api/grow/partner-pilots/:partner: read, start, change, and an activation that always refuses because the partner's confirmation is missing. */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { requireAuth } from '../auth';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import { canAccessProject } from '../services/projectAccess';
import { activatePilot, createPilot, PilotRefused, readPilot, updatePilot } from '../services/growPartnerPilots';

type C = Context<{ Bindings: Env }>;
type Handler = (c: C, user: User, v: { pid: number; canWrite: boolean; partner: string }, b: Record<string, unknown>) => Promise<object>;
const router = new Hono<{ Bindings: Env }>();

/** The rule Grow's partners already use: `canAccessProject` on the venture, to read or to change. */
async function venture(c: C, user: User, raw: unknown, write: boolean) {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) throw new PilotRefused(400, 'venture_required', 'Choose a venture.', { field: 'project' });
  const p = await c.env.DB.prepare('SELECT id, founder_id FROM projects WHERE id = ? AND deleted_at IS NULL').bind(id).first<{ id: number; founder_id: number | null }>();
  if (!p) throw new PilotRefused(404, 'venture_not_found', 'No such venture.');
  const canWrite = await canAccessProject(c.env, user, p, { write: true });
  if (!canWrite && (write || !await canAccessProject(c.env, user, p, { write: false }))) {
    throw new PilotRefused(403, 'forbidden', write ? 'You cannot change this venture.' : 'You cannot read this venture.');
  }
  return { pid: p.id, canWrite, partner: c.req.param('partner') ?? '' };
}

const handle = (write: boolean, fn: Handler, status: 200 | 201 = 200) => async (c: C) => {
  try {
    const user = await requireAuth(c) as User;
    const b = write ? await readJsonObject(c) : {};
    if (b instanceof Response) return b;
    return c.json(await fn(c, user, await venture(c, user, write ? b.project : c.req.query('project'), write), b), status);
  } catch (e) {
    if (e instanceof PilotRefused) return refuse(c, e.status, { code: e.code, message: e.sentence, extra: e.extra });
    if (e instanceof Error && e.message === 'Unauthorized') return refuse(c, 401, { code: 'unauthorized', message: 'Sign in to continue.' });
    return refuse(c, 503, { code: write ? 'pilot_not_saved' : 'pilot_unreadable', message: write ? 'This could not be saved. Reload before trying again.' : 'The pilot could not be read. Try again.', raw: e });
  }
};

router.get('/:partner', handle(false, (c, _u, v) => readPilot(c.env, v.pid, v.partner, v.canWrite)));
router.post('/:partner', handle(true, (c, u, v, b) => createPilot(c.env, v.pid, u, v.partner, b), 201));
router.patch('/:partner', handle(true, (c, u, v, b) => updatePilot(c.env, v.pid, u, v.partner, b)));
router.post('/:partner/activate', handle(true, (c, _u, v) => activatePilot(c.env, v.pid, v.partner)));

export const mount: RouteMount = { path: '/api/grow/partner-pilots', router: router };
export default router;
