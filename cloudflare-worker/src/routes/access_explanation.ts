/**
 * D10656 (#10656): why the signed-in member has a tool today, and what their AI token holds came to. Read only.
 *
 *   GET /api/access-explanation/founder-lens  the sources that give the founder lens, longest-lasting first
 *   GET /api/access-explanation/ai-holds      this month's holds: reserved = consumed + released + unconfirmed
 *
 * Both answer for the caller only: no id is taken, and another payer is "another party" with nothing more. A member
 * without the lens gets 200 with `allowed: false` and no source, not a refusal. The rules are
 * `services/accessExplanation.ts`. Two routes, so one failing leaves the other readable.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { explainAiHolds, explainFounderLens } from '../services/accessExplanation';

const accessExplanation = new Hono<{ Bindings: Env }>();

accessExplanation.get('/founder-lens', async (c) => {
  const user = await requireAuth(c);
  c.header('Cache-Control', 'private, no-store');
  return c.json(explainFounderLens(user));
});

accessExplanation.get('/ai-holds', async (c) => {
  const user = await requireAuth(c);
  c.header('Cache-Control', 'private, no-store');
  try {
    return c.json(await explainAiHolds(c.env, Number(user.id)));
  } catch (error) {
    return refuse(c, 503, { code: 'ai_holds_unreadable', message: 'Unreadable: your AI token holds could not be read.', raw: error, audience: 'member' });
  }
});

export default accessExplanation;

export const mount: RouteMount = { path: '/api/access-explanation', router: accessExplanation };
