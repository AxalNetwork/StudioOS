/**
 * D9191 (#9191): `GET /api/health-detail`, the configuration flags the public `/api/health` no longer shows (bindings,
 * `github_sync`, `connectors_oauth`; `services/healthDetail.ts`). Two callers may read it:
 *
 *   - the release check (`scripts/check-spa-live.mjs`), with `Authorization: Bearer <HEALTH_DETAIL_TOKEN>`. The token is
 *     compared in constant time and must be at least 32 characters, so an unset or short secret turns this way off;
 *   - a Super Admin, signed in as usual.
 *
 * Anyone else is refused as `requireSuperAdmin` refuses. The path is deliberately not under `/api/health/`, which the
 * rate limiter exempts by prefix: a guessed token is rate-limited like any other request.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { requireSuperAdmin } from '../auth';
import { constantTimeEqual } from '../rpc/secret';
import { healthDetail } from '../services/healthDetail';
import type { RouteMount } from '../util/routeRegistry';

export const HEALTH_DETAIL_TOKEN_MIN = 32;
const detail = new Hono<{ Bindings: Env }>();

/** True when the request carries the release token, which is set and long enough. */
export function releaseTokenPresented(env: Env, authorization: string | undefined): boolean {
  const token = String(env.HEALTH_DETAIL_TOKEN ?? '');
  if (token.length < HEALTH_DETAIL_TOKEN_MIN) return false;
  const presented = /^Bearer\s+(\S+)\s*$/i.exec(authorization ?? '')?.[1] ?? '';
  return constantTimeEqual(presented, token);
}

detail.get('/', async (c) => {
  if (!releaseTokenPresented(c.env, c.req.header('authorization'))) await requireSuperAdmin(c);
  c.header('Cache-Control', 'no-store');
  return c.json(await healthDetail(c.env));
});

export const mount: RouteMount = { path: '/api/health-detail', router: detail };
export default detail;
