/**
 * D10632 part 2 (#10632) — a venture's investor brief, as versions, mounted at `/api/investor-briefs`.
 *
 *   GET  /:projectId?cheque=&invests_in=&focus=   the current version, its fund directory query, and the version list
 *   GET  /:projectId/versions/:version            one version, with the same query and picks
 *   POST /:projectId   { base_version, cheque?, stage?, invests_in?, focus?, role?, exclusions? }
 *                      the whole brief as the next version → { state: created | unchanged, … }
 *                      400 invalid_brief · empty_brief · base_version_required · 409 brief_changed
 *
 * Who: the people who work the venture's Capital relationships (the founder and accepted team editors), the same gate
 * as the Match read that takes this query. Staff, advisors and everyone else are answered as if the venture did not
 * exist. Nothing here contacts, shares with or lists an investor. `services/investorBrief.ts` holds the rules.
 */
import { Hono, type Context } from 'hono';
import type { Env } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { requireAuth } from '../auth';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import { capRelCan, capRelCapabilities, capRelStanding } from '../services/capRelCapabilities';
import { isSupportSession } from '../services/companyAccess';
import { BriefError, briefVersion, currentBrief, saveBrief } from '../services/investorBrief';

type Ctx = Context<{ Bindings: Env }>;
const r = new Hono<{ Bindings: Env }>();

async function on(c: Ctx, run: (projectId: number, user: Awaited<ReturnType<typeof requireAuth>>) => Promise<object | Response>) {
  const user = await requireAuth(c);
  c.header('Cache-Control', 'private, no-store');
  const id = Number(c.req.param('projectId'));
  const missing = () => refuse(c, 404, { code: 'project_not_found', message: 'Not found.' });
  if (!Number.isSafeInteger(id) || id <= 0) return missing();
  try {
    const project = await c.env.DB.prepare('SELECT id, founder_id FROM projects WHERE id = ? AND deleted_at IS NULL').bind(id).first<{ id: number; founder_id: number | null }>();
    if (!project || await isSupportSession(c) || !capRelCan(capRelCapabilities(await capRelStanding(c.env, project, user)), 'work')) return missing();
    const out = await run(id, user);
    return out instanceof Response ? out : c.json(out);
  } catch (e) {
    if (e instanceof BriefError) return refuse(c, e.status, { code: e.code, message: e.message, extra: e.extra });
    return refuse(c, 503, { code: 'brief_unreadable', message: 'The investor brief could not be reached. Try again in a moment.', raw: e });
  }
}
const picks = (c: Ctx) => ({ cheque: c.req.query('cheque'), invests_in: c.req.query('invests_in'), focus: c.req.query('focus') });

r.get('/:projectId', (c) => on(c, (id, user) => currentBrief(c.env, id, Number(user.id), picks(c))));
r.get('/:projectId/versions/:version', (c) => on(c, (id, user) => briefVersion(c.env, id, Number(c.req.param('version')) || 0, Number(user.id), picks(c))));
r.post('/:projectId', (c) => on(c, async (id, user) => {
  const body = await readJsonObject(c);
  return body instanceof Response ? body : saveBrief(c.env, id, user, body);
}));

export default r;
export const mount: RouteMount = { path: '/api/investor-briefs', router: r };
