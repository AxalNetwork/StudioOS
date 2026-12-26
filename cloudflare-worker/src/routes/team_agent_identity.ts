/**
 * D10631 part 2 (#10631) — the "Who can act" card: who an assistant is, whom it acts for, what it may read and who can
 * step in. Mounted at /api/teams; the reads are `services/agents/identityCard.ts`.
 *
 *   GET /agents/:uid/identity      one team agent, for anyone who can open its team
 *   GET /:scope/:id/identity       Eadwyn in the caller's own chat on this venture
 *
 * `:scope` is `company` (by uid) or `project` (by numeric id). Someone who cannot open the venture gets the answer a
 * venture that does not exist gets, and so does a removed agent. A person is `{ uid, name }`, never an email.
 */
import { Hono, type Context } from 'hono';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { agentCard, eadwynCard } from '../services/agents/identityCard';
import { agentByUid, canRead, loadScope, scopeOfAgent } from '../services/agents/teams';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { mapError } from './_t13t14t15_helpers';
import { teamAgentsEnabled } from './team_agents';

type C = Context<{ Bindings: Env }>;
const r = new Hono<{ Bindings: Env }>();
const off = (c: C) => c.json({ error: 'team_agents_off' }, 404);

r.get('/agents/:uid/identity', async (c) => {
  if (!teamAgentsEnabled(c.env)) return off(c);
  try {
    const user = await requireAuth(c);
    const a = await agentByUid(c.env, c.req.param('uid'));
    const s = a && a.status !== 'removed' ? await scopeOfAgent(c.env, a) : null;
    if (!a || !s || !(await canRead(c.env, s, user))) return refuse(c, 404, { code: 'not_found', message: 'There is no such agent.' });
    return c.json({ card: await agentCard(c.env, s, a) });
  } catch (e) { return mapError(c, e); }
});

r.get('/:scope/:id/identity', async (c) => {
  if (!teamAgentsEnabled(c.env)) return off(c);
  try {
    const user = await requireAuth(c);
    const s = await loadScope(c.env, c.req.param('scope'), c.req.param('id'));
    if (!s || !(await canRead(c.env, s, user))) return refuse(c, 404, { code: 'not_found', message: 'There is no such team.' });
    return c.json({ card: await eadwynCard(c.env, s, user) });
  } catch (e) { return mapError(c, e); }
});

export const mount: RouteMount = { path: '/api/teams', router: r };
export default r;
