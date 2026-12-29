/**
 * #9817 part 3 — Eadwyn's suggested lane limits for Pipeline › Negotiations (PP-11), at
 * `/api/partner/pipeline/limit-drafts`. The rules are `services/partnerLimitDrafts.ts`.
 *
 *   GET  /        → { proposal | null }                       the caller's own open proposal for their firm
 *   POST /quote   → { quote: { model, hold_microusd, confirm_quote } }
 *   POST /run     { confirm_quote } → { proposal | null, cost }   null when the answer failed its check
 *
 * The gate is the limits' own (`actingPartner`). Limits belong to the firm, so the reads are the whole firm's even
 * with a company selected. Metered: no run without the quote the person saw (402 `quote_required`); 403 `assist_off`
 * and a 402 budget stop come before any charge. With no open negotiation there is nothing to read: 409
 * `nothing_to_propose`. A new proposal withdraws the caller's earlier open one.
 *
 * Nothing here writes a limit. Accept, Edit and Discard are the rail's (`POST /api/ai/rail/proposals/:uid/decide`);
 * a limit changes only through `PUT /negotiations/wip-limits/:stage`.
 */
import { Hono, type Context } from 'hono';
import type { Env } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { quoteRun, run } from '../services/aiRouter';
import { AI_SURFACE } from '../services/aiSurfaces';
import { negotiationIsOpen } from '../services/partnerPipelineRules';
import { listRail, proposeRail, withdrawRail } from '../services/railProposals';
import { LIMIT_DRAFT_OPTION, LIMIT_DRAFT_PAGE, limitDraftFrom, limitDraftRecord, limitDraftRun, limitFacts, type LimitFacts } from '../services/partnerLimitDrafts';
import { sha256Hex } from '../services/workGraphContracts';
import { readJsonObject } from '../util/jsonBody';
import { railFor, refuseRun } from '../util/railContext';
import { refuse } from '../util/refusal';
import { mapError } from './_t13t14t15_helpers';
import { daysBetween } from './_partner_workspace_helpers';
import { WIP_STAGES, actingPartner, laneLimitOk, readNegotiationWipLimits } from './partner_pipeline';

type C = Context<{ Bindings: Env }>;
const router = new Hono<{ Bindings: Env }>();
const OFF = 'Eadwyn cannot suggest limits right now. Nothing was charged and no limit changed.';
/** More open negotiations than one read holds: refuse rather than suggest from part of them. */
const OPEN_MAX = 1000;

async function firmFacts(env: Env, partnerId: number): Promise<LimitFacts | null> {
  const { results } = await env.DB.prepare(
    `SELECT g.stage, g.last_moved_at, q.status FROM quote_negotiations g JOIN quotes q ON q.id = g.quote_id
      WHERE q.partner_id = ? AND g.stage <> 'closed' ORDER BY g.id LIMIT ?`,
  ).bind(partnerId, OPEN_MAX + 1).all<{ stage: string; last_moved_at: string | null; status: string }>();
  if (results.length > OPEN_MAX) return null;
  const open = results.filter((r) => negotiationIsOpen(r.stage, r.status)).map((r) => ({ stage: r.stage, days: daysBetween(r.last_moved_at) }));
  return limitFacts(WIP_STAGES, await readNegotiationWipLimits(env, partnerId), open);
}

/** The run this press would make, priced, or the response that refuses it. */
async function priced(c: C) {
  const { user, partnerId } = await actingPartner(c);
  const userId = Number(user.id), record = limitDraftRecord(partnerId);
  const facts = await firmFacts(c.env, partnerId);
  if (!facts) return { refused: refuse(c, 409, { code: 'too_many_open', message: `More than ${OPEN_MAX} negotiations are open, too many to read at once. Nothing was charged.` }) };
  if (!Object.values(facts.lanes).some((lane) => lane.open)) {
    return { refused: refuse(c, 409, { code: 'nothing_to_propose', message: 'No negotiation is open, so there is nothing to suggest a limit from. Nothing was charged.' }) };
  }
  const { page } = railFor(c, { page: LIMIT_DRAFT_PAGE });
  const opts = limitDraftRun(userId, page, record, facts);
  const q = await quoteRun(c.env, opts);
  if (!q.ok) return { refused: refuseRun(c, q) ?? refuse(c, 503, { code: 'model_unavailable', message: OFF }) };
  const confirm_quote = await sha256Hex(new TextEncoder().encode(JSON.stringify([userId, record, facts, q.model, q.hold_microusd])));
  return { userId, record, page, facts, opts, quote: { model: q.model, hold_microusd: q.hold_microusd, confirm_quote } };
}

router.get('/', async (c) => {
  try {
    const { user, partnerId } = await actingPartner(c);
    const [proposal] = await listRail(c.env, Number(user.id), { option: LIMIT_DRAFT_OPTION, record: limitDraftRecord(partnerId), status: 'proposed' });
    return c.json({ proposal: proposal ?? null });
  } catch (e) { return mapError(c, e); }
});

router.post('/quote', async (c) => {
  try {
    const p = await priced(c);
    return p.refused ?? c.json({ quote: p.quote });
  } catch (e) { return mapError(c, e); }
});

router.post('/run', async (c) => {
  try {
    const b = await readJsonObject<Record<string, unknown>>(c, { allowEmpty: true });
    if (b instanceof Response) return b;
    const p = await priced(c);
    if (p.refused) return p.refused;
    if (b.confirm_quote !== p.quote.confirm_quote) {
      return refuse(c, 402, { code: 'quote_required', message: 'Confirm the cost before Eadwyn suggests limits. Nothing was run.', extra: { quote: p.quote } });
    }
    // The surface and rail are `limitDraftRun`'s own, restated here so the D552 and D765 guards read them at the call.
    const res = await run(c.env, { ...p.opts, model: p.quote.model, surface: AI_SURFACE.partnerNegotiations, rail: p.opts.rail });
    if (!res.ok) return refuseRun(c, res) ?? refuse(c, 503, { code: 'model_unavailable', message: OFF });
    const usageLogId = res.usageLogId ?? null;
    const charged = usageLogId
      ? await c.env.DB.prepare('SELECT charged_microusd FROM ai_usage_logs WHERE id = ? AND user_id = ?').bind(usageLogId, p.userId).first<{ charged_microusd: number | null }>().catch(() => null)
      : null;
    const cost = { usage_log_id: usageLogId, charged_microusd: charged?.charged_microusd == null ? null : Number(charged.charged_microusd) };
    const lanes = limitDraftFrom(res.output, p.facts, laneLimitOk);
    if (!lanes) return c.json({ proposal: null, cost });
    await withdrawRail(c.env, p.userId, LIMIT_DRAFT_OPTION, p.record);
    const proposal = await proposeRail(c.env, {
      userId: p.userId, page: p.page, option: LIMIT_DRAFT_OPTION, record: p.record, kind: 'proposal',
      payload: { proposal: 'lane_limits', lanes }, model: res.usage?.model ?? p.quote.model, usageLogId,
    });
    return c.json({ proposal, cost });
  } catch (e) { return mapError(c, e); }
});

export default router;

export const mount: RouteMount = { path: '/api/partner/pipeline/limit-drafts', router: router };
