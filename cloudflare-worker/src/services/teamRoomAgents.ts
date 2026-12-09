/**
 * #9283 (D9283 part 1): whether a team room's agent can take a request now, per action, answered without starting
 * anything. A room mention (#9283) asks this before it starts a run, so a paused, capped or engine-off agent answers
 * truthfully and starts no run (#9198's `available: false`), and the reply can say which step stopped it.
 *
 * The steps, in the order admission reads them (`agents/engine.ts` `admissionCheck`), each true or false, and null
 * once an earlier step failed:
 *   listed      the agent is on this team: its exact scope, not removed.
 *   available   the platform and this team are not paused, and the agent is active (not paused for any reason).
 *   permitted   the agent holds the capability of the action's module (D8070), when an action is named.
 *   configured  every read its rule book grants has a reader, so a run would not end `read_unavailable`.
 *   running     whether the agent is already at work. Ready means a lane is free (D7074); this step is true when
 *               none is, and `ready` is then false.
 *
 * It only reads: no run, hold, task, quote or pause is written (`agentQuote`/`check()` can pause an agent, so they
 * are not used). The owner's open questions on #9283 (Q1–Q5: the approver, room reads, the path, the link record, the
 * Research agent) are not answered here; this is what any of their answers asks first.
 */
import type { Env } from '../types';
import { engineRefusal, laneLimitIn, scopeSettings } from '../agents/engine';
import type { ScopeRef } from '../agents/runtime';
import { moduleCapability, requireCapability } from './agentCapabilities';
import { effectiveBook, scopeOfAgent, type AgentRow } from './agents/teams';
import { READERS } from './agents/reads';

export const READINESS_STEPS = ['listed', 'available', 'permitted', 'configured', 'running'] as const;
export type ReadinessStep = (typeof READINESS_STEPS)[number];

export type Readiness = {
  ready: boolean;
  agent: { uid: string; name: string } | null;
  steps: Record<ReadinessStep, boolean | null>;
  /** The step that stopped it, with the refusal's own code and sentence; null when ready. */
  stopped: { step: ReadinessStep; code: string; message: string } | null;
};

const name = (a: Pick<AgentRow, 'first_name' | 'last_name' | 'role_key'>) =>
  [a.first_name, a.last_name].filter(Boolean).join(' ') || a.role_key || 'Agent';

function result(agent: Readiness['agent'], passed: ReadinessStep[], stop: Readiness['stopped']): Readiness {
  const steps = Object.fromEntries(READINESS_STEPS.map((s) => [s, null])) as Record<ReadinessStep, boolean | null>;
  for (const s of passed) steps[s] = s === 'running' ? false : true;
  if (stop) steps[stop.step] = stop.step === 'running';
  return { ready: !stop, agent, steps, stopped: stop };
}

/**
 * The readiness of the agent `agentUid` on scope `s` for one action (`module`, a catalogue module key, or null for
 * "any request"). `by` is the person asking: the engine's canary admits only an admin's own start.
 */
export async function agentReadiness(env: Env, s: ScopeRef, agentUid: string, o: { module?: string | null; by?: number | null } = {}): Promise<Readiness> {
  const a = await env.DB.prepare('SELECT * FROM team_agents WHERE uid = ?').bind(agentUid).first<AgentRow>();
  const onTeam = !!a && a.status !== 'removed' && a.scope_kind === s.kind
    && (s.kind === 'company' ? Number(a.company_id) === s.id : Number(a.project_id) === s.id);
  if (!onTeam) return result(null, [], { step: 'listed', code: 'agent_not_on_team', message: 'That agent is not on this team.' });
  const agent = { uid: a!.uid, name: name(a!) };
  const passed: ReadinessStep[] = ['listed'];

  const engine = await engineRefusal(env, o.by ?? null, s);
  if (engine) return result(agent, passed, { step: 'available', code: engine.code, message: engine.message });
  if ((await scopeSettings(env, s)).engine_paused) {
    return result(agent, passed, { step: 'available', code: 'scope_paused', message: 'Agents are paused on this team. An editor can resume them.' });
  }
  if (a!.status !== 'active') {
    return result(agent, passed, { step: 'available', code: a!.paused_reason ? `agent_paused:${a!.paused_reason}` : 'agent_paused', message: 'That agent is paused. Resume it first.' });
  }
  passed.push('available');

  if (o.module) {
    const capable = await requireCapability(env, a!, moduleCapability(o.module));
    if (!capable.ok) return result(agent, passed, { step: 'permitted', code: capable.code, message: capable.message });
  }
  passed.push('permitted');

  const scope = await scopeOfAgent(env, a!);
  if (!scope) return result(agent, passed, { step: 'configured', code: 'scope_unreadable', message: 'This team could not be read. Nothing was started.' });
  const { rules } = await effectiveBook(env, scope, a!.role_key);
  const missing = rules.reads.find((k) => typeof READERS[k] !== 'function');
  if (missing) return result(agent, passed, { step: 'configured', code: 'read_unavailable', message: `The read ${missing} is not available yet.` });
  passed.push('configured');

  const live = await env.DB.prepare("SELECT COUNT(*) AS n FROM agent_task_runs WHERE agent_id = ? AND status IN ('admitted', 'running')")
    .bind(a!.id).first<{ n: number }>();
  if (Number(live?.n ?? 0) >= await laneLimitIn(env, s)) {
    return result(agent, passed, { step: 'running', code: 'agent_busy', message: 'This agent is already working on a task.' });
  }
  passed.push('running');
  return result(agent, passed, null);
}
