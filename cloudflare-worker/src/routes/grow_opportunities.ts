/** D10640 (#10640) — a venture's customer opportunities at /api/grow/opportunities: list, detail, add, change, a repeat-safe import, proposal versions, deliverables, invoices, payments, refunds, renewal decisions, linked product reviews and who does what. Nothing sends. */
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
import { accessTo, mayChange, setGrants, type Part } from '../services/growOpportunityAccess';
import { openReview } from '../services/growOpportunityReviews';

type C = Context<{ Bindings: Env }>;
const router = new Hono<{ Bindings: Env }>();

type Venture = { pid: number; canWrite: boolean };
type Handler = (c: C, user: User, v: Venture, b: Record<string, unknown>) => Promise<object>;

async function venture(c: C, user: User, raw: unknown, write: boolean): Promise<Venture> {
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

/** `write` asks for the venture's write access. `opportunity` asks only to read the venture: the handler checks the person's function. */
const handle = (write: boolean | 'opportunity', fn: Handler, created = false) => async (c: C) => {
  try {
    const user = await requireAuth(c) as User;
    const b = write ? await readJsonObject(c) : {};
    if (b instanceof Response) return b;
    const v = await venture(c, user, write ? b.project : c.req.query('project'), write === true);
    return c.json(await fn(c, user, v, b), created ? 201 : 200);
  } catch (e) {
    if (e instanceof Refused) return c.json({ detail: e.sentence, ...(e.field ? { field: e.field } : {}), ...(e.extra ?? {}) }, e.status as 400);
    if (e instanceof Error && e.message === 'Unauthorized') return c.json({ detail: 'Sign in to continue.' }, 401);
    console.error('[grow_opportunities]', c.req.method, (e as Error).name);
    return c.json({ detail: write ? 'This could not be saved. Reload before trying again.' : 'Opportunities could not be read. Try again.' }, 503);
  }
};

/** A write to one opportunity, allowed by the person's function there, or by the venture's write access when they have none. */
const change = (part: Part | ((b: Record<string, unknown>) => Part), fn: Handler, created = false) => handle('opportunity', async (c, u, v, b) => {
  mayChange(await accessTo(c.env, v.pid, u, c.req.param('uid') ?? '', v.canWrite), typeof part === 'function' ? part(b) : part, b);
  return fn(c, u, v, b);
}, created);

router.get('/', handle(false, (c, u, v) => opportunityList(c.env, v.pid, u, v.canWrite, { offset: c.req.query('offset') })));
router.post('/', handle(true, (c, u, v, b) => addOpportunity(c.env, v.pid, u, b), true));
router.post('/import', handle(true, (c, u, v, b) => importOpportunities(c.env, v.pid, u, b)));
router.get('/:uid', handle(false, (c, u, v) => opportunityDetail(c.env, v.pid, u, c.req.param('uid') ?? '', v.canWrite)));
router.patch('/:uid', change('next_action', (c, u, v, b) => updateOpportunity(c.env, v.pid, u, c.req.param('uid') ?? '', b)));
router.post('/:uid/proposals', change('scope', (c, u, v, b) => addProposal(c.env, v.pid, u, c.req.param('uid') ?? '', b), true));
router.patch('/:uid/proposals/:proposal', change('scope', (c, u, v, b) => decideProposal(c.env, v.pid, u, c.req.param('uid') ?? '', c.req.param('proposal') ?? '', b)));
router.post('/:uid/deliverables', change('deliverables', (c, u, v, b) => addDeliverable(c.env, v.pid, u, c.req.param('uid') ?? '', b), true));
router.post('/:uid/deliverables/:deliverable/events', change((b) => (b.kind === 'recovery' ? 'recovery' : 'deliverables'), (c, u, v, b) => recordDelivery(c.env, v.pid, u, c.req.param('uid') ?? '', c.req.param('deliverable') ?? '', b), true));
router.post('/:uid/invoices', change('collection', (c, u, v, b) => addInvoice(c.env, v.pid, u, c.req.param('uid') ?? '', b), true));
router.post('/:uid/invoices/:invoice/void', change('collection', (c, u, v, b) => voidInvoice(c.env, v.pid, u, c.req.param('uid') ?? '', c.req.param('invoice') ?? '', b)));
router.post('/:uid/invoices/:invoice/payments', change('collection', (c, u, v, b) => addPayment(c.env, v.pid, u, c.req.param('uid') ?? '', c.req.param('invoice') ?? '', b), true));
router.post('/:uid/payments/:payment/refunds', change('collection', (c, u, v, b) => addRefund(c.env, v.pid, u, c.req.param('uid') ?? '', c.req.param('payment') ?? '', b), true));
router.post('/:uid/renewals', change('renewal', (c, u, v, b) => recordRenewal(c.env, v.pid, u, c.req.param('uid') ?? '', b), true));
router.post('/:uid/reviews', handle('opportunity', async (c, u, v, b) => {
  const access = await accessTo(c.env, v.pid, u, c.req.param('uid') ?? '', v.canWrite);
  mayChange(access, 'review');
  return openReview(c.env, v.pid, u, c.req.param('uid') ?? '', b, access);
}, true));
router.post('/:uid/grants', handle('opportunity', (c, u, v, b) => setGrants(c.env, v.pid, u, c.req.param('uid') ?? '', v.canWrite, b)));

export const mount: RouteMount = { path: '/api/grow/opportunities', router: router };
export default router;
