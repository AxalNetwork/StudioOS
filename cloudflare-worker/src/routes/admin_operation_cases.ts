/**
 * D10662 part 2 (#10662): a Super Admin records what really happened to an operation whose outcome is unknown. Orders only.
 *
 *   GET  /queue?cursor=&limit=     unresolved orders with their cases, escalated ones first, and the operator's saved place
 *   PUT  /queue/cursor             keep that place {cursor}, or null to start again
 *   POST /                         open the case for one order {kind, id}
 *   GET  /:uid                     one case: its five stages, receipts and history
 *   POST /:uid/evidence-requests   {based_on, source, reason_code, reference, dated}
 *   POST /:uid/receipts            {based_on, source, receipt_ref, operation_key, shows, dated}
 *   POST /:uid/outcome             {based_on, outcome, reason_code, reference, dated}
 *   POST /:uid/escalations         {based_on, reason_code, reference, dated}
 *
 * WHO. The owner's answer to Q2: Super Admins only. Reads take the elevation, writes the write bar (a TOTP session and a
 * recent step-up). A stale change answers 409 `revision_conflict` with the current case. Nothing here contacts a provider
 * or repeats an operation.
 */
import { Hono, type Context } from 'hono';
import type { Env } from '../types';
import { requireSuperAdmin, requireSuperAdminWriteBar } from '../auth';
import { logAdminAction } from '../services/adminAudit';
import { CaseRefusal, changeCase, openCase, readCase, readQueue, saveCursor, type CaseAction } from '../services/operationCases';
import { itemLimit } from '../services/unresolvedOperations';
import { readJsonObject } from '../util/jsonBody';
import { refusalBody, refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';

type Ctx = Context<{ Bindings: Env }>;
const r = new Hono<{ Bindings: Env }>();

async function answer(c: Ctx, run: () => Promise<object>): Promise<Response> {
  c.header('Cache-Control', 'private, no-store');
  try { return c.json(await run()); } catch (e) {
    if (e instanceof CaseRefusal) return c.json({ ...refusalBody({ code: e.code, message: e.sentence }), ...e.extra }, e.status);
    return refuse(c, 503, { code: 'cases_unreadable', message: 'The cases could not be read. This does not mean the queue is empty. Try again in a moment.', raw: e });
  }
}
const uidOf = (c: Ctx) => String(c.req.param('uid'));

r.get('/queue', async (c) => {
  const user = await requireSuperAdmin(c);
  return answer(c, () => readQueue(c.env, user.id, c.req.query('cursor') ?? null, itemLimit(c.req.query('limit')), new Date()));
});
r.put('/queue/cursor', async (c) => {
  const user = await requireSuperAdmin(c);
  const body = await readJsonObject(c);
  if (body instanceof Response) return body;
  return answer(c, () => saveCursor(c.env, user.id, body.cursor, new Date()));
});
r.post('/', async (c) => {
  const user = await requireSuperAdminWriteBar(c);
  const body = await readJsonObject(c);
  if (body instanceof Response) return body;
  return answer(c, async () => {
    const out = await openCase(c.env, user.id, body, new Date());
    if (out.opened) await logAdminAction(c.env, user.id, user.email, 'operation_case_opened', { case_uid: out.case.uid });
    return out;
  });
});
r.get('/:uid', async (c) => {
  await requireSuperAdmin(c);
  return answer(c, async () => ({ case: await readCase(c.env, uidOf(c), new Date()) }));
});

const change = (action: CaseAction) => async (c: Ctx) => {
  const user = await requireSuperAdminWriteBar(c);
  const body = await readJsonObject(c);
  if (body instanceof Response) return body;
  return answer(c, async () => {
    const out = await changeCase(c.env, user.id, uidOf(c), action, body, new Date());
    if (!out.duplicate) await logAdminAction(c.env, user.id, user.email, 'operation_case_' + action, { case_uid: out.case.uid, revision: out.case.revision });
    return out;
  });
};
r.post('/:uid/evidence-requests', change('evidence_requested'));
r.post('/:uid/receipts', change('receipt_recorded'));
r.post('/:uid/outcome', change('outcome_recorded'));
r.post('/:uid/escalations', change('escalated'));

export const mount: RouteMount = { path: '/api/admin/operation-cases', router: r };
