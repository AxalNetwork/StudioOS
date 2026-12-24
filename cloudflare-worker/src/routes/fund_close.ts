/**
 * D10653 (#10653) — the fund period close rehearsal: `/api/fund-close`.
 *
 * The checklist, the reconciliation, the correction history and the statement
 * preview are for the fund's GP of record and an admin, through
 * `requireFundGp` on every read and write. A GP of another fund gets that
 * gate's 404. An LP of this fund gets a 403 that names no figure and points at
 * their own statements, `GET /my-statements`, which `lpSelfScope` limits to
 * the caller's own LP rows.
 *
 * Writes also run the fund act gate: owners, records and closing are
 * `fund_report.draft`, issuing is `fund_report.issue`. Marking a rehearsal and
 * approving a close are an Axal admin's. No route here pays or notifies.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { requireFundGp } from '../services/fundGpAccess';
import { assertFundAct, auditFundAct } from '../services/fundAdminAccess';
import { AUTH_ERROR_STATUSES } from '../util/authErrors';
import { readJsonObjectOrNull } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { CloseRefusal } from '../services/fundClose';
import {
  addRecord, approveClose, assignOwner, closeEntities, closePeriod, closePeriodRow, isLpOfClose, issueClose, markRehearsal, myStatements,
  previewStatements, readChecklist, readCorrections, rehearsalEntities, unmarkRehearsal,
} from '../services/fundCloseActions';

const r = new Hono<{ Bindings: Env }>();
// GP gates throw Response objects; Hono only dispatches Error instances to onError.
r.use('*', async (_c, next) => {
  try { await next(); } catch (error) { if (error instanceof Response) return error; throw error; }
});
r.onError((error: any, c) => {
  if (error instanceof Response) return error;
  if (error instanceof CloseRefusal) return refuse(c, error.status, { code: error.code, message: error.publicMessage });
  const status = AUTH_ERROR_STATUSES[error?.message];
  if (status) return refuse(c, status, { code: 'fund_access_refused', message: 'This account cannot access this fund.' });
  return refuse(c, 503, { code: 'fund_close_unreadable', message: 'Unavailable: the period close could not be read or saved. Try again.', raw: error });
});

const idOf = (raw: string | undefined): number => {
  const n = /^\d+$/.test(raw ?? '') ? Number(raw) : 0;
  if (!Number.isSafeInteger(n) || n <= 0) throw new CloseRefusal(404, 'not_found', 'Fund or reporting period not found.');
  return n;
};
/** The GP of record or an admin. An LP of the fund is told where their own statement is; anyone else gets the gate's own answer. */
async function gp(c: any) {
  const user = await requireAuth(c); const fundId = idOf(c.req.param('fundId'));
  try { return await requireFundGp(c, fundId); } catch (error) {
    if (error instanceof Response && await isLpOfClose(c.env, user, fundId)) {
      throw new CloseRefusal(403, 'lp_checklist_denied', 'The close checklist is for the fund’s general partner and its reviewer. Your own statements are in Reports.');
    }
    throw error;
  }
}
async function open(c: any) {
  const g = await gp(c);
  const entities = await rehearsalEntities(c.env, g.fund.id);
  const period = await closePeriodRow(c.env, g.fund.id, idOf(c.req.param('periodId')));
  return { g, entities, period };
}
/** Marking and approving are an Axal admin's, checked beside the act gate (which lets the GP of record through). */
function adminOnly(g: { user: any }) {
  if (String(g.user?.role ?? '') !== 'admin') throw new CloseRefusal(403, 'admin_required', 'Only an Axal admin can do this.');
}
/** Null for a missing or malformed body: each write answers it with its own refusal. */
const body = (c: any) => readJsonObjectOrNull(c);

r.get('/my-statements', async (c) => c.json({ statements: await myStatements(c.env, await requireAuth(c)) }));

r.post('/:fundId/rehearsal', async (c) => {
  const g = await gp(c); adminOnly(g);
  await assertFundAct(c, g, 'fund_report.draft');
  const marked = await markRehearsal(c.env, g.user.id, g.fund.id, await body(c));
  await auditFundAct(c.env, g.user, 'fund_report.draft', { fund_id: g.fund.id, write: 'close_rehearsal' });
  return c.json(marked, 201);
});
/** Undo a mark made by mistake. The fund is live again and cannot be marked a second time. */
r.post('/:fundId/rehearsal/undo', async (c) => {
  const g = await gp(c); adminOnly(g);
  await assertFundAct(c, g, 'fund_report.draft');
  const undone = await unmarkRehearsal(c.env, g.user.id, g.fund.id, await body(c));
  await auditFundAct(c.env, g.user, 'fund_report.draft', { fund_id: g.fund.id, write: 'close_rehearsal_undone' });
  return c.json(undone);
});
r.post('/:fundId/records', async (c) => {
  const g = await gp(c); await assertFundAct(c, g, 'fund_report.draft');
  const written = await addRecord(c.env, g.user.id, await rehearsalEntities(c.env, g.fund.id), await body(c));
  if (written.created) await auditFundAct(c.env, g.user, 'fund_report.draft', { fund_id: g.fund.id, write: 'close_record', record_id: written.id });
  return c.json(written, written.created ? 201 : 200);
});
r.get('/:fundId/periods/:periodId', async (c) => {
  const g = await gp(c); const entities = await closeEntities(c.env, g.fund.id);
  if (!entities) return c.json({ rehearsal: false });
  const checklist = await readChecklist(c.env, g.fund, entities, await closePeriodRow(c.env, g.fund.id, idOf(c.req.param('periodId'))));
  return c.json({ ...checklist, can_approve: g.user.role === 'admin' });
});
r.get('/:fundId/periods/:periodId/corrections', async (c) => {
  const { entities, period } = await open(c);
  return c.json(await readCorrections(c.env, entities, period));
});
r.get('/:fundId/statements/:lpId', async (c) => {
  const g = await gp(c); const entities = await rehearsalEntities(c.env, g.fund.id);
  return c.json({ statements: await previewStatements(c.env, entities, idOf(c.req.param('lpId'))) });
});
r.put('/:fundId/periods/:periodId/owner', async (c) => {
  const { g, entities, period } = await open(c); await assertFundAct(c, g, 'fund_report.draft');
  const owner = await assignOwner(c.env, g.user.id, g.fund, entities, period, await body(c));
  await auditFundAct(c.env, g.user, 'fund_report.draft', { fund_id: g.fund.id, period_id: period.id, write: 'close_owner' });
  return c.json(owner);
});
r.post('/:fundId/periods/:periodId/close', async (c) => {
  const { g, entities, period } = await open(c); await assertFundAct(c, g, 'fund_report.draft');
  const closed = await closePeriod(c.env, g.user.id, g.fund, entities, period, await body(c));
  if (closed.created) await auditFundAct(c.env, g.user, 'fund_report.draft', { fund_id: g.fund.id, period_id: period.id, write: 'close' });
  return c.json({ close: closed }, closed.created ? 201 : 200);
});
r.post('/:fundId/periods/:periodId/approve', async (c) => {
  const { g, entities, period } = await open(c); adminOnly(g); await assertFundAct(c, g, 'fund_report.draft');
  const close = await approveClose(c.env, g.user.id, g.fund, entities, period, await body(c));
  await auditFundAct(c.env, g.user, 'fund_report.draft', { fund_id: g.fund.id, period_id: period.id, write: 'close_approval' });
  return c.json({ close });
});
r.post('/:fundId/periods/:periodId/issue', async (c) => {
  const { g, entities, period } = await open(c); await assertFundAct(c, g, 'fund_report.issue');
  const close = await issueClose(c.env, g.user.id, g.fund, entities, period, await body(c));
  await auditFundAct(c.env, g.user, 'fund_report.issue', { fund_id: g.fund.id, period_id: period.id, write: 'close_statements' });
  return c.json({ close });
});

export const mount: RouteMount = { path: '/api/fund-close', router: r };
export default r;
