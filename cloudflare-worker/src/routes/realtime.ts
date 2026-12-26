import { heldLicences, holdsLicence } from '../services/accountLicences';
/**
 * WebSocket upgrade routes for real-time fan-out.
 *
 *   GET /api/pipeline/ws/:deal_id   — admin/partner only, joins PipelineRoom
 *   GET /api/onboarding/ws/:user_id — admin or owner, joins OnboardingChat
 *
 * Why ?token= in the query string: browsers cannot set Authorization
 * headers on the initial WebSocket handshake. The token is the same JWT
 * the rest of the API uses; we decode it here, enforce RBAC, then forward
 * the upgrade request to the DO with X-Auth-* headers.
 *
 * Rate limit: max 30 upgrade attempts per user per minute, KV-backed
 * (separate window from the regular HTTP rate limit so a noisy reconnect
 * loop doesn't lock the user out of the JSON API).
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { decodeJWT, sessionStanding } from '../auth';
import { getSQL } from '../db';
import { pipelineCan, pipelineProject, type PipelinePrincipal } from '../services/pipelineAccess';
import { doNamespace } from '../util/doNamespace';

const realtime = new Hono<{ Bindings: Env }>();

const UPGRADE_LIMIT = 30;
const UPGRADE_WINDOW_S = 60;

export async function checkUpgradeRate(env: Env, userId: number): Promise<boolean> {
  if (!env.RATE_LIMITS) return true;
  const key = `ws:upgrade:${userId}:${Math.floor(Date.now() / (UPGRADE_WINDOW_S * 1000))}`;
  const cur = parseInt((await env.RATE_LIMITS.get(key)) || '0', 10);
  if (cur >= UPGRADE_LIMIT) return false;
  await env.RATE_LIMITS.put(key, String(cur + 1), { expirationTtl: UPGRADE_WINDOW_S * 2 });
  return true;
}

/**
 * Epic 11 — extract the bearer JWT from either:
 *   1. `Sec-WebSocket-Protocol: bearer.<jwt>`  (preferred — RFC-compliant,
 *      keeps the token out of URL strings, server access logs, and HTTP
 *      Referer headers; the browser-side `useWebSocket` hook now sends this).
 *   2. `?token=<jwt>` query string  (legacy fallback for any client that
 *      hasn't been upgraded yet — kept so a partial deploy doesn't break
 *      live connections).
 *
 * Returns the raw JWT string, or `null` if neither carrier is present.
 */
function extractBearerToken(c: any): string | null {
  const proto = c.req.header('sec-websocket-protocol') || '';
  if (proto) {
    const offered = proto.split(',').map((s: string) => s.trim()).filter(Boolean);
    for (const p of offered) {
      if (p.startsWith('bearer.')) return p.slice('bearer.'.length);
    }
  }
  const q = c.req.query('token');
  return q || null;
}

/**
 * D4676 — the token facts a long-lived socket is re-checked against: issue
 * time, session row, support-session record and operator. Carried to the
 * Durable Object so an established connection asks `sessionStanding` the same
 * question the upgrade asked, at every event, and ends when the answer
 * changes. Identifiers only; no token or secret is forwarded.
 */
export type UpgradeSession = { iat: number | null; jti: string | null; sid: number | null; impersonated_by: number | null };

export async function authenticateForUpgrade(c: any): Promise<{ id: number; email: string; role: string; kyc_status: string | null; licences?: string[]; founder_id?: number | null; session?: UpgradeSession } | null> {
  const token = extractBearerToken(c);
  if (!token) return null;
  try {
    const payload = await decodeJWT(c.env, token);
    const sql = getSQL(c.env);
    const rows = await sql`SELECT id, email, role, is_active, kyc_status, jwt_min_iat, founder_id, email_verified FROM users WHERE id = ${payload.user_id}`;
    await sql.end();
    if (!rows.length || !rows[0].is_active) return null;
    // D4669 — the same standing `getCurrentUser` asks for: the sign-out floor,
    // the session row, the support-session record. This door decoded the
    // token and checked the account only, so a revoked or signed-out session
    // could still open a realtime channel. An unreadable store refuses.
    const standing = await sessionStanding(c.env, payload, rows[0]);
    if (!standing.ok) return null;
    if (standing.stepUpDue && new Date(standing.stepUpDue).getTime() < Date.now()) return null;
    const num = (v: unknown) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
    return {
      id: rows[0].id, email: rows[0].email, role: rows[0].role, kyc_status: rows[0].kyc_status ?? null,
      licences: await heldLicences(c.env.DB, rows[0]),
      founder_id: rows[0].founder_id ?? null,
      session: {
        iat: num(payload.iat),
        jti: typeof payload.jti === 'string' ? payload.jti : null,
        sid: num(payload.sid),
        impersonated_by: num(payload.impersonated_by),
      },
    };
  } catch {
    return null;
  }
}

/**
 * Build the upgrade Request that gets handed to the Durable Object.
 * Forwards the original `Sec-WebSocket-Protocol` header verbatim so the DO
 * can echo the chosen subprotocol on its 101 response — the WebSocket
 * handshake REQUIRES the server to echo exactly one of the offered
 * subprotocols, otherwise the browser closes the socket with code 1006.
 */
function buildUpgradeRequest(c: any, user: { id: number; role: string; session?: UpgradeSession }): Request {
  const headers: Record<string, string> = {
    upgrade: 'websocket',
    'x-auth-user-id': String(user.id),
    'x-auth-role': user.role,
  };
  // D4676: the session facts the room re-checks at every event (see UpgradeSession).
  if (user.session) headers['x-auth-session'] = JSON.stringify(user.session);
  const proto = c.req.header('sec-websocket-protocol');
  if (proto) headers['sec-websocket-protocol'] = proto;
  return new Request('https://do/ws', { headers });
}

// Mirror the global /api/* KYC gate for WS upgrades, which bypass the
// Authorization-header-based middleware because browsers can only auth via
// ?token=. Admins are exempt — same policy as the HTTP gate.
function kycOk(user: { role: string; kyc_status: string | null }): boolean {
  // Task #2 — KYC is investor-only. Admins always bypass; founders,
  // partners, and advisors never need KYC and pass through. Only
  // investors are required to be approved to subscribe to per-deal
  // realtime channels (the overview channel allows any authed user).
  if (user.role === 'admin') return true;
  if (!holdsLicence(user, 'investor')) return true;
  return user.kyc_status === 'approved';
}

// GET /api/pipeline/ws/:deal_id — broadcasts pipeline events for one deal.
// D4676: admitted by the Pipeline READ rule for THIS deal
// (`services/pipelineAccess.ts`), the rule the list and the detail use. It
// used to admit any partner or investor to any deal.
realtime.get('/pipeline/ws/:deal_id', async (c) => {
  if (c.req.header('upgrade') !== 'websocket') {
    return c.json({ error: 'Expected WebSocket upgrade' }, 426);
  }
  if (!c.env.PIPELINE_ROOM) return c.json({ error: 'Realtime disabled' }, 503);

  const user = await authenticateForUpgrade(c);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);

  const dealId = c.req.param('deal_id');
  // Special channel "overview" is the global notifications + board feed —
  // any authenticated active user may subscribe (founders need it for the
  // bell). The PipelineRoom DO filters per-user `notification` frames by
  // socket attachment, and (D4676) sends a deal's board event only to a
  // socket whose account may READ that deal, re-checking its session first.
  const isOverview = dealId === 'overview';
  if (!isOverview) {
    if (!/^\d+$/.test(dealId)) return c.json({ error: 'Invalid deal_id' }, 400);
    const project = await pipelineProject(c.env, Number(dealId));
    // Not found either way: an account that may not read a deal does not
    // learn from this door that it exists.
    if (!project || !(await pipelineCan(c.env, { id: user.id, role: user.role as PipelinePrincipal['role'], founder_id: user.founder_id ?? null, licences: user.licences }, project, 'read'))) {
      return c.json({ error: 'Not found' }, 404);
    }
    if (!kycOk(user)) return c.json({ error: 'KYC verification required', kyc_required: true }, 403);
  }
  if (!(await checkUpgradeRate(c.env, user.id))) return c.json({ error: 'Too many WS upgrades' }, 429);

  const roomName = dealId === 'overview' ? 'overview' : `deal:${dealId}`;
  const rooms = doNamespace(c.env, c.env.PIPELINE_ROOM);
  const id = rooms.idFromName(roomName);
  const stub = rooms.get(id);
  // Forward the upgrade to the DO with auth context attached.
  return stub.fetch(buildUpgradeRequest(c, user));
});

// GET /api/onboarding/ws/:user_id — broadcasts new chat messages.
// Allowed: admin, OR the founder whose user_id matches.
realtime.get('/onboarding/ws/:user_id', async (c) => {
  if (c.req.header('upgrade') !== 'websocket') {
    return c.json({ error: 'Expected WebSocket upgrade' }, 426);
  }
  if (!c.env.ONBOARDING_CHAT) return c.json({ error: 'Realtime disabled' }, 503);

  const user = await authenticateForUpgrade(c);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);

  const targetUserId = c.req.param('user_id');
  if (!/^\d+$/.test(targetUserId)) return c.json({ error: 'Invalid user_id' }, 400);

  const isAdmin = user.role === 'admin';
  const isSelf = String(user.id) === targetUserId;
  if (!isAdmin && !isSelf) return c.json({ error: 'Forbidden' }, 403);
  // Note: NO KYC gate here. Founders self-watching their onboarding chat
  // is part of the pre-KYC onboarding flow itself. Admins are always exempt.
  if (!(await checkUpgradeRate(c.env, user.id))) return c.json({ error: 'Too many WS upgrades' }, 429);

  const chats = doNamespace(c.env, c.env.ONBOARDING_CHAT);
  const id = chats.idFromName(`user:${targetUserId}`);
  const stub = chats.get(id);
  return stub.fetch(buildUpgradeRequest(c, user));
});

// GET /api/realtime/room/:kind/:id/count — admin-only, exact connection
// count for one room. Used by the infra dashboard.
realtime.get('/realtime/room/:kind/:id/count', async (c) => {
  const user = await authenticateForUpgrade(c);
  if (!user || user.role !== 'admin') return c.json({ error: 'Admin required' }, 403);
  const kind = c.req.param('kind');
  const id = c.req.param('id');
  let ns: DurableObjectNamespace | undefined;
  let name = '';
  if (kind === 'pipeline') { ns = c.env.PIPELINE_ROOM; name = `deal:${id}`; }
  else if (kind === 'onboarding') { ns = c.env.ONBOARDING_CHAT; name = `user:${id}`; }
  else return c.json({ error: 'Unknown kind' }, 400);
  if (!ns) return c.json({ error: 'Realtime disabled' }, 503);
  const scoped = doNamespace(c.env, ns);
  const doId = scoped.idFromName(name);
  const stub = scoped.get(doId);
  const r = await stub.fetch('https://do/count');
  return new Response(await r.text(), { status: r.status, headers: { 'content-type': 'application/json' } });
});

export default realtime;
