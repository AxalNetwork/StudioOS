/**
 * D4535 part 2 (#4535): the facts `validateWorkflow` checks a definition
 * against, read from D1 for one company the caller is already authorized for.
 *
 * READS ONLY. Nothing here writes, pins, grants, plans, admits or runs. It
 * builds the `ValidationContext` the validator takes (D4535 §4, "the context
 * is facts, not reads") through the gates that already exist, each called,
 * never copied:
 *   - a skill: `skillByUid`; the caller's read gate is the `readable` callback
 *     the route passes (team_skills.ts's rule); a version's suspension is
 *     `skillRunRefusal`, the run gate's own rule;
 *   - an agent: the one live agent of a role in the company
 *     (`idx_team_agents_live_role` allows one), its pins from
 *     `agent_skill_links`, and its tools from `grantsOf(tool_grants_json)`
 *     through `missingTools`, narrowed by `requireCapability` (D8070), as
 *     `attachCheck` does.
 *
 * Only company-scoped agents are read: the run scope here is a company, never
 * a project (a project run waits for the run slice). Every query binds the
 * company id the route resolved from the caller's own links.
 *
 * QUALIFIED (#4535 part 5, D4535 §8 on #4533's release evidence): a version
 * is qualified only when its own row carries D4533's manifest 1 for that exact
 * version, with a second Super Admin's approval and the pass bar met over a
 * non-empty suite (`qualificationOf`). Anything else (no manifest, a manifest
 * that does not parse or names another version, no approval, below the bar)
 * is unqualified, and the validator refuses the pin (`version_unqualified`).
 * A company version has no manifest (D4533 §5: no HQ gate applies to it), so
 * it is unqualified here.
 *
 * INPUT CONTRACT (#4535 part 6): an HQ skill in the first-ten matrix
 * (`FIRST_TEN`, #4667) carries its declared needs, each with whether a built
 * reader gives that kind of evidence. The matrix is static: no reader is asked
 * and `preflight` is never called. Every other skill, a company's skill with
 * the same slug included, carries null and is reported as not checked.
 *
 * `content_hash` is null: a plan, which needs it, is not made
 * here.
 */
import type { Env } from '../../types';
import type { AgentFact, InputNeed, QualificationGap, SkillFact, SkillVersionFact, ValidationContext, WorkflowDefinition } from './skillWorkflow';
import { meetsBar, parseEvidence } from './skillLifecycle';
import { FIRST_TEN, satisfies } from './skillInputs';
import { grantsOf } from './agentTools';
import { READERS } from './reads';
import { missingTools } from './skills';
import { skillByUid, versionRoles, versionTools, type SkillRow } from './skillLinks';
import { skillRunRefusal } from './skillModeration';
import { requireCapability, toolCapability } from '../agentCapabilities';
import { effectiveBook } from './teams';

type VersionRow = { version: number; roles_json: string; allowed_tools_json: string; output_kind: string; evidence_json: string | null };

const HEX64 = /^[0-9a-f]{64}$/;
const count = (n: unknown): number | null => (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null);

/**
 * #4535 part 5: whether version `version` was released on qualified evidence, read from its own
 * `agent_skill_versions.evidence_json` (D4533 manifest 1). Fail-closed: every field it relies on is checked for
 * its kind, and anything missing or malformed is a gap, never a pass.
 */
export function qualificationOf(evidenceJson: string | null | undefined, version: number): { qualified: boolean; gap: QualificationGap | null } {
  const m = parseEvidence(evidenceJson) as (ReturnType<typeof parseEvidence> & {
    manifest?: unknown; version?: unknown; bar?: { pass?: unknown; total?: unknown } | null; review?: { review_id?: unknown; reviewer_id?: unknown; requested_by?: unknown } | null;
    results?: unknown;
  }) | null;
  if (!m) return { qualified: false, gap: 'no_manifest' };
  if (m.manifest !== 1 || m.version !== version || !HEX64.test(String(m.evidence_hash))) return { qualified: false, gap: 'manifest_mismatch' };
  const r = m.review;
  // The approval is a second Super Admin's: a review row, decided by someone other than who asked.
  if (!r || count(r.review_id) == null || count(r.reviewer_id) == null || r.reviewer_id === r.requested_by) return { qualified: false, gap: 'no_approval' };
  const pass = count(m.bar?.pass), total = count(m.bar?.total);
  // The bar over the results the manifest itself lists (one per case and required model, each naming its eval
  // result row): a total or a pass count that disagrees with them is not evidence.
  const results = Array.isArray(m.results) ? m.results as Array<{ result?: unknown; result_id?: unknown } | null> : null;
  if (pass == null || total == null || !results || results.length !== total
    || results.some((x) => count(x?.result_id) == null)
    || results.filter((x) => x?.result === 'pass').length !== pass
    || !meetsBar(pass, total)) return { qualified: false, gap: 'below_bar' };
  return { qualified: true, gap: null };
}

/** #4535 part 6: what the skill needs, from the static matrix, or null when it is not one of its skills. */
export function inputContractOf(s: Pick<SkillRow, 'slug' | 'scope'>): InputNeed[] | null {
  const m = s.scope === 'hq' ? FIRST_TEN.find((x) => x.slug === s.slug) : undefined;
  return m ? m.needs.map((n) => ({ ...n, served: typeof READERS[n.read] === 'function' && satisfies(n) })) : null;
}

type AgentRow = { id: number; uid: string; role_key: string; status: 'active' | 'paused' | 'removed'; model_id: string; tool_grants_json: string };

/** Every skill reference in a shape-checked definition: each node's skill and its fallback's. */
export function referencesOf(def: WorkflowDefinition): { skills: string[]; roles: string[] } {
  const skills = new Set<string>(); const roles = new Set<string>();
  for (const n of def.nodes) {
    skills.add(n.skill_uid); roles.add(n.role_key);
    if (n.failure.on_failure === 'fallback') { skills.add(n.failure.fallback.skill_uid); roles.add(n.failure.fallback.role_key); }
  }
  return { skills: [...skills].sort(), roles: [...roles].sort() };
}

const OUTPUT_KINDS = new Set(['draft', 'record_change', 'brief']);

/**
 * The context for `def` run in company `companyId`. `readable(s)` is the
 * caller's read gate on a skill; a skill it refuses is left out, so the
 * validator answers `skill_not_found`, exactly as for a skill that does not
 * exist or is another company's.
 */
export async function workflowContext(env: Env, companyId: number, def: WorkflowDefinition, readable: (s: SkillRow) => Promise<boolean>): Promise<ValidationContext> {
  const refs = referencesOf(def);
  const skills: Record<string, SkillFact> = {};
  const allTools = new Set<string>();
  for (const uid of refs.skills) {
    const s = await skillByUid(env, uid);
    if (!s) continue;
    const rows = ((await env.DB.prepare(
      'SELECT version, roles_json, allowed_tools_json, output_kind, evidence_json FROM agent_skill_versions WHERE skill_id = ? ORDER BY version',
    ).bind(s.id).all<VersionRow>()).results ?? []);
    const versions: SkillVersionFact[] = [];
    for (const v of rows) {
      const tools = versionTools(v);
      tools.forEach((t) => allTools.add(t));
      versions.push({
        version: Number(v.version), published: true, suspended: !!(await skillRunRefusal(env, s.id, Number(v.version))),
        roles: versionRoles(v), tools,
        output_kind: (OUTPUT_KINDS.has(v.output_kind) ? v.output_kind : 'record_change') as SkillVersionFact['output_kind'],
        content_hash: null,
        ...(({ qualified, gap }) => ({ qualified, qualification_gap: gap }))(qualificationOf(v.evidence_json, Number(v.version))),
      });
    }
    skills[uid] = { uid: s.uid, slug: s.slug, scope: s.scope, company_id: s.company_id, status: s.status, readable: await readable(s), versions, input_contract: inputContractOf(s) };
  }

  const agents: Record<string, AgentFact> = {};
  for (const role of refs.roles) {
    const a = await env.DB.prepare(
      `SELECT id, uid, role_key, status, model_id, tool_grants_json FROM team_agents
        WHERE scope_kind = 'company' AND company_id = ? AND role_key = ? AND status <> 'removed'`,
    ).bind(companyId, role).first<AgentRow>();
    if (!a) continue;
    const links = ((await env.DB.prepare(
      'SELECT s.uid AS uid, l.version AS version FROM agent_skill_links l JOIN agent_skills s ON s.id = l.skill_id WHERE l.agent_id = ?',
    ).bind(a.id).all<{ uid: string; version: number }>()).results ?? []);
    const held = grantsOf(a.tool_grants_json);
    const grants: string[] = [];
    for (const tool of [...allTools].sort()) {
      if (missingTools([tool], held).length) continue;
      if (!(await requireCapability(env, { id: a.id }, toolCapability(tool))).ok) continue;
      grants.push(tool);
    }
    // #4535 part 6: the reads a run of this agent may carry, from the same book the run itself uses.
    const { reads } = (await effectiveBook(env, { kind: 'company', id: companyId, uid: '', name: '' }, a.role_key)).rules;
    agents[role] = {
      uid: a.uid, role_key: a.role_key, company_id: companyId, status: a.status, grants, reads: Array.isArray(reads) ? reads : [],
      pins: Object.fromEntries(links.map((l) => [l.uid, Number(l.version)])), model: a.model_id ?? null,
    };
  }
  return { scope: { company_id: companyId, project_id: null }, skills, agents };
}
