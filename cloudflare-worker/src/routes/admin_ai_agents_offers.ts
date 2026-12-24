/**
 * D8913 (#8913) — which registry entries (D8080) teams may deploy, mounted at `/api/admin/ai-agents/registry-offers`.
 * Super Admin only.
 *
 *   GET    /          every current entry: whether it can be offered and why not, what a team copy would hold, what its
 *                     manifest names that no team agent can hold, its limits, and its live offer
 *   PUT    /:name     { version, max_cap_microusd, reason }   offer that exact version, replacing the live offer
 *   DELETE /:name     { reason }                              stop offering it. Copies already deployed keep working; pause or
 *                     remove them, or revoke a capability, to stop one.
 *
 * Every write takes a reason and writes the admin audit row in the same batch. Nothing is offered until someone here
 * offers it, and a changed manifest is a new version, so it must be offered again. `services/agents/registryDeploy.ts`
 * holds the rules.
 */
import { Hono, type Context } from 'hono';
import type { Env } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { requireSuperAdmin, requireSuperAdminWriteBar } from '../auth';
import { refuse } from '../util/refusal';
import { CAPABILITY_REASON_MAX, capabilityReason } from '../services/agentCapabilities';
import { aiAdminAuditStatement } from '../services/agents/adminAudit';
import { PLATFORM_CAP_MAX_MICROUSD } from '../services/agents/rosterAdmin';
import { carriedCapabilities, entryAt, liveOffer, offerStatements, offerableOf, offersWithEntries, withdrawStatement, type Offer } from '../services/agents/registryDeploy';

type C = Context<{ Bindings: Env }>;
const r = new Hono<{ Bindings: Env }>();
const body = async (c: C): Promise<Record<string, unknown>> => {
  const b = await c.req.json().catch(() => null);
  return b && typeof b === 'object' && !Array.isArray(b) ? b as Record<string, unknown> : {};
};
const noReason = (c: C) => refuse(c, 400, { code: 'reason_required', message: `Give a reason of 1 to ${CAPABILITY_REASON_MAX} characters.` });
const offerView = (o: Offer | null) => (o ? { version: o.version, max_cap_microusd: o.max_cap_microusd, offered_at: o.offered_at, reason: o.reason } : null);

async function view(env: Env) {
  const current = (await env.DB.prepare('SELECT name, version FROM agent_registry WHERE superseded_at IS NULL ORDER BY name').all<{ name: string; version: string }>()).results ?? [];
  const offers = new Map((await offersWithEntries(env)).map((x) => [x.offer.name, x]));
  const agents = [];
  for (const n of current) {
    const e = (await entryAt(env, n.name, n.version))!;
    const may = offerableOf(e);
    const offer = offers.get(n.name)?.offer ?? null;
    agents.push({
      name: e.name, version: e.version, kind: e.kind, status: e.status, limits: e.limits,
      ...((x) => ({ capabilities: x.carried, not_carried: x.not_carried }))(carriedCapabilities(e.capabilities)),
      offerable: may.ok, refusal: may.ok ? null : { code: may.code, message: may.message },
      offer: offerView(offer),
      // An offer of an older version: teams cannot deploy it until the current one is offered.
      offer_is_current: offer ? offer.version === e.version : null,
    });
  }
  return { status: current.length ? 'recorded' : 'not_recorded', agents };
}

r.get('/', async (c) => {
  await requireSuperAdmin(c);
  return c.json(await view(c.env));
});

r.put('/:name', async (c) => {
  const admin = await requireSuperAdminWriteBar(c);
  const b = await body(c);
  const reason = capabilityReason(b.reason); if (!reason) return noReason(c);
  const max = b.max_cap_microusd;
  if (!Number.isSafeInteger(max) || (max as number) <= 0 || (max as number) > PLATFORM_CAP_MAX_MICROUSD) {
    return refuse(c, 400, { code: 'invalid_cap', message: 'The most a team may spend a month is a whole number of micro-dollars above zero.' });
  }
  const entry = await entryAt(c.env, c.req.param('name'), b.version);
  if (!entry) return refuse(c, 404, { code: 'registry_entry_not_found', message: 'The registry has no such version of that agent.' });
  const may = offerableOf(entry);
  if (!may.ok) return refuse(c, may.status, { code: may.code, message: may.message });
  const before = await liveOffer(c.env, entry.name);
  await c.env.DB.batch([
    ...offerStatements(c.env, { name: entry.name, version: entry.version, max_cap_microusd: max as number, by: Number(admin.id), reason }),
    aiAdminAuditStatement(c.env, {
      adminUserId: Number(admin.id), action: 'policy.registry_offer', area: 'policy', subject: `registry:${entry.name}`, before: offerView(before),
      after: { version: entry.version, max_cap_microusd: max, capabilities: may.carried }, reason,
    }),
  ]);
  return c.json(await view(c.env));
});

r.delete('/:name', async (c) => {
  const admin = await requireSuperAdminWriteBar(c);
  const reason = capabilityReason((await body(c)).reason); if (!reason) return noReason(c);
  const before = await liveOffer(c.env, c.req.param('name'));
  if (!before) return refuse(c, 404, { code: 'not_offered', message: 'That agent is not offered to teams.' });
  await c.env.DB.batch([
    withdrawStatement(c.env, before.name, Number(admin.id)),
    aiAdminAuditStatement(c.env, { adminUserId: Number(admin.id), action: 'policy.registry_withdraw', area: 'policy', subject: `registry:${before.name}`, before: offerView(before), after: null, reason }),
  ]);
  return c.json(await view(c.env));
});

export const mount: RouteMount = { path: '/api/admin/ai-agents/registry-offers', router: r };
export default r;
