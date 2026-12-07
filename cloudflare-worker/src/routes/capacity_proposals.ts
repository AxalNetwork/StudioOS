/**
 * D9570 (#9570, part of #7078) — Eadwyn's capacity proposals (`services/agents/capacityProposals.ts`), mounted at
 * `/api/capacity-proposals`:
 *
 *   POST /team/:scope/:id/quote     a team's editor   → { quote: { hold_microusd, model, confirm_quote } }
 *   POST /team/:scope/:id/run       + confirm_quote   → { proposal | null, cost }   TM20C, TM20D
 *   GET  /team/:scope/:id           the editor's own open team and recruit proposals for the team → { capacity, recruits }
 *   POST /recruits/:uid/quote       a manager who may decide the request (D7075's gate)
 *   POST /recruits/:uid/run         + confirm_quote   → { proposal | null, cost }   TM24's rail
 *   POST /hq/quote                  Super Admin
 *   POST /hq/run                    + confirm_quote   → { proposal | null, cost }   SA38
 *   GET  /hq                        the Super Admin's own open ceiling proposals → { proposals }
 *
 * `proposal` is the rail's own row (`services/railProposals.ts` RailProposal); its payload names the existing write
 * that accepts it (`accept: { method, path, body }`). Accept and Discard are the rail's
 * (`POST /api/ai/rail/proposals/:uid/decide`), which keep or drop the proposal and write no setting: the setting
 * changes only when the person sends that existing write (`PUT /api/teams/:scope/:id/engine`,
 * `POST /api/team-recruits/:uid/approve`, `PUT /api/admin/ai-agents/policy/capacity` with the reason).
 *
 * METERED. No run without the quote the person saw (402 `quote_required`). The switch is 403 `assist_off`, a budget
 * that cannot cover the run is 402 in the budget's words, both before anything is charged (`refuseRun`). When no
 * setting can help, 409 `nothing_to_propose` and no model is run. A new proposal withdraws the person's earlier open
 * one on the same record.
 *
 * GATES. A team: 404 `agent_engine_off` while the engine is off, 403 `not_member`, then 403 `not_manager` (the
 * engine PUT's own gates). A request: 404 `team_agents_off`, 404 `not_found`, 403 `not_manager`
 * (`canManage` with the roster flag, the approve route's gate), 409 `recruit_decided`. HQ: `requireSuperAdmin`.
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env, User } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { requireAuth, requireSuperAdmin } from '../auth';
import { quoteRun, run } from '../services/aiRouter';
import { AI_SURFACE } from '../services/aiSurfaces';
import { refuseRun } from '../util/railContext';
import { refuse } from '../util/refusal';
import { readJsonObject } from '../util/jsonBody';
import { listRail, proposeRail } from '../services/railProposals';
import { mapError } from './_t13t14t15_helpers';
import { agentEngineEnabled } from './agent_engine';
import { teamAgentsEnabled } from './team_agents';
import { canManage, canRead, loadScope, scopeOfAgent, type AgentRow, type Scope } from '../services/agents/teams';
import { recruitByUid, recruitsOf, type RecruitRow } from '../services/agents/recruits';
import {
  HQ_RECORD, OPTION_OF, PAGE_OF, ceilingChoice, ceilingDraftFrom, ceilingFacts, ceilingPayload, quoteDigest, recruitDraftFrom, recruitFacts,
  recruitPayload, recruitRecord, runOptions, teamChoices, teamDraftFrom, teamFacts, teamPayload, teamRecord, type CeilingFacts, type ProposalKind,
  type RecruitFacts, type TeamFacts,
} from '../services/agents/capacityProposals';

type C = Context<{ Bindings: Env }>;
type Facts = TeamFacts | RecruitFacts | CeilingFacts;
/** Who asks, about what, what the run reads now, and how its answer becomes a stored payload. */
type Ask = { kind: ProposalKind; userId: number; record: string; facts: Facts; payload: (output: string) => Record<string, unknown> | null };

const router = new Hono<{ Bindings: Env }>();
/** The clock the facts read (the 30 UTC days of `times_at_ceiling`); tests pass their own. */
export type CapacityProposalDeps = { now: () => Date };
const DEFAULT_DEPS: CapacityProposalDeps = { now: () => new Date() };
let deps: CapacityProposalDeps = DEFAULT_DEPS;
/** Tests only; null restores the default. */
export function __setCapacityProposalDeps(d: Partial<CapacityProposalDeps> | null) { deps = d ? { ...DEFAULT_DEPS, ...d } : DEFAULT_DEPS; }
const todayUtc = () => deps.now().toISOString().slice(0, 10);
const say = (c: C, status: number, code: string, message: string) => refuse(c, status as any, { code, message });
const NOTHING = 'Nothing is holding this back that a setting here would change, so Eadwyn has nothing to propose. Nothing was charged.';
const UNAVAILABLE = 'Eadwyn cannot propose right now. Nothing was charged and nothing changed.';


/** A team the caller may edit the engine of: the engine PUT's gates, in its order. */
async function editableTeam(c: C): Promise<{ user: User; s: Scope } | { refused: Response }> {
  if (!agentEngineEnabled(c.env)) return { refused: c.json({ error: 'agent_engine_off' }, 404) };
  const user = await requireAuth(c);
  const s = await loadScope(c.env, c.req.param('scope') ?? '', c.req.param('id') ?? '');
  if (!s) return { refused: say(c, 404, 'not_found', 'There is no such team.') };
  if (!(await canRead(c.env, s, user))) return { refused: say(c, 403, 'not_member', 'Only the team can see its agents’ settings.') };
  if (!(await canManage(c.env, s, user))) return { refused: say(c, 403, 'not_manager', 'Only the team’s editors can ask Eadwyn for a capacity proposal.') };
  return { user, s };
}

/** An open request the caller may decide: the approve route's gates. */
async function decidableRecruit(c: C): Promise<{ user: User; r: RecruitRow } | { refused: Response }> {
  if (!teamAgentsEnabled(c.env)) return { refused: c.json({ error: 'team_agents_off' }, 404) };
  const user = await requireAuth(c);
  const r = await recruitByUid(c.env, c.req.param('uid') ?? '');
  const s = r ? await scopeOfAgent(c.env, { scope_kind: r.scope_kind, company_id: r.company_id, project_id: r.project_id } as AgentRow) : null;
  if (!r || !s || !(await canRead(c.env, s, user) || await canManage(c.env, s, user, { agentRoster: true }))) {
    return { refused: say(c, 404, 'not_found', 'There is no such request.') };
  }
  if (!(await canManage(c.env, s, user, { agentRoster: true }))) return { refused: say(c, 403, 'not_manager', 'Only the team’s editors can decide a request for an agent.') };
  if (r.status !== 'open') return { refused: say(c, 409, 'recruit_decided', 'This request was already approved or declined.') };
  return { user, r };
}

async function askTeam(c: C): Promise<Ask | { refused: Response }> {
  const t = await editableTeam(c);
  if ('refused' in t) return t;
  const f = await teamFacts(c.env, t.s, Number(t.user.id), todayUtc());
  if (!Object.keys(teamChoices(f)).length) return { refused: say(c, 409, 'nothing_to_propose', NOTHING) };
  return {
    kind: 'team', userId: Number(t.user.id), record: teamRecord(t.s), facts: f,
    payload: (out) => { const d = teamDraftFrom(out, f); return d ? teamPayload(t.s, f, d) : null; },
  };
}

async function askRecruit(c: C): Promise<Ask | { refused: Response }> {
  const got = await decidableRecruit(c);
  if ('refused' in got) return got;
  const f = await recruitFacts(c.env, got.r);
  if (f.tasks_waiting < 1) return { refused: say(c, 409, 'nothing_to_propose', 'No task waits on this request any more, so Eadwyn has nothing to propose. Nothing was charged.') };
  return {
    kind: 'recruit', userId: Number(got.user.id), record: recruitRecord(got.r.uid), facts: f,
    payload: (out) => { const d = recruitDraftFrom(out, f); return d ? recruitPayload(got.r, f, d) : null; },
  };
}

async function askHq(c: C): Promise<Ask | { refused: Response }> {
  const user = await requireSuperAdmin(c);
  const f = await ceilingFacts(c.env, deps.now());
  if (!f) return { refused: say(c, 503, 'policy_unreadable', 'The AI policy or the teams at its ceiling could not be read. Nothing was charged.') };
  if (!ceilingChoice(f)) return { refused: say(c, 409, 'nothing_to_propose', 'No team ran at the elastic ceiling, or none is offered, so Eadwyn has nothing to propose. Nothing was charged.') };
  return {
    kind: 'ceiling', userId: Number(user.id), record: HQ_RECORD, facts: f,
    payload: (out) => { const d = ceilingDraftFrom(out, f); return d ? ceilingPayload(f, d) : null; },
  };
}

async function quoteFor(c: C, a: Ask) {
  const opts = runOptions(a.userId, a.kind, a.record, a.facts);
  const q = await quoteRun(c.env, opts);
  if (!q.ok) return { opts, q, confirm: null as string | null };
  return { opts, q, confirm: await quoteDigest(a.userId, a.record, a.kind, a.facts, q.model, q.hold_microusd) };
}

function quoteRoute(ask: (c: C) => Promise<Ask | { refused: Response }>) {
  return async (c: C) => {
    try {
      const a = await ask(c);
      if ('refused' in a) return a.refused;
      const got = await quoteFor(c, a);
      if (!got.q.ok) return refuseRun(c, got.q) ?? say(c, 503, 'model_unavailable', UNAVAILABLE);
      return c.json({ quote: { hold_microusd: got.q.hold_microusd, model: got.q.model, confirm_quote: got.confirm } });
    } catch (e) { return mapError(c, e); }
  };
}

function runRoute(ask: (c: C) => Promise<Ask | { refused: Response }>) {
  return async (c: C) => {
    try {
      // An empty body is a run with no confirmation (402 below); a malformed one is 400 invalid_json.
      const b = await readJsonObject<Record<string, unknown>>(c, { allowEmpty: true });
      if (b instanceof Response) return b;
      const a = await ask(c);
      if ('refused' in a) return a.refused;
      const got = await quoteFor(c, a);
      if (!got.q.ok) return refuseRun(c, got.q) ?? say(c, 503, 'model_unavailable', UNAVAILABLE);
      // No run without the quote the person saw: this record, these facts, the model and the hold it named.
      if (typeof b.confirm_quote !== 'string' || b.confirm_quote !== got.confirm) {
        return refuse(c, 402, {
          code: 'quote_required', message: 'Confirm the cost before Eadwyn proposes. Nothing was run.',
          extra: { quote: { hold_microusd: got.q.hold_microusd, model: got.q.model, confirm_quote: got.confirm } },
        });
      }
      // The surface and rail are runOptions' own, restated here so the D552 and D765 guards read them at the call.
      const res = a.kind === 'ceiling'
        ? await run(c.env, { ...got.opts, model: got.q.model, surface: AI_SURFACE.hqAgentPolicies, rail: got.opts.rail })
        : await run(c.env, { ...got.opts, model: got.q.model, surface: AI_SURFACE.teamCapacity, rail: got.opts.rail });
      if (!res.ok) return refuseRun(c, res) ?? say(c, 503, 'model_unavailable', 'Eadwyn could not answer. Nothing was charged and nothing changed.');
      const usageLogId = res.usageLogId ?? null;
      const charged = usageLogId
        ? await c.env.DB.prepare('SELECT charged_microusd FROM ai_usage_logs WHERE id = ? AND user_id = ?').bind(usageLogId, a.userId).first<{ charged_microusd: number | null }>().catch(() => null)
        : null;
      const cost = { usage_log_id: usageLogId, charged_microusd: charged?.charged_microusd == null ? null : Number(charged.charged_microusd) };
      const payload = a.payload(res.output ?? '');
      if (!payload) return c.json({ proposal: null, cost });
      // A new proposal replaces the person's earlier open one on the same record.
      await c.env.DB.prepare(
        `UPDATE ai_rail_proposals SET status = 'withdrawn', updated_at = CURRENT_TIMESTAMP
          WHERE user_id = ? AND rail_page = ? AND rail_option = ? AND record_ref = ? AND status = 'proposed'`,
      ).bind(a.userId, PAGE_OF[a.kind], OPTION_OF[a.kind], a.record).run();
      const proposal = await proposeRail(c.env, {
        userId: a.userId, page: PAGE_OF[a.kind], option: OPTION_OF[a.kind], record: a.record, kind: 'proposal',
        payload, model: res.usage?.model ?? got.q.model, usageLogId,
      });
      return c.json({ proposal, cost });
    } catch (e) { return mapError(c, e); }
  };
}

router.post('/team/:scope/:id/quote', quoteRoute(askTeam));
router.post('/team/:scope/:id/run', runRoute(askTeam));
router.post('/recruits/:uid/quote', quoteRoute(askRecruit));
router.post('/recruits/:uid/run', runRoute(askRecruit));
router.post('/hq/quote', quoteRoute(askHq));
router.post('/hq/run', runRoute(askHq));

// The caller's own open proposals for one team: its capacity proposal and one per open request. Reads only.
router.get('/team/:scope/:id', async (c) => {
  try {
    const t = await editableTeam(c);
    if ('refused' in t) return t.refused;
    const userId = Number(t.user.id);
    const capacity = await listRail(c.env, userId, { page: PAGE_OF.team, option: OPTION_OF.team, record: teamRecord(t.s), status: 'proposed' });
    const recruits = teamAgentsEnabled(c.env)
      ? (await Promise.all((await recruitsOf(c.env, t.s, 'open')).map((r) =>
        listRail(c.env, userId, { page: PAGE_OF.recruit, option: OPTION_OF.recruit, record: recruitRecord(r.uid), status: 'proposed' })))).flat()
      : [];
    return c.json({ capacity, recruits });
  } catch (e) { return mapError(c, e); }
});

router.get('/hq', async (c) => {
  try {
    const user = await requireSuperAdmin(c);
    return c.json({ proposals: await listRail(c.env, Number(user.id), { page: PAGE_OF.ceiling, option: OPTION_OF.ceiling, record: HQ_RECORD, status: 'proposed' }) });
  } catch (e) { return mapError(c, e); }
});

export default router;

export const mount: RouteMount = { path: '/api/capacity-proposals', router: router };
