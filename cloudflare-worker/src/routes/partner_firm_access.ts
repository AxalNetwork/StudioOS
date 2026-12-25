/** D10640 part 12 (#10640) — who does what in an operating partner's firm: the firm's people and their functions at /api/partner/firm, and Axal HQ's choice of a firm's main account at /api/admin/partners/firms/:id/main-account. */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { requireAdmin, requireAuth, requireBranchNotSuspended } from '../auth';
import { logAdminAction } from '../services/adminAudit';
import { Refused } from '../services/growWriters';
import { chooseMain, firmPeople, mainAccount, setFunctions } from '../services/partnerFirmAccess';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import { mapError, requirePartnerProfile } from './_t13t14t15_helpers';

type C = Context<{ Bindings: Env }>;
const firm = new Hono<{ Bindings: Env }>();
const hq = new Hono<{ Bindings: Env }>();

const said = (c: C, e: unknown) => (e instanceof Refused
  ? c.json({ detail: e.sentence, ...(e.field ? { field: e.field } : {}), ...(e.extra ?? {}) }, e.status as 400) : mapError(c, e));
const id = (c: C, what: string): number => {
  const raw = c.req.param('id') ?? '';
  if (!/^[1-9][0-9]{0,14}$/.test(raw)) throw new Refused(404, what);
  return Number(raw);
};

firm.get('/people', async (c) => {
  try {
    const user = await requireAuth(c) as User;
    const partner = await requirePartnerProfile(c.env, user);
    return c.json(await firmPeople(c.env, Number(partner.id), user));
  } catch (e) { return said(c, e); }
});

firm.put('/people/:id', async (c) => {
  try {
    const user = await requireAuth(c) as User;
    const partner = await requirePartnerProfile(c.env, user);
    const b = await readJsonObject(c);
    if (b instanceof Response) return b;
    return c.json(await setFunctions(c.env, Number(partner.id), user, id(c, 'Choose someone in your firm'), b));
  } catch (e) { return said(c, e); }
});

hq.get('/firms/:id/main-account', async (c) => {
  await requireAdmin(c);
  try { return c.json(await mainAccount(c.env, id(c, 'This firm no longer exists'))); } catch (e) { return said(c, e); }
});

hq.put('/firms/:id/main-account', async (c) => {
  const admin = await requireAdmin(c) as User;
  await requireBranchNotSuspended(c);
  try {
    const b = await readJsonObject(c);
    if (b instanceof Response) return b;
    if (b.user_id === undefined) return refuse(c, 400, { code: 'user_id_required', message: 'Name an account, or null to clear the choice' });
    const partnerId = id(c, 'This firm no longer exists');
    const { from, ...now } = await chooseMain(c.env, partnerId, admin, b.user_id);
    await logAdminAction(c.env, admin.id, admin.email, 'partner_firm_main_account_set', { target_user_id: now.main_user_id ?? from, partner_id: partnerId, from, to: now.main_user_id });
    return c.json(now);
  } catch (e) { return said(c, e); }
});

export const mount: RouteMount[] = [{ path: '/api/partner/firm', router: firm }, { path: '/api/admin/partners', router: hq }];
export default firm;
