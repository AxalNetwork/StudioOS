/**
 * D8768 part 4 (#8768) — "Your 3 agents · 1 attached · 1 can attach · 1 blocked" on every directory card (TMS01).
 *
 * The skill page's line (`GET /skills/:uid/assignable`) judges one skill for every agent the caller manages with
 * `eligibilityOf`, and each judgement asks D1 for the version, the agent's company, the skill's suspensions and the
 * capability policy and grants. Over a directory that is skills × agents × several reads. Here the same facts are
 * read once for the whole directory, in a fixed number of D1 requests whatever the count:
 *
 *   1. the links between these agents and these skills (what each agent has pinned)
 *   2. the skills' published versions
 *   3. their suspension rows (`action = 'suspend'`)
 *   4. the capability policy, 5. the company of each project-scoped agent, and
 *   6. once HQ enforces capabilities, or when an agent was deployed from the registry (D8913), the live capability grants
 *
 * and `eligibilityOf` (the one rule) runs on every pair against those rows (`GateReads`), so a card can never say
 * something the skill page or a picker would not. A row these reads do not hold is judged by the rule as missing
 * (`unreadable`), never guessed eligible. Reads only.
 */
import type { Env } from '../../types';
import type { AgentRow } from './teams';
import type { GateReads, SkillRow, VersionRow } from './skillLinks';
import { countEligibility, eligibilityOf, isUnpublished, type EligibilityCounts, type EligibilityState } from './skillEligibility';
import { suspendedAt, type SuspendRow } from './skillModeration';
import { readCapabilityPolicy, requireCapability } from '../agentCapabilities';

type BatchAgent = Pick<AgentRow, 'id' | 'scope_kind' | 'company_id' | 'project_id' | 'role_key' | 'tool_grants_json'> & { persona_key?: string | null; registry_name?: string | null };
type BatchSkill = SkillRow;

const all = async <T>(env: Env, sql: string, ...binds: unknown[]) => ((await env.DB.prepare(sql).bind(...binds).all<T>()).results ?? []) as T[];

/** The gate's reads answered from rows read once for `agents` and `skills`; `pinned` is agent id → skill id → version. */
export async function batchedGateReads(env: Env, agents: readonly BatchAgent[], skills: readonly BatchSkill[]):
  Promise<{ reads: GateReads; pinned: Map<number, Map<number, number>> }> {
  const agentIds = JSON.stringify(agents.map((a) => a.id));
  const skillIds = JSON.stringify(skills.map((s) => s.id));
  const pins = JSON.stringify(skills.filter((s) => !isUnpublished(s)).map((s) => `${s.id}:${s.current_version}`));
  const projectIds = JSON.stringify([...new Set(agents.filter((a) => a.scope_kind !== 'company' && a.project_id != null).map((a) => a.project_id))]);

  const [links, versions, suspensions, policy, projects] = await Promise.all([
    all<{ agent_id: number; skill_id: number; version: number }>(env,
      `SELECT agent_id, skill_id, version FROM agent_skill_links
        WHERE agent_id IN (SELECT value FROM json_each(?)) AND skill_id IN (SELECT value FROM json_each(?))`, agentIds, skillIds),
    all<VersionRow>(env, `SELECT * FROM agent_skill_versions WHERE skill_id || ':' || version IN (SELECT value FROM json_each(?))`, pins),
    all<SuspendRow>(env,
      `SELECT skill_id, version, cleared_at, cleared_how FROM agent_skill_moderation
        WHERE action = 'suspend' AND skill_id IN (SELECT value FROM json_each(?))`, skillIds),
    readCapabilityPolicy(env),
    all<{ id: number; company_id: number | null }>(env, `SELECT id, company_id FROM projects WHERE id IN (SELECT value FROM json_each(?))`, projectIds),
  ]);
  // The grants matter only once HQ enforces capabilities, or for a copy deployed from the registry, as in `requireCapability`.
  const deployed = new Set(agents.filter((a) => a.registry_name != null).map((a) => a.id));
  const grants = policy?.enforced || deployed.size ? await all<{ agent_id: number; capability: string }>(env,
    `SELECT agent_id, capability FROM agent_capabilities WHERE revoked_at IS NULL AND agent_id IN (SELECT value FROM json_each(?))`, agentIds) : [];

  const pinned = new Map<number, Map<number, number>>();
  for (const l of links) {
    const m = pinned.get(l.agent_id) ?? new Map<number, number>();
    m.set(l.skill_id, Number(l.version));
    pinned.set(l.agent_id, m);
  }
  const version = new Map(versions.map((v) => [`${v.skill_id}:${v.version}`, v]));
  const projectCompany = new Map(projects.map((p) => [p.id, p.company_id ?? null]));
  const held = new Set(grants.map((g) => `${g.agent_id}|${g.capability}`));
  const pre = { policy, held: (agentId: number, capability: string) => held.has(`${agentId}|${capability}`), deployed: (agentId: number) => deployed.has(agentId) };

  const reads: GateReads = {
    // Only the current versions are read; the gate never asks for another one here (a pin is judged `attached` first).
    version: async (skillId, v) => version.get(`${skillId}:${v}`) ?? null,
    companyOf: async (a) => (a.scope_kind === 'company' ? a.company_id : projectCompany.get(a.project_id as number) ?? null),
    runRefusal: async (skillId, v) => suspendedAt(suspensions, skillId, v),
    capability: (agent, name) => requireCapability(env, agent, name, pre),
  };
  return { reads, pinned };
}

export type YoursCounts = EligibilityCounts;

/**
 * Per skill uid, the counts of the agents the caller manages (`countEligibility` over agents: `listed` is how many
 * were judged). A company skill counts only its own company's agents, as `/skills/:uid/assignable` lists them.
 */
export async function yoursBySkill(env: Env, agents: readonly BatchAgent[], skills: readonly BatchSkill[], category: ReadonlyMap<string, string>):
  Promise<Record<string, YoursCounts>> {
  const { reads, pinned } = await batchedGateReads(env, agents, skills);
  const out: Record<string, YoursCounts> = {};
  for (const s of skills) {
    const states: EligibilityState[] = [];
    for (const a of agents) {
      if (s.scope === 'company' && s.company_id !== await reads.companyOf(a)) continue;
      const e = await eligibilityOf(env, a, s, { pinned: pinned.get(a.id)?.get(s.id) ?? null, category, reads });
      states.push(e.state);
    }
    out[s.uid] = countEligibility(states);
  }
  return out;
}
