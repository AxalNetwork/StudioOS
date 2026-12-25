/** D10640 part 10 (#10640) — an operating partner's opportunities at /api/partner/opportunities: the list with its dated states, one opportunity, its owner and next action, the hand-off of a signed scope to Delivery, and a client's dispute of a deliverable. Nothing here sends a message. */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { requireAuth } from '../auth';
import { activeCompanyFor } from '../middleware/activeCompany';
import { readJsonObject } from '../util/jsonBody';
import { Refused } from '../services/growWriters';
import { answerDispute, handOff, partnerDeliveryFacts, partnerOpportunityDetail, partnerOpportunityList, recordDispute, saveOpportunity, type Firm } from '../services/partnerOpportunities';
import { OPPORTUNITIES, firmAccess, firmLimits } from '../services/partnerFirmAccess';
import { isAdmin, requirePartnerProfile } from './_t13t14t15_helpers';

type C = Context<{ Bindings: Env }>;
type Handler = (c: C, firm: Firm, user: User, b: Record<string, unknown>) => Promise<object>;
const router = new Hono<{ Bindings: Env }>();
router.use('*', firmLimits('/api/partner/opportunities', OPPORTUNITIES, false));

/** The caller's own firm, narrowed to the company they work in, as Pipeline and Delivery read it. */
const handle = (write: boolean, fn: Handler, created = false) => async (c: C) => {
  try {
    const user = await requireAuth(c) as User;
    const partner = await requirePartnerProfile(c.env, user);
    const b = write ? await readJsonObject(c) : {};
    if (b instanceof Response) return b;
    const firm = { partnerId: Number(partner.id), companyId: isAdmin(user) ? null : await activeCompanyFor(c, user), access: await firmAccess(c.env, user) };
    return c.json(await fn(c, firm, user, b), created ? 201 : 200);
  } catch (e) {
    if (e instanceof Refused) return c.json({ detail: e.sentence, ...(e.field ? { field: e.field } : {}), ...(e.extra ?? {}) }, e.status as 400);
    const said = e instanceof Error ? e.message : '';
    if (said === 'Unauthorized') return c.json({ detail: 'Sign in to continue.' }, 401);
    if (said === 'Forbidden') return c.json({ detail: 'This page is for operating partners.' }, 403);
    if (said === 'No partner profile attached to your account') return c.json({ detail: 'No partner profile attached to your account' }, 400);
    console.error('[partner_opportunities]', c.req.method, (e as Error).name);
    return c.json({ detail: write ? 'This could not be saved. Reload before trying again.' : 'Opportunities could not be read. Try again.' }, 503);
  }
};
const id = (c: C, name: string): number => {
  const raw = c.req.param(name) ?? '';
  if (!/^[1-9][0-9]{0,14}$/.test(raw)) throw new Refused(404, name === 'need' ? 'No such opportunity' : 'No such deliverable');
  return Number(raw);
};

router.get('/', handle(false, (c, firm) => partnerOpportunityList(c.env, firm, { offset: c.req.query('offset') })));
router.get('/deliverables', handle(false, (c, firm) => partnerDeliveryFacts(c.env, firm, c.req.query('ids'))));
router.post('/deliverables/:id/disputes', handle(true, (c, firm, u, b) => recordDispute(c.env, firm, u, id(c, 'id'), b), true));
router.post('/deliverables/:id/disputes/:dispute/answer', handle(true, (c, firm, u, b) => answerDispute(c.env, firm, u, id(c, 'id'), c.req.param('dispute') ?? '', b)));
router.get('/:need', handle(false, (c, firm) => partnerOpportunityDetail(c.env, firm, id(c, 'need'))));
router.put('/:need', handle(true, (c, firm, u, b) => saveOpportunity(c.env, firm, u, id(c, 'need'), b)));
router.post('/:need/handoff', handle(true, (c, firm, u, b) => handOff(c.env, firm, u, id(c, 'need'), b), true));

export const mount: RouteMount = { path: '/api/partner/opportunities', router: router };
export default router;
