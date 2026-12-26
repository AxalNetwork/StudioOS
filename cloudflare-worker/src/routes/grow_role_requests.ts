/**
 * D10637-p2 (#10637, HG02) — a role requested from a gap on Grow › Talent.
 *
 *   GET  /api/grow/role-requests?project=<id>        the venture's requests, newest first, and whether this person may write
 *   GET  /api/grow/role-requests/:uid?project=<id>   one request, with what submitting it still needs
 *   POST /api/grow/role-requests                     { project, function_name, …fields } → a draft
 *   PUT  /api/grow/role-requests/:uid                { project, revision, …fields }: save the draft
 *   POST /api/grow/role-requests/:uid/submit         { project, revision }: send it for its two approvals
 *   POST /api/grow/role-requests/:uid/withdraw       { project, revision }
 *
 * WHO. As Talent's gaps (routes/grow_talent_gaps.ts): the venture's readers who
 * are members of its company read, and that company's editors write. Never HQ
 * without a seat, a support session or an archived company.
 *
 * NOT HERE. Approving, candidates, an invitation, a listing or a message.
 * Rules: services/roleRequests.ts.
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import { archivedRefusal, companyWriteDenial, isArchived, isSupportSession } from '../services/companyAccess';
import {
  createRoleRequest, listRoleRequests, readRoleRequest, saveRoleRequest, submitRoleRequest, withdrawRoleRequest, type Refusal,
} from '../services/roleRequests';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { scope } from './grow_talent_gaps';

type C = Context<{ Bindings: Env }>;
type Place = { companyId: number; projectId: number };
const roleRequests = new Hono<{ Bindings: Env }>();

const REFUSALS: Record<string, string> = {
  no_company: 'This venture has no company, so it has no responsibility to request a role for.',
  function_required: 'Choose the responsibility this role is for.',
  gap_not_found: 'This responsibility is no longer a gap.',
  gap_closed: 'This responsibility is covered now, so the role was not sent for approval.',
  request_exists: 'A role is already requested for this responsibility.',
  request_not_found: 'This role request is not available.',
  request_changed: 'Someone changed this request since you opened it. Reload before you act.',
  request_fixed: 'This request is no longer a draft, so it cannot be changed.',
  request_incomplete: 'Some details are still needed before this can be sent for approval.',
  request_unreadable: 'This role request could not be read, so nothing can be recorded on it.',
  revision_required: 'Reload the request before trying again.',
  kind_invalid: 'Choose staff, contractor, time-limited advisor or AI assistance.',
  outcome_invalid: 'An outcome is up to 1,000 characters.',
  rubric_invalid: 'Give each skill once, as must have or nice to have. Up to 12 skills.',
  budget_invalid: 'Give both ends of the budget, the lower one first.',
  currency_invalid: 'Choose the budget\'s currency.',
  dates_invalid: 'Choose real dates, with the end after the start.',
  approvers_invalid: 'Choose two different people to approve this.',
  approvers_unavailable: 'Each approver must be someone who can act for this company and open this venture.',
};
const said = (c: C, r: Refusal) => refuse(c, r.status, { code: r.error, message: REFUSALS[r.error], extra: { ...(r.missing ? { missing: r.missing } : {}), ...(r.uid ? { uid: r.uid } : {}) } });
const none = (error: string): Refusal => ({ ok: false, status: 409, error });

const unreadable = (c: C, raw: unknown) => {
  if ((raw as Error)?.message === 'Unauthorized') throw raw;
  return refuse(c, 503, { code: 'role_requests_unreadable', message: 'Role requests could not be read. Try again.', raw });
};
const blockedWhy = async (c: C, company: { id: number; archived_at: string | null }, user: User) =>
  isArchived(company) ? 'archived' : (await companyWriteDenial(c.env, company, user, await isSupportSession(c)))?.message ?? null;

roleRequests.get('/', async (c) => {
  try {
    const user = await requireAuth(c);
    const s = await scope(c, user, c.req.query('project'));
    if (s instanceof Response) return s;
    const read_at = new Date().toISOString();
    if (!s.company) return c.json({ company: null, read_at, requests: null, can_write: false });
    const [requests, blocked] = await Promise.all([listRoleRequests(c.env, Number(c.req.query('project'))), blockedWhy(c, s.company, user)]);
    return c.json({ company: { uid: s.company.uid, name: s.company.company_name }, read_at, requests, can_write: !blocked });
  } catch (e) { return unreadable(c, e); }
});

roleRequests.get('/:uid', async (c) => {
  try {
    const user = await requireAuth(c);
    const s = await scope(c, user, c.req.query('project'));
    if (s instanceof Response) return s;
    const request = s.company && await readRoleRequest(c.env, Number(c.req.query('project')), c.req.param('uid'));
    if (!s.company || !request) return said(c, { ok: false, status: 404, error: 'request_not_found' });
    return c.json({ read_at: new Date().toISOString(), request, can_write: !(await blockedWhy(c, s.company, user)) });
  } catch (e) { return unreadable(c, e); }
});

type Write = (place: Place, userId: number, body: Record<string, unknown>) => Promise<{ ok: true; uid: string } | Refusal>;
/** The one path every write takes: the venture, its company's editors, then the change and the request as it is now. */
async function write(c: C, run: Write, status: 200 | 201 = 200) {
  try {
    const user = await requireAuth(c);
    const body = await readJsonObject<Record<string, unknown>>(c);
    if (body instanceof Response) return body;
    const s = await scope(c, user, body.project);
    if (s instanceof Response) return s;
    if (!s.company) return said(c, none('no_company'));
    const denial = await companyWriteDenial(c.env, s.company, user, await isSupportSession(c));
    if (denial) return refuse(c, 403, { code: denial.code, message: denial.message });
    if (isArchived(s.company)) return archivedRefusal(c);
    const place = { companyId: s.company.id, projectId: Number(body.project) };
    const r = await run(place, Number(user.id), body);
    if (!r.ok) return said(c, r);
    return c.json({ read_at: new Date().toISOString(), request: await readRoleRequest(c.env, place.projectId, r.uid), can_write: true }, status);
  } catch (e) { return unreadable(c, e); }
}
roleRequests.post('/', (c) => write(c, (p, u, b) => createRoleRequest(c.env, p.companyId, p.projectId, u, b), 201));
roleRequests.put('/:uid', (c) => write(c, (p, u, b) => saveRoleRequest(c.env, p.companyId, p.projectId, u, c.req.param('uid'), b)));
roleRequests.post('/:uid/submit', (c) => write(c, (p, u, b) => submitRoleRequest(c.env, p.companyId, p.projectId, u, c.req.param('uid'), b)));
roleRequests.post('/:uid/withdraw', (c) => write(c, (p, u, b) => withdrawRoleRequest(c.env, p.projectId, u, c.req.param('uid'), b)));

export default roleRequests;
export const mount: RouteMount = { path: '/api/grow/role-requests', router: roleRequests };
