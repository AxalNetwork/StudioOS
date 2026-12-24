/** D10640 (#10640): a venture's customer opportunities, `/api/grow/opportunities`. Records only: no route here sends, charges or refunds. */
import { Hono, type Context } from 'hono';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { ventureFor } from '../services/customerOpportunityAccess';
import { holdOpportunity, listOpportunities, opportunityDetail, type Held, type Viewer } from '../services/customerOpportunities';
import * as write from '../services/customerOpportunityWrites';

const router = new Hono<{ Bindings: Env }>();
type C = Context<{ Bindings: Env }>;
type Body = Record<string, unknown>;

/** Reads the caller, the venture and (for `:uid`) the opportunity again on every request, then answers a refusal as a code and a sentence. */
function handle(change: boolean, run: (c: C, viewer: Viewer, body: Body) => Promise<unknown>, status: 200 | 201 = 200) {
  return async (c: C) => {
    const user = await requireAuth(c);
    const body = change ? await readJsonObject(c) : {};
    if (body instanceof Response) return body;
    try {
      const found = await ventureFor(c.env, user, change ? (body as Body).project : c.req.query('project'));
      if (!found) return refuse(c, 404, { code: 'venture_not_found', message: 'No such venture.' });
      if (change && !found.write) return refuse(c, 403, { code: 'read_only', message: 'You can read this venture but not change it.' });
      return c.json(await run(c, { user, ...found }, body as Body) as object, status);
    } catch (e) {
      if (e instanceof Response) return e;
      if (e instanceof write.OppRefused) return c.json({ error: e.code, message: e.sentence, detail: e.sentence, ...(e.field ? { field: e.field } : {}) }, e.status as 400);
      return refuse(c, 503, { code: change ? 'opportunity_not_saved' : 'opportunities_unreadable', message: change ? 'This could not be saved. Reload before trying again.' : 'Opportunities could not be read. Try again.', raw: e });
    }
  };
}
const one = (run: (c: C, viewer: Viewer, held: Held, body: Body) => Promise<unknown>) => async (c: C, viewer: Viewer, body: Body) => {
  const held = await holdOpportunity(c.env, viewer, c.req.param('uid') || '');
  if (!held) throw new write.OppRefused(404, 'opportunity_not_found', 'No such opportunity, or it is not shared with you.');
  return run(c, viewer, held, body);
};

router.get('/', handle(false, (c, v) => listOpportunities(c.env, v)));
router.post('/', handle(true, (c, v, b) => write.addOpportunity(c.env, v, b), 201));
router.post('/import', handle(true, (c, v, b) => write.importOpportunities(c.env, v, b, (uid) => holdOpportunity(c.env, v, uid))));
router.get('/:uid', handle(false, one((c, v, h) => opportunityDetail(c.env, v, h))));
router.patch('/:uid', handle(true, one((c, v, h, b) => write.changeOpportunity(c.env, v, h, b))));
router.post('/:uid/lost', handle(true, one((c, v, h, b) => write.closeOpportunity(c.env, v, h, b))));
router.post('/:uid/reopen', handle(true, one((c, v, h, b) => write.reopenOpportunity(c.env, v, h, b))));
router.post('/:uid/functions', handle(true, one((c, v, h, b) => write.setGrant(c.env, v, h, b))));
router.post('/:uid/proposals', handle(true, one((c, v, h, b) => write.addProposal(c.env, v, h, b)), 201));
router.patch('/:uid/proposals/:version', handle(true, one((c, v, h, b) => write.moveProposal(c.env, v, h, c.req.param('version') || '', b))));
router.post('/:uid/deliverables', handle(true, one((c, v, h, b) => write.addDeliverable(c.env, v, h, b)), 201));
router.post('/:uid/deliverables/:item/acceptance', handle(true, one((c, v, h, b) => write.recordAcceptance(c.env, v, h, c.req.param('item') || '', b)), 201));
router.post('/:uid/deliverables/:item/recovery', handle(true, one((c, v, h, b) => write.recordRecovery(c.env, v, h, c.req.param('item') || '', b)), 201));
router.post('/:uid/invoices', handle(true, one((c, v, h, b) => write.addInvoice(c.env, v, h, b)), 201));
router.post('/:uid/invoices/:item/events', handle(true, one((c, v, h, b) => write.recordMoney(c.env, v, h, c.req.param('item') || '', b))));
router.post('/:uid/renewals', handle(true, one((c, v, h, b) => write.recordRenewal(c.env, v, h, b)), 201));
router.post('/:uid/reviews', handle(true, one((c, v, h, b) => write.openReview(c.env, v, h, b))));

export const mount: RouteMount = { path: '/api/grow/opportunities', router: router };
export default router;
