/** D10640 (#10640) — a venture's customer opportunities at /api/grow/opportunities: list, detail, add, change, a repeat-safe import, proposal versions, deliverables, invoices, payments, refunds and renewal decisions. Nothing sends. */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { requireAuth } from '../auth';
import { readJsonObject } from '../util/jsonBody';
import { canAccessProject } from '../services/projectAccess';
import { Refused } from '../services/growWriters';
import { addOpportunity, importOpportunities, opportunityDetail, opportunityList, recordRenewal, updateOpportunity } from '../services/growOpportunities';
import { addDeliverable, addProposal, decideProposal, recordDelivery } from '../services/growOpportunityDelivery';
import { addInvoice, addPayment, addRefund, voidInvoice } from '../services/growOpportunityCollection';

type C = Context<{ Bindings: Env }>;
const router = new Hono<{ Bindings: Env }>();

async function venture(c: C, user: User, raw: unknown, write: boolean): Promise<{ pid: number; canWrite: boolean }> {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Refused(400, 'Choose a venture', 'project');
  const p = await c.env.DB.prepare('SELECT id, founder_id FROM projects WHERE id = ? AND deleted_at IS NULL').bind(id).first<{ id: number; founder_id: number | null }>();
  if (!p) throw new Refused(404, 'No such venture');
  const canWrite = await canAccessProject(c.env, user, p, { write: true });
  if (!canWrite && (write || !await canAccessProject(c.env, user, p, { write: false }))) {
    throw new Refused(403, write ? 'You cannot change this venture' : 'You cannot read this venture');
  }
  return { pid: p.id, canWrite };
}

const handle = (write: boolean, fn: (c: C, user: User, v: { pid: number; canWrite: boolean }, b: Record<string, unknown>) => Promise<object>, created = false) => async (c: C) => {
  try {
    const user = await requireAuth(c) as User;
    const b = write ? await readJsonObject(c) : {};
    if (b instanceof Response) return b;
    const v = await venture(c, user, write ? b.project : c.req.query('project'), write);
    return c.json(await fn(c, user, v, b), created ? 201 : 200);
  } catch (e) {
    if (e instanceof Refused) return c.json({ detail: e.sentence, ...(e.field ? { field: e.field } : {}), ...(e.extra ?? {}) }, e.status as 400);
    if (e instanceof Error && e.message === 'Unauthorized') return c.json({ detail: 'Sign in to continue.' }, 401);
    console.error('[grow_opportunities]', c.req.method, (e as Error).name);
    return c.json({ detail: write ? 'This could not be saved. Reload before trying again.' : 'Opportunities could not be read. Try again.' }, 503);
  }
};

router.get('/', handle(false, (c, _u, v) => opportunityList(c.env, v.pid, v.canWrite, { offset: c.req.query('offset') })));
router.post('/', handle(true, (c, u, v, b) => addOpportunity(c.env, v.pid, u, b), true));
router.post('/import', handle(true, (c, u, v, b) => importOpportunities(c.env, v.pid, u, b)));
router.get('/:uid', handle(false, (c, _u, v) => opportunityDetail(c.env, v.pid, c.req.param('uid') ?? '', v.canWrite)));
router.patch('/:uid', handle(true, (c, u, v, b) => updateOpportunity(c.env, v.pid, u, c.req.param('uid') ?? '', b)));
router.post('/:uid/proposals', handle(true, (c, u, v, b) => addProposal(c.env, v.pid, u, c.req.param('uid') ?? '', b), true));
router.patch('/:uid/proposals/:proposal', handle(true, (c, u, v, b) => decideProposal(c.env, v.pid, u, c.req.param('uid') ?? '', c.req.param('proposal') ?? '', b)));
router.post('/:uid/deliverables', handle(true, (c, u, v, b) => addDeliverable(c.env, v.pid, u, c.req.param('uid') ?? '', b), true));
router.post('/:uid/deliverables/:deliverable/events', handle(true, (c, u, v, b) => recordDelivery(c.env, v.pid, u, c.req.param('uid') ?? '', c.req.param('deliverable') ?? '', b), true));
router.post('/:uid/invoices', handle(true, (c, u, v, b) => addInvoice(c.env, v.pid, u, c.req.param('uid') ?? '', b), true));
router.post('/:uid/invoices/:invoice/void', handle(true, (c, u, v, b) => voidInvoice(c.env, v.pid, u, c.req.param('uid') ?? '', c.req.param('invoice') ?? '', b)));
router.post('/:uid/invoices/:invoice/payments', handle(true, (c, u, v, b) => addPayment(c.env, v.pid, u, c.req.param('uid') ?? '', c.req.param('invoice') ?? '', b), true));
router.post('/:uid/payments/:payment/refunds', handle(true, (c, u, v, b) => addRefund(c.env, v.pid, u, c.req.param('uid') ?? '', c.req.param('payment') ?? '', b), true));
router.post('/:uid/renewals', handle(true, (c, u, v, b) => recordRenewal(c.env, v.pid, u, c.req.param('uid') ?? '', b), true));

export const mount: RouteMount = { path: '/api/grow/opportunities', router: router };
export default router;
