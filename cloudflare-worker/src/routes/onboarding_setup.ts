/**
 * D10629 part 2 (#10629): the setup checklist, read by the onboarding form, Studio and Eadwyn.
 *
 *   GET /api/onboarding/setup?context=&venture=
 *
 * The signed-in member's own checklist only: no user is ever taken from the request. `context` is one of the
 * member's own (`contexts` in the answer); one they do not have is refused. An HQ account with no member licence
 * has none, and the answer says so. The rules are in `services/onboardingSetup.ts`.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { CONTEXTS, loadSetup, setupContexts, type SetupContext } from '../services/onboardingSetup';

const setup = new Hono<{ Bindings: Env }>();

setup.get('/setup', async (c) => {
  const user = await requireAuth(c);
  c.header('Cache-Control', 'private, no-store');
  const asked = c.req.query('context');
  if (asked !== undefined && !(CONTEXTS as readonly string[]).includes(asked)) {
    return refuse(c, 400, { code: 'invalid_context', message: 'Ask for one of your own roles.' });
  }
  const venture = c.req.query('venture');
  const ventureId = venture === undefined ? null : Number(venture);
  if (ventureId !== null && (!Number.isSafeInteger(ventureId) || ventureId <= 0)) {
    return refuse(c, 400, { code: 'invalid_venture', message: 'Name a venture by its number.' });
  }
  const contexts = await setupContexts(c.env, user);
  if (!contexts.length) return c.json({ setup: null, contexts, reason: 'no_member_role' });
  const context = (asked ?? contexts[0]) as SetupContext;
  if (!contexts.includes(context)) {
    return refuse(c, 403, { code: 'context_not_held', message: 'You do not have that role on this account.' });
  }
  return c.json({ setup: await loadSetup(c.env, user, context, contexts, ventureId), contexts });
});

export const mount: RouteMount = { path: '/api/onboarding', router: setup };
export default setup;
