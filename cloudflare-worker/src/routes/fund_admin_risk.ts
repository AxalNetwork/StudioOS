/**
 * D10720 (#10720) — `GET /api/fund-admin/funds/:id/risk`: the five risk views of one administered fund, for an HQ admin
 * in their own session (`services/fundAdminRisk.ts`). Audited before any figure is read; it writes nothing else.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { requireFundAdminReader } from '../services/fundAdminAccess';
import { AUDIT_UNAVAILABLE } from '../services/fundAdminOverview';
import { fundAdminRisk } from '../services/fundAdminRisk';
import { refuse } from '../util/refusal';

const router = new Hono<{ Bindings: Env }>();

router.get('/funds/:id/risk', async (c) => {
  const user = await requireFundAdminReader(c);
  const raw = c.req.param('id');
  if (!/^[1-9]\d{0,9}$/.test(raw)) return refuse(c, 400, { code: 'invalid_fund', message: 'The fund id is not valid.' });
  try {
    const risk = await fundAdminRisk(c.env, user, Number(raw), new Date().toISOString().slice(0, 10));
    if (risk === 'fund_not_administered') return refuse(c, 404, { code: 'fund_not_administered', message: 'This fund is not administered here.' });
    return risk ? c.json(risk) : c.json(AUDIT_UNAVAILABLE, 503);
  } catch (e) {
    return refuse(c, 503, { code: 'fund_risk_unreadable', message: 'The fund’s risk views could not be read.', raw: e });
  }
});

export const mount: RouteMount = { path: '/api/fund-admin', router: router };
export default router;
