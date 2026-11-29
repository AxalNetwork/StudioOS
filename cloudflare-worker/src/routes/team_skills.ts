/**
 * D1612 (#3951, part A of #3945) — the agent skill library. Mounted at
 * `/api/teams`, beside `team_agents.ts`, behind the same
 * `TEAM_AGENTS_ENABLED` switch (404 `team_agents_off`).
 *
 *   GET  /skills?company=<uid>&role=&category=&q=&sort=popular|new|az
 *        the library: the roles with their skill and agent counts, "From
 *        Axal", and the company's own skills when `company` is the caller's
 *   GET  /skills/:uid                    one skill: its SKILL.md, versions and the agents using it
 *   POST /skills                         a new draft { scope, company?, ...fields } or { scope, company?, skill_md }
 *   PATCH /skills/:uid                   edit the draft, or retire it. D5325: `expected_draft_hash` (the card's
 *                                        `draft_hash`) is checked: stale → 409 `draft_conflict` { draft_hash, draft,
 *                                        updated_at, updated_by }, nothing written; malformed → 400 `draft_hash_invalid`;
 *                                        absent → unchecked, as before. The write is guarded inside its batch either way.
 *   D5325: every card (list, detail and write replies) carries `readiness` (SK-13, `services/agents/skillReadiness.ts`),
 *        `draft_hash` (a writer's; null for a reader) and `run_cost: null` (Not recorded until #4536)
 *   POST /skills/:uid/publish            a new immutable version (`services/agents/skillPublish.ts`); an HQ
 *                                        skill needs a second Super Admin's approval and its golden cases
 *                                        at 9 of 10 (D4160: 409 `needs_approval`, `golden_cases_failing`) on every
 *                                        required model (D4533: 409 `evaluation_incomplete`); a refusal carries
 *                                        the release decision as `freshness`, and so does the reply
 *                                        `{ skill, freshness }` (null for a company skill). D4533 (B1): the body may
 *                                        carry `release_note` (text, up to 2000 characters; 400
 *                                        `release_note_invalid` | `release_note_too_long`), kept on the version row;
 *                                        GET /skills/:uid answers it as `versions[].release_note` (null: none written)
 *
 * D4121 (#4121): what an agent's runs cost, skill by skill (a run carries one skill, #3954).
 *   GET  /agents/:uid/cost-estimate?add=&remove=   the agent with skills added or removed:
 *        { tokens_per_run, est_usd_per_run (the dearest run), cheapest, baseline, runs, monthly_at_cap, delta, hint, basis (D8769) },
 *        or { available: false }
 *   GET  /:scope/:id/cost-estimate?model=&role=&persona=&skills=&cap_microusd=   an agent not yet added (AG3)
 *
 * A2 (#3956): an agent's skills, assigning a skill, the radar, coverage.
 *   GET  /agents/:uid/skills             { can_manage, skills, radar: { axes } | null, values: null }
 *   PUT  /agents/:uid/skills             { skills: [{ uid, version? }] }: set the whole list, gated; the same shape
 *   GET  /agents/:uid/skills/available   D8768: every published skill the agent's company can read, each with
 *                                        `eligibility { state, code, tool, fit }` (`services/agents/skillEligibility.ts`),
 *                                        natural fit first; `counts` and per-area `areas` (drafts as a count only)
 *   GET  /:scope/:id/skills/eligible?role=&persona=   D8768: the same answer for an agent not yet added (the wizard):
 *                                        its tools judged against the sponsor's approvable read tools, each skill's
 *                                        `tools_to_grant` (what step 3 will ask for)
 *   GET  /skills/:uid/agents             the agents using a skill that the caller can see, with their scope
 *   GET  /skills/yours?company=<uid>     D8768 part 4: per published skill, the counts of the agents the caller manages
 *                                        (`/assignable`'s agents and rule, batched: `skillEligibilityBatch.ts`)
 *   GET  /skills/:uid/assignable         every agent the caller can manage (D8768: any role; fit only sorts): assigned,
 *                                        blocked, `eligibility`, skill_count; and `counts`
 *   POST /skills/:uid/assign             { agent_uids }: pins the current version; partial, { added, refused }
 *   GET  /:scope/:id/coverage            per axis, the team's people's highest level and its agents'
 *
 * D4538 part 2 (#4538): company extensions, forks with provenance (decisions/D4538.md, D4538-p2.md).
 *   POST /skills/:uid/extend             :uid an HQ skill; { company, reason, version?, name? }: a new company DRAFT
 *                                        copied from that exact published HQ version, recording `based_on` and the
 *                                        reason. The HQ skill is only read. 201 { skill, base }. Refusals: 404
 *                                        `not_found` (skill or company), 422 `base_not_hq`, 403 `not_editor`, 400
 *                                        `fork_reason_invalid` | `version_invalid`, 422 `version_not_published`, 409
 *                                        `base_retired` | `base_suspended` | `slug_taken`, and `checkDraft`'s codes.
 *   POST /skills/:uid/rebase             D4538 part 5 (#5965): explicit per-conflict choices write a draft on a newer
 *                                        Axal version; published history and pins stay unchanged. See D4538-p5.
 *   GET  /skills/:uid/base               a company skill's lineage: null for a standalone skill; else the exact base
 *                                        version's parts, the HQ skill's current version, `base_update_available`
 *                                        (a newer published HQ version, never applied), and a per-field three-way
 *                                        comparison (old base, new base, the company's latest) naming conflicts.
 *                                        `versions[]` is `{ version, based_on_version, published_at, by_name }` (D8826).
 *   PATCH /skills/:uid on an extension   its tools stay within its base version's (422 `tool_not_in_base`).
 *   Every card carries `based_on: { skill_uid, version } | null`.
 *
 * D4538 part 6 (#5967): task-to-skill discovery for an agent the caller manages (SKILL_DISCOVERY_CONTRACT.md).
 *   POST /skills/discover                { task, output_kind?, agent_uid, taxonomy_focus?, workflow_context: null, limit? }:
 *                                        `services/agents/skillDiscovery.ts`'s answer, `recommend` | `ambiguous` |
 *                                        `no_suitable_skill`, all 200. The agent's role, company and tool grants come
 *                                        from its row. 404 `not_found` unless the caller can manage the agent; 400
 *                                        `body_invalid`, `field_not_accepted` { field } (a role, tools or a record),
 *                                        `agent_uid_invalid`, `workflow_context_invalid` (until #4535), `task_invalid`,
 *                                        `output_kind_invalid`, `taxonomy_focus_invalid`, `limit_invalid`; 409
 *                                        `agent_removed`. Reads only: no link, pin or event is written. D4538 part 8 (#5968): the
 *                                        answer carries #4667's input gate (`input_unavailable`), the run path's
 *                                        (`not_runnable`), each candidate's `inputs`, and its quality and run
 *                                        evidence (`services/agents/skillDiscoveryEvidence.ts`), this company's runs only.
 *
 * GATES.
 *  - Read: an HQ skill is readable by every member; a company skill only by
 *    that company's members (`user_company_links`) and HQ's admins. A draft
 *    is seen only by those who may write it.
 *  - Write: an HQ skill by a Super Admin only; a company skill by that
 *    company's editors only (`canEditAsMember`): HQ's admins moderate a
 *    company's skill (D4161, `admin_company_skills.ts`) and never write it.
 *  - Publish clears HQ's open flag or suspension on a company skill: the new
 *    version starts clean, and the versions a suspension covered stay off at
 *    the run gate (`services/agents/skillModeration.ts`).
 *  - An agent's skills: changed only by those who manage the agent's company
 *    or project (`services/agents/teams.ts`'s `canManage`, called, never copied).
 *  - Attach (`services/agents/skillLinks.ts`'s `attachCheck`): readable from
 *    the agent's company (404 `not_found`), a published version (422
 *    `version_not_published`), not retired (409 `skill_retired`; one already
 *    pinned stays), not suspended by HQ (409 `skill_suspended`, D4161), and its tools in
 *    the agent's `tool_grants_json` (422 `tool_not_approved`, `{ tool }`). D8768: no role gate; the roles a
 *    version was written for are natural fit, a recommendation (D4116).
 *  - D8768: every card carries `job` (the description without a routing clause or planning text, `customerJob`) and
 *    `inputs` (D4667's required inputs, null when not recorded). `GET /skills` adds `areas`: per taxonomy area, how
 *    many are listed, published, Axal's and the company's drafts (counted, never named, for a reader) and unreadable.
 *    `GET /skills/:uid` adds `attach_refusal` (why it cannot be attached at all) and `alternative`, a published skill
 *    in the same area, for a draft or a retired skill.
 *    Changing an agent's skills is 403 `not_manager` for anyone else.
 *
 * A person is `{ uid, name }`, never an email. Nothing here runs a model.
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env, User } from '../types';
import { requireAuth, isSuperAdmin } from '../auth';
import { refuse } from '../util/refusal';
import { activeCompanyFor } from '../middleware/activeCompany';
import { canEditAsMember } from '../services/companyAccess';
import { skillRunRefusal } from '../services/agents/skillModeration';
import { isAdmin, newUid } from './_t13t14t15_helpers';
import { ROLES, roleOf } from '../services/agents/catalogue';
import { personaOf } from '../services/agents/personas';
import { RADAR_AXES } from '../services/skillsTaxonomySchema';
import {
  OUTPUT_LABELS, SKILL_MESSAGES, checkDraft, parseSkillMd,
  type OutputKind, type SkillDraft, type Tag,
} from '../services/agents/skills';
import { teamAgentsEnabled } from './team_agents';
import { publishDraft, releaseNoteOf } from '../services/agents/skillPublish';
import { draftHash } from '../services/agents/skillLifecycle';
import { readinessOfSkills, type Readiness } from '../services/agents/skillReadiness';
import { grantsOf } from '../services/agents/agentTools';
import { agentByUid, canManage, canRead, effectiveBook, loadScope, scopeCols, scopeOfAgent, type AgentRow, type Scope } from '../services/agents/teams';
import { moduleOf } from '../services/agents/catalogue';
import { systemPrompt } from '../services/agents/agentRun';
import { RUN_COST_CONFIG, deltaOf, estimate, pinTokens, skillRunChangeMicro, specialistHint, type Estimate, type Pin } from '../services/agents/runCost';
import { modelRefusal } from '../services/aiRouter';
import { logAdminAction } from '../services/adminAudit';
import {
  ATTACH_STATUS, agentCompanyId, agentValues, attachCheck, axesOf, checkSkillList, linkStatement, linksOf, logSkillsChanged, peopleAxes, skillsChange, teamUserIds, toolLabel, versionTags,
  type AttachCode, type Blocked,
} from '../services/agents/skillLinks';
import { checkDiscoveryRequest, discoverSkills, type DiscoverySkill } from '../services/agents/skillDiscovery';
import { withDiscoveryEvidence, type EvidenceRow } from '../services/agents/skillDiscoveryEvidence';
import {
  areaEligibility, axesOfTags, byEligibility, countEligibility, customerJob, eligibilityOf, isUnpublished, pickAlternative, skillInputsOf,
  sponsorToolPool, toolsToGrant, type AltCandidate, type EligibilityState,
} from '../services/agents/skillEligibility';
import { yoursBySkill } from '../services/agents/skillEligibilityBatch';

type C = Context<{ Bindings: Env }>;
type SkillRow = {
  id: number; uid: string; scope: 'hq' | 'company'; company_id: number | null; slug: string; name: string; purpose: string;
  steps_json: string; allowed_tools_json: string; output_kind: OutputKind; status: 'draft' | 'published' | 'retired';
  current_version: number; created_by: number; updated_by: number | null; created_at: string; updated_at: string;
  required_models_json?: string | null;
  /** D4538 part 2: an extension's lineage; null (or absent before migration 202611130253) on a standalone skill. */
  based_on_skill_uid?: string | null; based_on_version?: number | null; fork_reason?: string | null;
};
type VersionRow = {
  skill_id: number; version: number; skill_md: string; name: string; purpose: string; steps_json: string;
  allowed_tools_json: string; output_kind: OutputKind; taxonomy_json: string; roles_json: string; published_at: string; published_by: number;
};

const router = new Hono<{ Bindings: Env }>();

router.use('*', async (c, next) => {
  if (!teamAgentsEnabled(c.env)) return c.json({ error: 'team_agents_off' }, 404);
  await next();
});

const say = (c: C, status: number, code: string, message: string, extra?: Record<string, unknown>) => refuse(c, status, { code, message, extra });
const noSkill = (c: C) => say(c, 404, 'not_found', 'There is no such skill.');
const parse = <T>(json: string | null | undefined, fallback: T): T => { try { const v = JSON.parse(json ?? ''); return v ?? fallback; } catch { return fallback; } };
const all = async <T>(env: Env, sql: string, ...binds: unknown[]) => ((await env.DB.prepare(sql).bind(...binds).all<T>()).results ?? []) as T[];

// ── Reference data ──────────────────────────────────────────────────────────

type Taxonomy = { slugs: Set<string>; category: Map<string, string>; label: Map<string, string> };
async function taxonomy(env: Env): Promise<Taxonomy> {
  const rows = await all<{ slug: string; category_slug: string; label: string }>(env, 'SELECT slug, category_slug, label FROM skills WHERE is_active = 1');
  return { slugs: new Set(rows.map((r) => r.slug)), category: new Map(rows.map((r) => [r.slug, r.category_slug])), label: new Map(rows.map((r) => [r.slug, r.label])) };
}
const ROLE_KEYS = new Set(ROLES.map((r) => r.key));

async function companyByUid(env: Env, uid: string | undefined) {
  if (!uid) return null;
  return env.DB.prepare('SELECT id, uid, company_name, archived_at FROM company_profiles WHERE uid = ?').bind(uid)
    .first<{ id: number; uid: string; company_name: string; archived_at: string | null }>();
}
async function isMember(env: Env, companyId: number, user: User): Promise<boolean> {
  if (isAdmin(user)) return true;
  return !!(await env.DB.prepare('SELECT 1 AS ok FROM user_company_links WHERE company_id = ? AND user_id = ?').bind(companyId, user.id).first());
}
export async function mayWrite(env: Env, s: Pick<SkillRow, 'scope' | 'company_id'>, user: User): Promise<boolean> {
  if (s.scope === 'hq') return isSuperAdmin(user as any);
  return s.company_id != null && canEditAsMember(env, { id: s.company_id }, user);
}
export async function mayRead(env: Env, s: SkillRow, user: User): Promise<boolean> {
  if (!(s.scope === 'hq' || (s.company_id != null && await isMember(env, s.company_id, user)))) return false;
  return s.current_version > 0 || mayWrite(env, s, user);
}

export async function skillByUid(env: Env, uid: string): Promise<SkillRow | null> {
  if (!/^[a-f0-9]{32}$/.test(uid)) return null;
  return env.DB.prepare('SELECT * FROM agent_skills WHERE uid = ?').bind(uid).first<SkillRow>();
}

// ── Shapes ──────────────────────────────────────────────────────────────────

export type Parts = { name: string; purpose: string; steps: string[]; tools: string[]; output_kind: OutputKind; tags: Tag[]; roles: string[] };

export async function draftParts(env: Env, s: SkillRow): Promise<Parts> {
  const tags = await all<{ taxonomy_skill_slug: string; level: Tag['level'] }>(env, 'SELECT taxonomy_skill_slug, level FROM agent_skill_tags WHERE skill_id = ? ORDER BY rowid', s.id);
  const roles = await all<{ role_key: string }>(env, 'SELECT role_key FROM agent_skill_roles WHERE skill_id = ? ORDER BY rowid', s.id);
  return draftContent(s, tags.map((t) => ({ slug: t.taxonomy_skill_slug, level: t.level })), roles.map((r) => r.role_key));
}

function draftContent(s: SkillRow, tags: Tag[], roles: string[]): Parts {
  return {
    name: s.name, purpose: s.purpose, steps: parse(s.steps_json, []), tools: parse(s.allowed_tools_json, []), output_kind: s.output_kind,
    tags, roles,
  };
}
export const versionParts = (v: VersionRow): Parts => ({
  name: v.name, purpose: v.purpose, steps: parse(v.steps_json, []), tools: parse(v.allowed_tools_json, []), output_kind: v.output_kind,
  tags: parse(v.taxonomy_json, []), roles: parse(v.roles_json, []),
});
export async function versionOf(env: Env, skillId: number, version: number): Promise<VersionRow | null> {
  return env.DB.prepare('SELECT * FROM agent_skill_versions WHERE skill_id = ? AND version = ?').bind(skillId, version).first<VersionRow>();
}

async function usedBy(env: Env, skillId: number): Promise<number> {
  const r = await env.DB.prepare(`SELECT COUNT(*) AS n FROM agent_skill_links l JOIN team_agents a ON a.id = l.agent_id
    WHERE l.skill_id = ? AND a.status <> 'removed'`).bind(skillId).first<{ n: number }>();
  return Number(r?.n ?? 0);
}

function partsDto(p: Parts, tax: Taxonomy) {
  return {
    name: p.name, purpose: p.purpose, steps: p.steps, tools: p.tools, output_kind: p.output_kind, output_label: OUTPUT_LABELS[p.output_kind] ?? null,
    roles: p.roles.map((k) => ({ key: k, label: roleOf(k)?.name ?? k })),
    tags: p.tags.map((t) => ({ slug: t.slug, label: tax.label.get(t.slug) ?? t.slug, category: tax.category.get(t.slug) ?? null, level: t.level })),
  };
}

/**
 * D5325: `readiness` is SK-13's state, decided on the server (`skillReadiness.ts`). `draft_hash` is the version of the
 * draft a writer loaded (`draftHash`, the same value as HQ's `skill.draft_hash`), sent back as `expected_draft_hash`
 * on `PATCH /skills/:uid`; null for a reader. `run_cost` is null: a recorded cost per run is #4536's, and until it
 * exists the screen reads "Not recorded", never 0. `context_tokens` stays the estimate it was (D4121).
 */
type CardExtra = { readiness: Readiness; draft_hash: string | null };

function skillCard(s: SkillRow, tax: Taxonomy, authorName: string, shown: Parts, draft: Parts | null, usedByCount: number, contextTokens: number | null, extra: CardExtra) {
  return {
    uid: s.uid, scope: s.scope, slug: s.slug, status: s.status, version: s.current_version || null,
    author: s.scope === 'hq' ? 'Axal' : authorName,
    ...partsDto(shown, tax),
    // D8768: the job in the customer's words, and what it needs (null: not recorded).
    job: customerJob(shown.purpose),
    inputs: skillInputsOf(s.slug),
    used_by: usedByCount,
    context_tokens: contextTokens,
    updated_at: s.updated_at,
    can_write: draft !== null,
    readiness: extra.readiness,
    draft_hash: draft ? extra.draft_hash : null,
    run_cost: null,
    // D4538 part 2: the HQ skill and exact version an extension was forked from; null for a standalone skill.
    based_on: s.based_on_skill_uid ? { skill_uid: s.based_on_skill_uid, version: s.based_on_version ?? null } : null,
    ...(draft ? { draft: partsDto(draft, tax) } : {}),
  };
}

/** D5325: one skill's readiness, from the same reads as the list's; `unknown` when its golden cases cannot be read. */
async function readinessOfOne(env: Env, s: SkillRow, parts: Parts): Promise<Readiness> {
  const needsCases = s.scope === 'hq' && s.status !== 'retired';
  const caseUids = needsCases
    ? await all<{ uid: string }>(env, 'SELECT uid FROM agent_skill_cases WHERE skill_id = ? AND removed_at IS NULL ORDER BY id', s.id).then((r) => r.map((k) => k.uid)).catch(() => null)
    : [];
  if (!caseUids) return 'unknown';
  return (await readinessOfSkills(env, [{ ...s, parts, case_uids: caseUids }])).get(s.id) ?? 'unknown';
}

/** A library card: readers see the published version; a writer also sees the draft. */
async function cardOf(env: Env, s: SkillRow, user: User, tax: Taxonomy, authorName: string) {
  const writer = await mayWrite(env, s, user);
  const current = s.current_version > 0 ? await versionOf(env, s.id, s.current_version) : null;
  const parts = await draftParts(env, s);
  const draft = writer || !current ? parts : null;
  const tokens = current ? (await pinTokens(env, [{ skill_id: s.id, version: s.current_version }]))?.[0] ?? null : null;
  const extra = { readiness: await readinessOfOne(env, s, parts), draft_hash: writer ? await draftHash(parts) : null };
  return skillCard(s, tax, authorName, current ? versionParts(current) : draft!, writer ? draft : null, await usedBy(env, s.id), tokens, extra);
}

/** Read the scoped catalogue with a fixed number of D1 requests, even for HQ’s full draft library. */
async function libraryCards(env: Env, tax: Taxonomy, company: { id: number; company_name: string } | null, canWriteHq: boolean, canWriteCompany: boolean) {
  const rows = await all<SkillRow & { draft_tags: string; draft_roles: string; case_uids: string; used_by: number }>(env,
    `SELECT s.*,
       (SELECT json_group_array(json_object('slug', t.taxonomy_skill_slug, 'level', t.level))
          FROM (SELECT taxonomy_skill_slug, level FROM agent_skill_tags WHERE skill_id = s.id ORDER BY rowid) t) AS draft_tags,
       (SELECT json_group_array(r.role_key)
          FROM (SELECT role_key FROM agent_skill_roles WHERE skill_id = s.id ORDER BY rowid) r) AS draft_roles,
       (SELECT json_group_array(k.uid)
          FROM (SELECT uid FROM agent_skill_cases WHERE skill_id = s.id AND removed_at IS NULL ORDER BY id) k) AS case_uids,
       (SELECT COUNT(*) FROM agent_skill_links l JOIN team_agents a ON a.id = l.agent_id
          WHERE l.skill_id = s.id AND a.status <> 'removed') AS used_by
       FROM agent_skills s
      WHERE (s.scope = 'hq' AND (? = 1 OR (s.current_version > 0 AND s.status <> 'retired')))
         OR (s.scope = 'company' AND s.company_id = ? AND (? = 1 OR (s.current_version > 0 AND s.status <> 'retired')))
      ORDER BY s.id`, Number(canWriteHq), company?.id ?? -1, Number(canWriteCompany));
  const pins = rows.filter((s) => s.current_version > 0).map((s) => `${s.id}:${s.current_version}`);
  const versions = pins.length ? await all<VersionRow>(env,
    `SELECT v.* FROM agent_skill_versions v WHERE v.skill_id || ':' || v.version IN (SELECT value FROM json_each(?))`,
    JSON.stringify(pins)) : [];
  const byId = new Map(versions.map((v) => [v.skill_id, v]));
  const tokens = await pinTokens(env, versions.map((v) => ({ skill_id: v.skill_id, version: v.version })));
  const tokensById = new Map(versions.map((v, i) => [v.skill_id, tokens?.[i] ?? null]));

  // D5325: every card's readiness in two more reads whatever the count, from each skill's current draft and live cases.
  const parts = new Map(rows.map((s) => [s.id, draftContent(s, parse(s.draft_tags, []), parse(s.draft_roles, []))]));
  const readiness = await readinessOfSkills(env, rows.map((s) => ({ ...s, parts: parts.get(s.id)!, case_uids: parse<string[]>(s.case_uids, []) })));

  const cards: Array<ReturnType<typeof skillCard>> = [];
  for (const s of rows) {
    const writer = s.scope === 'hq' ? canWriteHq : canWriteCompany;
    const current = byId.get(s.id);
    if (!writer && !current) continue;
    const draft = writer ? parts.get(s.id)! : null;
    const extra = { readiness: readiness.get(s.id) ?? 'unknown' as Readiness, draft_hash: draft ? await draftHash(draft) : null };
    cards.push(skillCard(s, tax, company?.company_name ?? '', current ? versionParts(current) : draft!, draft, s.used_by, tokensById.get(s.id) ?? null, extra));
  }
  return cards;
}

/**
 * D8768: the library's facts for counting, drafts included, in one read: each live (not retired) skill of HQ and of
 * `companyId`, its published version's tags (null when that version row is missing: unreadable) and its draft's tags.
 */
type CountRow = { id: number; uid: string; scope: 'hq' | 'company'; status: SkillRow['status']; current_version: number; draft_tags: string; v_version: number | null; v_tags: string | null };
async function countRows(env: Env, companyId: number | null): Promise<CountRow[]> {
  return all<CountRow>(env,
    `SELECT s.id, s.uid, s.scope, s.status, s.current_version, v.version AS v_version, v.taxonomy_json AS v_tags,
       (SELECT json_group_array(json_object('slug', t.taxonomy_skill_slug, 'level', t.level))
          FROM (SELECT taxonomy_skill_slug, level FROM agent_skill_tags WHERE skill_id = s.id ORDER BY rowid) t) AS draft_tags
       FROM agent_skills s LEFT JOIN agent_skill_versions v ON v.skill_id = s.id AND v.version = s.current_version
      WHERE s.status <> 'retired' AND (s.scope = 'hq' OR (s.scope = 'company' AND s.company_id = ?)) ORDER BY s.id`, companyId ?? -1);
}
/** A counted skill's areas: its published version's, else its draft's. */
const countAxes = (r: CountRow, tax: Taxonomy) => axesOfTags(parse<Tag[]>(isUnpublished(r) || r.v_version == null ? r.draft_tags : r.v_tags, []), tax.category);

/** D8768 (TMS01): per area, listed · published · Axal's drafts · the company's drafts · unreadable. Drafts are counted, never named. */
function libraryAreas(rows: CountRow[], tax: Taxonomy) {
  return RADAR_AXES.map((axis) => {
    const here = rows.filter((r) => countAxes(r, tax).includes(axis.slug));
    const drafts = here.filter((r) => isUnpublished(r));
    return {
      area: axis.slug, label: axis.label, listed: here.length,
      published: here.filter((r) => !isUnpublished(r) && r.v_version != null).length,
      drafts_axal: drafts.filter((r) => r.scope === 'hq').length,
      drafts_company: drafts.filter((r) => r.scope === 'company').length,
      unreadable: here.filter((r) => !isUnpublished(r) && r.v_version == null).length,
    };
  });
}

// ── The library ─────────────────────────────────────────────────────────────

/** D8768: what `q` searches: the name, the job, what it needs and what it proposes. */
const searchText = (k: { name: string; purpose: string; job: string | null; output_label: string | null; inputs: Array<{ field: string }> | null }) =>
  [k.name, k.purpose, k.job, k.output_label, ...(k.inputs ?? []).map((i) => i.field)].filter(Boolean).join(' ').toLowerCase();

router.get('/skills', async (c) => {
  const user = await requireAuth(c);
  const tax = await taxonomy(c.env);
  const companyUid = c.req.query('company');
  const company = companyUid ? await companyByUid(c.env, companyUid) : null;
  if (companyUid && (!company || company.archived_at || !(await isMember(c.env, company.id, user)))) return say(c, 404, 'not_found', 'There is no such company.');
  const role = c.req.query('role');
  if (role && !ROLE_KEYS.has(role)) return say(c, 400, 'role_unknown', SKILL_MESSAGES.role_unknown);
  const category = c.req.query('category');
  if (category && !RADAR_AXES.some((a) => a.slug === category)) return say(c, 400, 'category_unknown', 'Choose one of the 8 skill categories.');
  const q = (c.req.query('q') ?? '').trim().toLowerCase().slice(0, 100);
  const sort = c.req.query('sort') ?? 'popular';
  if (!['popular', 'new', 'az'].includes(sort)) return say(c, 400, 'sort_invalid', 'Sort by popular, new or A–Z.');

  const canWriteHq = isSuperAdmin(user as any);
  const canWriteCompany = company ? await canEditAsMember(c.env, company, user) : false;
  const cards = await libraryCards(c.env, tax, company, canWriteHq, canWriteCompany);
  const areas = libraryAreas(await countRows(c.env, company?.id ?? null), tax);
  // The role grid counts every readable skill, before the filters narrow the list.
  const agentCounts = company
    ? await all<{ role_key: string; n: number }>(c.env, `SELECT a.role_key, COUNT(*) AS n FROM team_agents a LEFT JOIN projects p ON p.id = a.project_id
        WHERE a.status <> 'removed' AND (a.company_id = ? OR p.company_id = ?) GROUP BY a.role_key`, company.id, company.id)
    : [];
  const roles = ROLES.map((r) => ({
    key: r.key, label: r.name,
    skills: cards.filter((k) => k.roles.some((x) => x.key === r.key)).length,
    agents: company ? Number(agentCounts.find((a) => a.role_key === r.key)?.n ?? 0) : null,
  }));
  let list = cards.filter((k) => (!role || k.roles.some((x) => x.key === role))
    && (!category || k.tags.some((t) => t.category === category))
    && (!q || searchText(k).includes(q)));
  list = sort === 'az' ? list.sort((a, b) => a.name.localeCompare(b.name))
    : sort === 'new' ? list.sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      : list.sort((a, b) => b.used_by - a.used_by || a.name.localeCompare(b.name));
  return c.json({
    roles,
    hq: list.filter((k) => k.scope === 'hq'),
    company: company ? { uid: company.uid, name: company.company_name, skills: list.filter((k) => k.scope === 'company'), can_write: canWriteCompany } : null,
    can_write_hq: canWriteHq,
    areas,
  });
});

/**
 * D8768 part 4 (TMS01): "Your 3 agents · 1 attached · 1 can attach · 1 blocked" on every directory card. The agents
 * are the ones `GET /skills/:uid/assignable` lists (`candidateAgents` in the active company, then `canManage`); the
 * skills, every one with a published version that the library read shows (HQ's, and `company`'s when the caller is a
 * member). One rule (`eligibilityOf`) on every pair, from rows read once (`skillEligibilityBatch.ts`).
 * → { agents: <how many judged>, skills: { [uid]: counts } }. 503 `eligibility_unreadable` when those rows cannot be
 * read: the cards then say so, and no agent is guessed eligible. Registered before `/skills/:uid`.
 */
router.get('/skills/yours', async (c) => {
  const user = await requireAuth(c);
  const companyUid = c.req.query('company');
  const company = companyUid ? await companyByUid(c.env, companyUid) : null;
  if (companyUid && (!company || company.archived_at || !(await isMember(c.env, company.id, user)))) return say(c, 404, 'not_found', 'There is no such company.');
  try {
    const managed: AgentRow[] = [];
    for (const a of await candidateAgents(c.env, user, await activeCompanyFor(c, user))) {
      const scope = await scopeOfAgent(c.env, a);
      if (scope && await canManage(c.env, scope, user)) managed.push(a);
    }
    const skills = managed.length ? await all<SkillRow>(c.env,
      `SELECT * FROM agent_skills WHERE current_version > 0 AND status <> 'draft'
          AND (scope = 'hq' OR (scope = 'company' AND company_id = ?)) ORDER BY id`, company?.id ?? -1) : [];
    const tax = managed.length ? await taxonomy(c.env) : null;
    const counts = tax ? await yoursBySkill(c.env, managed, skills, tax.category) : {};
    return c.json({ agents: managed.length, skills: counts });
  } catch {
    return say(c, 503, 'eligibility_unreadable', 'Which of your agents can take each skill could not be read. Nothing is shown as attachable.');
  }
});

/**
 * D8768: a published, live skill the caller can read (HQ's, or the skill's own company's) that shares an area with
 * `s`, the same output kind first, then the most used. Null when none does.
 */
async function alternativeFor(env: Env, user: User, s: SkillRow, card: { output_kind: string; tags: Array<{ category: string | null }> }) {
  const axes = [...new Set(card.tags.map((t) => t.category).filter((x): x is string => !!x))];
  if (!axes.length) return null;
  const tax = await taxonomy(env);
  const rows = await all<SkillRow & { v_tags: string; v_name: string; v_output: string; used: number }>(env,
    `SELECT s.*, v.taxonomy_json AS v_tags, v.name AS v_name, v.output_kind AS v_output,
       (SELECT COUNT(*) FROM agent_skill_links l JOIN team_agents a ON a.id = l.agent_id WHERE l.skill_id = s.id AND a.status <> 'removed') AS used
       FROM agent_skills s JOIN agent_skill_versions v ON v.skill_id = s.id AND v.version = s.current_version
      WHERE s.status = 'published' AND s.current_version > 0 AND s.id <> ?
        AND (s.scope = 'hq' OR (s.scope = 'company' AND s.company_id = ?)) ORDER BY s.id`, s.id, s.company_id ?? -1);
  const candidates: AltCandidate[] = [];
  for (const r of rows) {
    if (!(await mayRead(env, r, user))) continue;
    candidates.push({ uid: r.uid, name: r.v_name, output_kind: r.v_output, axes: axesOfTags(parse<Tag[]>(r.v_tags, []), tax.category), used_by: Number(r.used) || 0 });
  }
  const pick = pickAlternative({ uid: s.uid, output_kind: card.output_kind, axes }, candidates);
  return pick ? { uid: pick.uid, name: pick.name } : null;
}

router.get('/skills/:uid', async (c) => {
  const user = await requireAuth(c);
  const s = await skillByUid(c.env, c.req.param('uid'));
  if (!s || !(await mayRead(c.env, s, user))) return noSkill(c);
  const tax = await taxonomy(c.env);
  const company = s.company_id != null ? await c.env.DB.prepare('SELECT uid, company_name FROM company_profiles WHERE id = ?').bind(s.company_id).first<{ uid: string; company_name: string }>() : null;
  const card = await cardOf(c.env, s, user, tax, company?.company_name ?? '');
  const current = s.current_version > 0 ? await versionOf(c.env, s.id, s.current_version) : null;
  const versions = await all<{ version: number; published_at: string; by_uid: string | null; by_name: string | null; release_note: string | null }>(c.env,
    `SELECT v.version, v.published_at, v.release_note, u.uid AS by_uid, u.name AS by_name FROM agent_skill_versions v LEFT JOIN users u ON u.id = v.published_by
      WHERE v.skill_id = ? ORDER BY v.version DESC`, s.id);
  // The agents using it that the caller can see, grouped by company, with projects under each.
  const links = await all<AgentRow & { pinned: number }>(c.env,
    `SELECT a.*, l.version AS pinned FROM agent_skill_links l JOIN team_agents a ON a.id = l.agent_id
      WHERE l.skill_id = ? AND a.status <> 'removed' ORDER BY a.id LIMIT 200`, s.id);
  type Group = { company: { uid: string; name: string } | null; agents: unknown[]; projects: Array<{ id: number; name: string; agents: unknown[] }> };
  const groups = new Map<string, Group>();
  for (const a of links) {
    const scope = await scopeOfAgent(c.env, a);
    if (!scope || !(await canRead(c.env, scope, user))) continue;
    const companyRow = scope.kind === 'company' ? { uid: scope.uid, name: scope.name }
      : scope.company_id != null ? await c.env.DB.prepare('SELECT uid, company_name AS name FROM company_profiles WHERE id = ?').bind(scope.company_id).first<{ uid: string; name: string }>() : null;
    const key = companyRow?.uid ?? '';
    const g = groups.get(key) ?? { company: companyRow ?? null, agents: [], projects: [] };
    const agent = { uid: a.uid, role_key: a.role_key, name: [a.first_name, a.last_name].filter(Boolean).join(' ') || null, version: a.pinned, update_available: a.pinned < s.current_version };
    if (scope.kind === 'company') g.agents.push(agent);
    else {
      let p = g.projects.find((x) => x.id === scope.id);
      if (!p) { p = { id: scope.id, name: scope.name, agents: [] }; g.projects.push(p); }
      p.agents.push(agent);
    }
    groups.set(key, g);
  }
  // D8768 (TMS03): why it cannot be attached at all, and a published skill in its area to take instead.
  const attachRefusal = isUnpublished(s) ? 'version_not_published' : s.status === 'retired' ? 'skill_retired' : null;
  const alternative = attachRefusal ? await alternativeFor(c.env, user, s, card) : null;
  return c.json({
    skill: { ...card, skill_md: current?.skill_md ?? null, attach_refusal: attachRefusal, alternative },
    versions: versions.map((v) => ({ version: v.version, published_at: v.published_at, by: v.by_uid ? { uid: v.by_uid, name: v.by_name } : null, release_note: v.release_note ?? null })),
    agents: [...groups.values()],
  });
});

// ── Writing a skill ─────────────────────────────────────────────────────────

async function readBody(c: C): Promise<Record<string, any> | null> {
  const b = await c.req.json().catch(() => null);
  return b && typeof b === 'object' && !Array.isArray(b) ? b : null;
}

function writeDraftStatements(env: Env, skillId: number, d: SkillDraft) {
  return [
    env.DB.prepare('DELETE FROM agent_skill_tags WHERE skill_id = ?').bind(skillId),
    ...d.tags.map((t) => env.DB.prepare('INSERT INTO agent_skill_tags (skill_id, taxonomy_skill_slug, level) VALUES (?, ?, ?)').bind(skillId, t.slug, t.level)),
    env.DB.prepare('DELETE FROM agent_skill_roles WHERE skill_id = ?').bind(skillId),
    ...d.roles.map((r) => env.DB.prepare('INSERT INTO agent_skill_roles (skill_id, role_key) VALUES (?, ?)').bind(skillId, r)),
  ];
}

/**
 * D4533 (finding F1): a draft save is audited, HQ's as `agent_skill_draft_*` and a company's as
 * `company_skill_draft_*`. The draft is mutable and is not a history; the record is who saved which definition hash,
 * before and after. A save that changes nothing writes no row.
 */
async function auditDraft(env: Env, user: User, s: { uid: string; name: string; scope: 'hq' | 'company'; company_id: number | null }, act: 'created' | 'saved', before: string | null, after: string, extra: Record<string, unknown> = {}) {
  await logAdminAction(env, user.id, user.email, `${s.scope === 'hq' ? 'agent_skill' : 'company_skill'}_draft_${act}`, {
    skill_uid: s.uid, skill_name: s.name, ...(s.scope === 'company' ? { company_id: s.company_id } : {}),
    before: before ? { definition_hash: before } : null, after: { definition_hash: after }, ...extra,
  });
}

/**
 * D5325: the draft as ONE read (its columns, tags and roles in their order), so the version the PATCH checks and the
 * guard its write carries are the same snapshot. The guard is the batch's first statement: when the draft is no
 * longer this snapshot it fails (`json()` of a non-JSON text raises), and D1 rolls the whole batch back. The two
 * statements spell the same `json_array(…)` expression; were they to drift, every checked save would be refused, which
 * `skill_library_v2_backend_5325.test.ts` catches.
 */
type DraftSnapshot = { snapshot: string; parts: Parts; updated_at: string; updated_by: number | null };

async function draftSnapshot(env: Env, skillId: number): Promise<DraftSnapshot | null> {
  const row = await env.DB.prepare(`SELECT json_array(s.name, s.purpose, s.steps_json, s.allowed_tools_json, s.output_kind,
      json((SELECT json_group_array(json_array(t.taxonomy_skill_slug, t.level)) FROM (SELECT taxonomy_skill_slug, level FROM agent_skill_tags WHERE skill_id = s.id ORDER BY rowid) t)),
      json((SELECT json_group_array(r.role_key) FROM (SELECT role_key FROM agent_skill_roles WHERE skill_id = s.id ORDER BY rowid) r))) AS snapshot,
      s.updated_at, s.updated_by FROM agent_skills s WHERE s.id = ?`)
    .bind(skillId).first<{ snapshot: string; updated_at: string; updated_by: number | null }>();
  if (!row) return null;
  const json = <T>(v: unknown, fallback: T): T => (typeof v === 'string' ? parse<T>(v, fallback) : (v as T) ?? fallback);
  const [name, purpose, steps, tools, outputKind, tags, roles] = JSON.parse(row.snapshot) as unknown[];
  return {
    snapshot: row.snapshot, updated_at: row.updated_at, updated_by: row.updated_by,
    parts: {
      name: String(name), purpose: String(purpose), steps: json<string[]>(steps, []), tools: json<string[]>(tools, []), output_kind: outputKind as OutputKind,
      tags: json<Array<[string, Tag['level']]>>(tags, []).map(([slug, level]) => ({ slug, level })), roles: json<string[]>(roles, []),
    },
  };
}

const draftGuard = (env: Env, skillId: number, snapshot: string) =>
  env.DB.prepare(`SELECT CASE WHEN json_array(s.name, s.purpose, s.steps_json, s.allowed_tools_json, s.output_kind,
      json((SELECT json_group_array(json_array(t.taxonomy_skill_slug, t.level)) FROM (SELECT taxonomy_skill_slug, level FROM agent_skill_tags WHERE skill_id = s.id ORDER BY rowid) t)),
      json((SELECT json_group_array(r.role_key) FROM (SELECT role_key FROM agent_skill_roles WHERE skill_id = s.id ORDER BY rowid) r))) = ?
    THEN 1 ELSE json('draft_conflict ' || s.uid) END AS unchanged FROM agent_skills s WHERE s.id = ?`)
    .bind(snapshot, skillId);

/** D5325 (board SK-04 D): the draft as it is now, who saved it and when, for the conflict the editor shows. Nothing was written. */
async function draftConflict(c: C, now: DraftSnapshot) {
  const by = now.updated_by == null ? null
    : await c.env.DB.prepare('SELECT uid, name FROM users WHERE id = ?').bind(now.updated_by).first<{ uid: string; name: string | null }>();
  return say(c, 409, 'draft_conflict', 'This draft changed while you were editing. Nothing of yours was saved: reload it and reapply your changes.', {
    draft_hash: await draftHash(now.parts), draft: partsDto(now.parts, await taxonomy(c.env)), updated_at: now.updated_at, updated_by: by ? { uid: by.uid, name: by.name } : null,
  });
}

router.post('/skills', async (c) => {
  const user = await requireAuth(c);
  const b = await readBody(c);
  if (!b) return say(c, 400, 'body_invalid', 'Send the skill as a JSON object.');
  if (b.scope !== 'hq' && b.scope !== 'company') return say(c, 400, 'scope_invalid', 'Say whether this is an Axal skill or your company\'s.');
  let companyId: number | null = null;
  if (b.scope === 'company') {
    const company = await companyByUid(c.env, typeof b.company === 'string' ? b.company : undefined);
    if (!company || company.archived_at || !(await isMember(c.env, company.id, user))) return say(c, 404, 'not_found', 'There is no such company.');
    companyId = company.id;
  }
  if (!(await mayWrite(c.env, { scope: b.scope, company_id: companyId }, user))) {
    return say(c, 403, 'not_editor', b.scope === 'hq' ? 'Only a Super Admin writes Axal\'s skills.' : 'Only the company\'s editors write its skills.');
  }
  // A pasted SKILL.md is untrusted data: it lands as a draft, checked like any other.
  let fields: unknown = b;
  if (b.skill_md !== undefined) {
    const parsed = parseSkillMd(b.skill_md);
    if (!parsed) return say(c, 400, 'skill_md_invalid', SKILL_MESSAGES.skill_md_invalid);
    fields = parsed;
  }
  // #4733: v2 has no role picker ("any skill can go to any agent"), so a skill written without roles (a body with no `roles`, or a
  // SKILL.md with none) is held to every agent role. An explicit empty list on a JSON body is still refused (`roles_missing`).
  const f = fields as Record<string, unknown>;
  if (f.roles === undefined || (b.skill_md !== undefined && Array.isArray(f.roles) && f.roles.length === 0)) fields = { ...f, roles: [...ROLE_KEYS] };
  const checked = checkDraft(fields, { taxonomy: (await taxonomy(c.env)).slugs, roleKeys: ROLE_KEYS });
  if (!checked.ok) return say(c, 400, checked.code, checked.message, checked.tool ? { tool: checked.tool } : undefined);
  const d = checked.draft;
  const clash = await c.env.DB.prepare('SELECT 1 AS ok FROM agent_skills WHERE scope = ? AND IFNULL(company_id, 0) = ? AND slug = ?')
    .bind(b.scope, companyId ?? 0, d.slug).first();
  if (clash) return say(c, 409, 'slug_taken', 'A skill with this short name already exists here. Choose another name.');
  const uid = newUid();
  const inserted = await c.env.DB.prepare(
    `INSERT INTO agent_skills (uid, scope, company_id, slug, name, purpose, steps_json, allowed_tools_json, output_kind, created_by, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  ).bind(uid, b.scope, companyId, d.slug, d.name, d.purpose, JSON.stringify(d.steps), JSON.stringify(d.tools), d.output_kind, user.id, user.id).first<{ id: number }>();
  await c.env.DB.batch(writeDraftStatements(c.env, Number(inserted!.id), d));
  const s = (await skillByUid(c.env, uid))!;
  await auditDraft(c.env, user, s, 'created', null, await draftHash(d));
  const tax = await taxonomy(c.env);
  return c.json({ skill: await cardOf(c.env, s, user, tax, '') }, 201);
});

router.patch('/skills/:uid', async (c) => {
  const user = await requireAuth(c);
  const s = await skillByUid(c.env, c.req.param('uid'));
  if (!s || !(await mayRead(c.env, s, user))) return noSkill(c);
  if (!(await mayWrite(c.env, s, user))) return say(c, 403, 'not_editor', 'Only this skill\'s editors can change it.');
  const b = await readBody(c);
  if (!b) return say(c, 400, 'body_invalid', 'Send the changes as a JSON object.');
  if (b.status !== undefined) {
    if (b.status !== 'retired') return say(c, 400, 'status_invalid', 'A skill can be retired here; publishing makes a new version.');
    // D4160: an Axal skill is retired with its replacement and a reason, from HQ › AI agents.
    if (s.scope === 'hq') return say(c, 409, 'replacement_required', 'Retire an Axal skill from HQ › AI agents, naming the skill that replaces it.');
    await c.env.DB.prepare(`UPDATE agent_skills SET status = 'retired', updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(user.id, s.id).run();
    // D4534: a company skill's retirement is in the admin audit, as HQ's is (D4160).
    await logAdminAction(c.env, user.id, user.email, 'company_skill_retired', {
      skill_uid: s.uid, skill_name: s.name, company_id: s.company_id, before: { status: s.status, version: s.current_version || null }, after: { status: 'retired' },
    });
  } else {
    // D5325: the draft version check. `expected_draft_hash` is the `draft_hash` the editor loaded; a stale one is 409
    // `draft_conflict` and nothing is written. Without it the save is unchecked, as before, for the callers that do not
    // send it yet; the write below is still guarded against a change landing between this read and the batch.
    const expected = b.expected_draft_hash;
    if (expected !== undefined && (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected))) {
      return say(c, 400, 'draft_hash_invalid', 'Send the draft_hash you loaded as expected_draft_hash.');
    }
    const snap = await draftSnapshot(c.env, s.id);
    if (!snap) return noSkill(c);
    if (expected !== undefined && expected !== await draftHash(snap.parts)) return draftConflict(c, snap);
    const cur = snap.parts;
    const has = (k: string) => k in b;
    const merged = {
      slug: s.slug, name: has('name') ? b.name : cur.name, purpose: has('purpose') ? b.purpose : cur.purpose,
      steps: has('steps') ? b.steps : cur.steps, tools: has('tools') ? b.tools : cur.tools,
      output_kind: has('output_kind') ? b.output_kind : cur.output_kind, tags: has('tags') ? b.tags : cur.tags, roles: has('roles') ? b.roles : cur.roles,
    };
    const checked = checkDraft(merged, { taxonomy: (await taxonomy(c.env)).slugs, roleKeys: ROLE_KEYS });
    if (!checked.ok) return say(c, 400, checked.code, checked.message, checked.tool ? { tool: checked.tool } : undefined);
    const d = checked.draft;
    // D4538 part 2: an extension's tools stay within its base version's; a fork can narrow them, never widen them.
    if (s.scope === 'company' && s.based_on_skill_uid) {
      const base = await baseOf(c.env, s);
      if (!base?.version) return say(c, 409, 'base_unreadable', 'The Axal skill this extension is based on could not be read, so its tools cannot be checked. Nothing was saved.');
      const outside = d.tools.find((t) => !versionParts(base.version!).tools.includes(t));
      if (outside) return say(c, 422, 'tool_not_in_base', `${toolLabel(outside)} is not a tool of the Axal skill this extends, so it cannot be added here. An extension can use its base's tools or fewer.`, { tool: { key: outside, label: toolLabel(outside) } });
    }
    try {
      await c.env.DB.batch([
        // D5325: the batch is one transaction; its first statement fails it unless the draft is still what was read.
        draftGuard(c.env, s.id, snap.snapshot),
        c.env.DB.prepare(`UPDATE agent_skills SET name = ?, purpose = ?, steps_json = ?, allowed_tools_json = ?, output_kind = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
          .bind(d.name, d.purpose, JSON.stringify(d.steps), JSON.stringify(d.tools), d.output_kind, user.id, s.id),
        ...writeDraftStatements(c.env, s.id, d),
      ]);
    } catch (e) {
      const now = await draftSnapshot(c.env, s.id);
      if (now && now.snapshot !== snap.snapshot) return draftConflict(c, now);
      throw e;
    }
    const [before, after] = await Promise.all([draftHash(cur), draftHash(d)]);
    if (before !== after) await auditDraft(c.env, user, s, 'saved', before, after);
  }
  const tax = await taxonomy(c.env);
  return c.json({ skill: await cardOf(c.env, (await skillByUid(c.env, s.uid))!, user, tax, '') });
});

router.post('/skills/:uid/publish', async (c) => {
  const user = await requireAuth(c);
  const s = await skillByUid(c.env, c.req.param('uid'));
  if (!s || !(await mayRead(c.env, s, user))) return noSkill(c);
  if (!(await mayWrite(c.env, s, user))) return say(c, 403, 'not_editor', 'Only this skill\'s editors can publish it.');
  // D4160: one publish for this route and HQ's bulk publish. An HQ skill needs a
  // second admin's approval and its golden cases at the bar. A company skill's
  // new version clears HQ's open flag or suspension in the same batch (D4161).
  // D4533 (B1): an optional release note, kept on the version row. A bad one refuses before anything is written.
  const note = releaseNoteOf((await c.req.json().catch(() => null))?.release_note);
  if (!note.ok) return say(c, note.status, note.code, note.message);
  const done = await publishDraft(c.env, s, user, null, note.note);
  if (!done.ok) return say(c, done.status, done.code, done.message, done.extra);
  const tax = await taxonomy(c.env);
  // D4533: an HQ publish answers the decision it was let through on (`freshness`), and null for a company skill.
  return c.json({ skill: { ...(await cardOf(c.env, (await skillByUid(c.env, s.uid))!, user, tax, '')), skill_md: done.skill_md }, freshness: done.freshness });
});

// ── Company extensions: forks with provenance (D4538 part 2) ───────────────

/** Longest fork reason, once trimmed (the column's CHECK says the same). */
const FORK_REASON_MAX = 300;
const PART_FIELDS = ['name', 'purpose', 'steps', 'tools', 'output_kind', 'tags', 'roles'] as const;
type PartField = typeof PART_FIELDS[number];

type HqBase = { row: Pick<SkillRow, 'id' | 'uid' | 'name' | 'status' | 'current_version'>; version: VersionRow | null };

/**
 * An extension's HQ base and the exact version it was forked from. The uid is looked up within `scope = 'hq'` only,
 * so a lineage column can never lead to another company's skill. Null when the HQ row cannot be found.
 */
export async function baseOf(env: Env, s: SkillRow): Promise<HqBase | null> {
  if (!s.based_on_skill_uid || s.based_on_version == null) return null;
  const row = await env.DB.prepare(`SELECT id, uid, name, status, current_version FROM agent_skills WHERE uid = ? AND scope = 'hq'`)
    .bind(s.based_on_skill_uid).first<HqBase['row']>();
  if (!row) return null;
  return { row, version: await versionOf(env, row.id, s.based_on_version) };
}

/** A part as one comparable value: a field "changed" when this differs. */
const partKey = (p: Parts, f: PartField) => JSON.stringify(f === 'tags' ? p.tags.map((t) => [t.slug, t.level]) : p[f]);

/**
 * D4538's three-way comparison, field by field: the base the company forked from, the HQ skill's newest published
 * version, and the company's latest. A field is a `conflict` when both sides changed it and differently. Read only:
 * nothing is merged here. The rebase route below applies explicit choices to a draft (D4538 part 5).
 */
export function threeWay(oldBase: Parts, newBase: Parts | null, company: Parts) {
  return PART_FIELDS.map((field) => {
    const o = partKey(oldBase, field), n = newBase ? partKey(newBase, field) : o, mine = partKey(company, field);
    const companyChanged = mine !== o, baseChanged = n !== o;
    return { field, company_changed: companyChanged, base_changed: baseChanged, conflict: companyChanged && baseChanged && mine !== n };
  });
}

router.post('/skills/:uid/extend', async (c) => {
  const user = await requireAuth(c);
  const base = await skillByUid(c.env, c.req.param('uid'));
  if (!base || !(await mayRead(c.env, base, user))) return noSkill(c);
  if (base.scope !== 'hq') return say(c, 422, 'base_not_hq', 'Only an Axal skill can be extended. A company skill is edited in place.');
  const b = await readBody(c);
  if (!b) return say(c, 400, 'body_invalid', 'Send the extension as a JSON object.');
  const company = await companyByUid(c.env, typeof b.company === 'string' ? b.company : undefined);
  if (!company || company.archived_at || !(await isMember(c.env, company.id, user))) return say(c, 404, 'not_found', 'There is no such company.');
  // The company's editors write its skills (`canEditAsMember`); HQ's admins moderate and never write one (D4161).
  if (!(await canEditAsMember(c.env, company, user))) return say(c, 403, 'not_editor', 'Only the company\'s editors write its skills.');
  const reason = typeof b.reason === 'string' ? b.reason.replace(/\r\n?/g, '\n').trim() : '';
  if (!reason || reason.length > FORK_REASON_MAX) return say(c, 400, 'fork_reason_invalid', `Say why your company is extending this skill, in up to ${FORK_REASON_MAX} characters.`);
  if (b.version !== undefined && (!Number.isSafeInteger(b.version) || b.version < 1)) return say(c, 400, 'version_invalid', 'Name the published version to extend as a whole number.');
  const version: number = b.version ?? base.current_version;
  const v = version >= 1 && version <= base.current_version ? await versionOf(c.env, base.id, version) : null;
  if (!v) return say(c, 422, 'version_not_published', 'Only a published version of an Axal skill can be extended.');
  if (base.status === 'retired') return say(c, 409, 'base_retired', 'This Axal skill is retired, so it cannot be extended.');
  if (await skillRunRefusal(c.env, base.id, version)) return say(c, 409, 'base_suspended', 'This version of the Axal skill is suspended, so it cannot be extended.');
  // The copy is the exact version's parts; only the name may differ, so the company can extend one skill twice.
  const parts = versionParts(v);
  const fields = { ...parts, name: b.name !== undefined ? b.name : parts.name };
  const checked = checkDraft(fields, { taxonomy: (await taxonomy(c.env)).slugs, roleKeys: ROLE_KEYS });
  if (!checked.ok) return say(c, 400, checked.code, checked.message, checked.tool ? { tool: checked.tool } : undefined);
  const d = checked.draft;
  const clash = await c.env.DB.prepare(`SELECT 1 AS ok FROM agent_skills WHERE scope = 'company' AND IFNULL(company_id, 0) = ? AND slug = ?`)
    .bind(company.id, d.slug).first();
  if (clash) return say(c, 409, 'slug_taken', 'Your company already has a skill with this short name. Give the extension another name.');
  const uid = newUid();
  const inserted = await c.env.DB.prepare(
    `INSERT INTO agent_skills (uid, scope, company_id, slug, name, purpose, steps_json, allowed_tools_json, output_kind, created_by, updated_by,
       based_on_skill_uid, based_on_version, fork_reason)
     VALUES (?, 'company', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  ).bind(uid, company.id, d.slug, d.name, d.purpose, JSON.stringify(d.steps), JSON.stringify(d.tools), d.output_kind, user.id, user.id,
    base.uid, version, reason).first<{ id: number }>();
  await c.env.DB.batch(writeDraftStatements(c.env, Number(inserted!.id), d));
  const s = (await skillByUid(c.env, uid))!;
  // The existing company-skill write audit (D4533 F1), with where the draft came from and why.
  await auditDraft(c.env, user, s, 'created', null, await draftHash(d), { based_on: { skill_uid: base.uid, version }, fork_reason: reason });
  const tax = await taxonomy(c.env);
  return c.json({
    skill: await cardOf(c.env, s, user, tax, company.company_name),
    base: { uid: base.uid, name: base.name, version, current_version: base.current_version },
  }, 201);
});

/** D4538 part 5 (#5965), SK-20: Keep mine / Take Axal / Edit by hand, never an implicit conflict merge. */
router.post('/skills/:uid/rebase', async (c) => {
  const user = await requireAuth(c);
  const s = await skillByUid(c.env, c.req.param('uid'));
  if (!s || !(await mayRead(c.env, s, user))) return noSkill(c);
  if (isAdmin(user) || !(await mayWrite(c.env, s, user))) return say(c, 403, 'not_editor', 'Only the company\'s editors can rebase its skills.');
  if (s.scope !== 'company' || !s.based_on_skill_uid || s.based_on_version == null) return say(c, 422, 'not_extension', 'Only a company extension has an Axal base to update.');
  if (s.status === 'retired') return say(c, 409, 'retired', 'A retired skill cannot be rebased.');
  const company = await c.env.DB.prepare('SELECT archived_at FROM company_profiles WHERE id = ?').bind(s.company_id).first<{ archived_at: string | null }>();
  if (!company || company.archived_at) return say(c, 409, 'company_archived', 'An archived company is read-only.');
  const b = await readBody(c);
  if (!b) return say(c, 400, 'body_invalid', 'Send the rebase choices as a JSON object.');
  if (!Number.isSafeInteger(b.version) || b.version < 1) return say(c, 400, 'version_invalid', 'Name the newest published Axal version shown in the comparison.');
  if (typeof b.expected_draft_hash !== 'string' || !/^[a-f0-9]{64}$/.test(b.expected_draft_hash)) return say(c, 400, 'draft_hash_invalid', 'Send the draft_hash you loaded as expected_draft_hash.');
  if (!b.resolutions || typeof b.resolutions !== 'object' || Array.isArray(b.resolutions)) return say(c, 400, 'resolutions_invalid', 'Send an object with one choice per conflicting part.');
  const snap = await draftSnapshot(c.env, s.id);
  if (!snap) return noSkill(c);
  if (b.expected_draft_hash !== await draftHash(snap.parts)) return draftConflict(c, snap);
  const base = await baseOf(c.env, s).catch(() => null);
  if (!base?.version) return say(c, 409, 'base_unreadable', 'The original Axal base could not be read. Nothing was saved.');
  if (base.row.status === 'retired') return say(c, 409, 'base_retired', 'This Axal skill is retired, so it cannot be rebased.');
  if (base.row.current_version <= s.based_on_version) return say(c, 409, 'no_base_update', 'There is no newer Axal version to rebase onto.');
  if (b.version !== base.row.current_version) return say(c, 409, 'rebase_conflict', 'The Axal comparison changed. Reload it before choosing again.');
  const newest = await versionOf(c.env, base.row.id, b.version).catch(() => null);
  if (!newest) return say(c, 409, 'base_unreadable', 'The newer Axal version could not be read. Nothing was saved.');
  if (await skillRunRefusal(c.env, base.row.id, b.version)) return say(c, 409, 'base_suspended', 'The newer Axal version is suspended, so it cannot be rebased.');
  // Match GET /base: published company definition, else draft. Never substitute a draft for unreadable history.
  const current = s.current_version > 0 ? await versionOf(c.env, s.id, s.current_version).catch(() => null) : null;
  if (s.current_version > 0 && !current) return say(c, 409, 'company_version_unreadable', 'Your published company version could not be read. Nothing was saved.');
  const mine = current ? versionParts(current) : snap.parts;
  const theirs = versionParts(newest);
  const fields = threeWay(versionParts(base.version), theirs, mine);
  const resolutions = b.resolutions as Record<string, { choice?: unknown; value?: unknown } | null>;
  for (const part of Object.keys(resolutions)) {
    if (!fields.some(f => f.field === part && f.conflict)) return say(c, 400, 'resolution_invalid', 'Only a conflicting part needs a choice.', { part });
  }
  const merged: Record<string, unknown> = { slug: s.slug };
  for (const f of fields) {
    if (!f.conflict) { merged[f.field] = f.base_changed ? theirs[f.field] : mine[f.field]; continue; }
    const r = resolutions[f.field];
    if (r === undefined) return say(c, 422, 'conflict_unresolved', 'Choose what the new draft keeps for this conflicting part.', { part: f.field });
    if (!r || typeof r !== 'object' || Array.isArray(r) || typeof r.choice !== 'string' || !['mine', 'axal', 'edit'].includes(r.choice) ||
        (r.choice === 'edit' ? !Object.hasOwn(r, 'value') : Object.hasOwn(r, 'value'))) return say(c, 400, 'resolution_invalid', 'Choose mine, axal or edit with a value.', { part: f.field });
    merged[f.field] = r.choice === 'mine' ? mine[f.field] : r.choice === 'axal' ? theirs[f.field] : r.value;
  }
  const tax = await taxonomy(c.env);
  const checked = checkDraft(merged, { taxonomy: tax.slugs, roleKeys: ROLE_KEYS });
  if (!checked.ok) return say(c, 400, checked.code, checked.message, checked.tool ? { tool: checked.tool } : undefined);
  const d = checked.draft;
  const outside = d.tools.find(t => !theirs.tools.includes(t));
  if (outside) return say(c, 422, 'tool_not_in_base', `${toolLabel(outside)} is not a tool of the newer Axal base.`, { part: 'tools', tool: { key: outside, label: toolLabel(outside) } });
  try {
    await c.env.DB.batch([
      draftGuard(c.env, s.id, snap.snapshot),
      // The draft, lineage and comparison must still be the exact ones read above. An absent row also aborts.
      c.env.DB.prepare(`SELECT CASE WHEN EXISTS (
        SELECT 1 FROM agent_skills s JOIN agent_skills b ON b.uid = s.based_on_skill_uid AND b.scope = 'hq'
          JOIN company_profiles c ON c.id = s.company_id
        WHERE s.id = ? AND s.scope = 'company' AND s.company_id = ? AND s.status = ? AND s.current_version = ?
          AND s.based_on_skill_uid = ? AND s.based_on_version = ? AND b.current_version = ? AND b.status = ? AND c.archived_at IS NULL
          AND (s.current_version = 0 OR EXISTS (SELECT 1 FROM agent_skill_versions v WHERE v.skill_id = s.id AND v.version = s.current_version))
          AND EXISTS (SELECT 1 FROM agent_skill_versions v WHERE v.skill_id = b.id AND v.version = s.based_on_version)
          AND EXISTS (SELECT 1 FROM agent_skill_versions v WHERE v.skill_id = b.id AND v.version = b.current_version)
          AND NOT EXISTS (SELECT 1 FROM agent_skill_moderation m WHERE m.skill_id = b.id AND m.action = 'suspend'
            AND (m.cleared_at IS NULL OR (m.cleared_how = 'republished' AND m.version >= b.current_version)))
      ) THEN 1 ELSE json('rebase_conflict') END AS unchanged`)
        .bind(s.id, s.company_id, s.status, s.current_version, s.based_on_skill_uid, s.based_on_version, b.version, base.row.status),
      c.env.DB.prepare(`UPDATE agent_skills SET name = ?, purpose = ?, steps_json = ?, allowed_tools_json = ?, output_kind = ?,
        based_on_version = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
        .bind(d.name, d.purpose, JSON.stringify(d.steps), JSON.stringify(d.tools), d.output_kind, b.version, user.id, s.id),
      ...writeDraftStatements(c.env, s.id, d),
    ]);
  } catch (e) {
    const now = await draftSnapshot(c.env, s.id);
    if (now && now.snapshot !== snap.snapshot) return draftConflict(c, now);
    if (/malformed JSON|rebase_conflict/i.test(String(e))) return say(c, 409, 'rebase_conflict', 'The comparison changed while saving. Nothing was saved; reload it.');
    throw e;
  }
  await auditDraft(c.env, user, s, 'saved', await draftHash(snap.parts), await draftHash(d), {
    rebase: { from: { skill_uid: s.based_on_skill_uid, version: s.based_on_version }, to: { skill_uid: base.row.uid, version: b.version },
      company_version: current?.version ?? null, choices: Object.fromEntries(Object.entries(resolutions).map(([part, r]) => [part, r!.choice])) },
  });
  return c.json({ skill: await cardOf(c.env, (await skillByUid(c.env, s.uid))!, user, tax, ''), base: { uid: base.row.uid, version: b.version } });
});

/** D8826: a publisher's display name, or null when there is none to show; a value holding "@" is never sent. */
function publisherName(name: string | null): string | null {
  const n = typeof name === 'string' ? name.trim() : '';
  return n && !n.includes('@') ? n : null;
}

router.get('/skills/:uid/base', async (c) => {
  const user = await requireAuth(c);
  const s = await skillByUid(c.env, c.req.param('uid'));
  if (!s || !(await mayRead(c.env, s, user))) return noSkill(c);
  // A standalone skill (every HQ skill, and every company skill not made by /extend) has no base.
  if (s.scope !== 'company' || !s.based_on_skill_uid || s.based_on_version == null) return c.json({ lineage: null });
  const tax = await taxonomy(c.env);
  const base = await baseOf(c.env, s);
  // D8826 (#8826): who published each company version, and when, for History. The publisher's display name only — no
  // uid, no email — and a name that is blank or holds an address is null (the screen's "Not recorded").
  const history = await all<{ version: number; based_on_version: number | null; published_at: string | null; by_name: string | null }>(c.env,
    `SELECT v.version, v.based_on_version, v.published_at, u.name AS by_name FROM agent_skill_versions v LEFT JOIN users u ON u.id = v.published_by
      WHERE v.skill_id = ? ORDER BY v.version DESC`, s.id);
  const versions = history.map((v) => ({ version: v.version, based_on_version: v.based_on_version, published_at: v.published_at ?? null, by_name: publisherName(v.by_name) }));
  const lineage = { based_on: { skill_uid: s.based_on_skill_uid, version: s.based_on_version }, reason: s.fork_reason ?? null, versions };
  // The HQ row or its version could not be read: say so, never guess an answer (the screen's "Unreadable").
  if (!base?.version) return c.json({ lineage: { ...lineage, base: null, base_update_available: null, fields: null } });
  const retired = base.row.status === 'retired';
  const updateAvailable = !retired && base.row.current_version > s.based_on_version;
  const newest = updateAvailable ? await versionOf(c.env, base.row.id, base.row.current_version) : null;
  if (updateAvailable && !newest) return c.json({ lineage: { ...lineage, base: null, base_update_available: null, fields: null } });
  // The company's side: its latest published version, else its draft (only its writers can read an unpublished skill).
  const current = s.current_version > 0 ? await versionOf(c.env, s.id, s.current_version) : null;
  const companyParts = current ? versionParts(current) : await draftParts(c.env, s);
  const oldBase = versionParts(base.version);
  return c.json({
    lineage: {
      ...lineage,
      base: {
        uid: base.row.uid, name: base.row.name, status: base.row.status, current_version: base.row.current_version,
        retired, suspended: !!(await skillRunRefusal(c.env, base.row.id, base.row.current_version)),
        version: { version: s.based_on_version, ...partsDto(oldBase, tax) },
        newest: newest ? { version: newest.version, ...partsDto(versionParts(newest), tax) } : null,
      },
      base_update_available: updateAvailable,
      company: { side: current ? 'version' : 'draft', version: current ? current.version : null },
      fields: threeWay(oldBase, newest ? versionParts(newest) : null, companyParts),
    },
  });
});

// ── An agent's skills (A2, #3956) ───────────────────────────────────────────

/** D4117: the persona's name, else the name the team gave it; never a job title. */
const agentName = (a: Pick<AgentRow, 'first_name' | 'last_name' | 'role_key' | 'persona_key'>) =>
  personaOf(a.persona_key)?.name || [a.first_name, a.last_name].filter(Boolean).join(' ') || 'An agent';

/** Where an agent works, as the screens group it: `{ kind, company_name, project_name }`. */
async function scopeLine(env: Env, a: AgentRow) {
  if (a.scope_kind === 'company') {
    const co = await env.DB.prepare('SELECT company_name FROM company_profiles WHERE id = ?').bind(a.company_id).first<{ company_name: string }>();
    return { kind: 'company' as const, company_name: co?.company_name ?? null, project_name: null };
  }
  const p = await env.DB.prepare('SELECT p.name, c.company_name FROM projects p LEFT JOIN company_profiles c ON c.id = p.company_id WHERE p.id = ?')
    .bind(a.project_id).first<{ name: string; company_name: string | null }>();
  return { kind: 'project' as const, company_name: p?.company_name ?? null, project_name: p?.name ?? null };
}

const refusalWords: Record<AttachCode, string> = {
  not_found: 'There is no such skill.',
  version_not_published: 'Only a published version can be pinned.',
  skill_retired: 'This skill is retired and cannot be added again. An agent that has it keeps it at its pinned version.',
  skill_suspended: 'HQ suspended this skill, so it cannot be added. The company can publish a fixed version.',
  tool_not_approved: 'That skill needs a read tool its sponsor has not approved.',
  capability_missing: 'That skill uses a tool this agent has no capability for. HQ grants capabilities in AI agents › Policies.',
};
const refuseBlocked = (c: C, b: Blocked, extra: Record<string, unknown> = {}) =>
  say(c, ATTACH_STATUS[b.code], b.code, b.code === 'tool_not_approved' && b.tool ? `That skill needs the ${b.tool.label} read tool, which its sponsor has not approved.` : refusalWords[b.code],
    { ...(b.tool ? { tool: b.tool } : {}), ...(b.capability ? { capability: b.capability } : {}), ...extra });

async function agentSkillsDto(env: Env, a: AgentRow) {
  const tax = await taxonomy(env);
  const links = await all<SkillRow & { pinned: number }>(env,
    'SELECT s.*, l.version AS pinned FROM agent_skill_links l JOIN agent_skills s ON s.id = l.skill_id WHERE l.agent_id = ? ORDER BY l.id', a.id);
  const granted = new Set(grantsOf(a.tool_grants_json).map((g) => g.tool));
  const skills = [];
  const tags: Tag[] = [];
  for (const s of links) {
    const v = await versionOf(env, s.id, s.pinned);
    if (!v) continue;
    const p = versionParts(v);
    tags.push(...p.tags);
    skills.push({
      uid: s.uid, scope: s.scope, name: p.name, purpose: p.purpose, steps: p.steps, status: s.status,
      // D8769 part 3 (Q4 = A): what the pinned version makes, so the profile can say "Makes a brief".
      output_kind: p.output_kind, output_label: OUTPUT_LABELS[p.output_kind] ?? null,
      pinned_version: s.pinned, current_version: s.current_version,
      update_available: s.status !== 'retired' && s.pinned < s.current_version,
      // D4161: HQ suspended the pinned version; the run gate refuses it.
      suspended: !!(await skillRunRefusal(env, s.id, s.pinned)),
      tools: p.tools.map((k) => ({ key: k, label: toolLabel(k), approved: granted.has(k) })),
      taxonomy: p.tags.map((t) => ({ slug: t.slug, label: tax.label.get(t.slug) ?? t.slug, level: t.level })),
    });
  }
  return {
    agent: { uid: a.uid, role_key: a.role_key },
    skills,
    // No skills: no radar ("Not recorded"), never eight zeros.
    radar: skills.length ? { axes: axesOf(tags, tax.category) } : null,
    values: await agentValues(env, a),
  };
}

/** The agent and its scope, when the caller can read its team. */
async function readableAgent(c: C, user: User) {
  const a = await agentByUid(c.env, c.req.param('uid') ?? '');
  const scope = a && await scopeOfAgent(c.env, a);
  if (!a || !scope || !(await canRead(c.env, scope, user))) return null;
  return { a, scope };
}

type GateAgent = NonNullable<Parameters<typeof eligibilityOf>[1]>;
type EligibleItem = Record<string, any> & { uid: string; name: string; used_by: number; eligibility: Awaited<ReturnType<typeof eligibilityOf>> };

/**
 * D8768: the one list every picker reads, for a real agent or one not yet added. Every live (not retired) skill of
 * HQ and of the agent's company is judged by `eligibilityOf`. A published one the caller can
 * read is listed with its card; a draft, or one the caller may not read, is only counted (owner's Q1, option A).
 * `toolPool`, for the wizard, names what each skill's tools would ask step 3 for.
 */
async function eligibleList(c: C, user: User, agent: GateAgent, companyId: number | null, pinned: Map<number, number>, toolPool: Array<{ integration_uid: string; tool: string }> | null = null) {
  const tax = await taxonomy(c.env);
  const counted = new Map((await countRows(c.env, companyId)).map((r) => [r.id, r]));
  // A retired skill is offered to nobody (D4160); an agent that has it keeps it, on its own skills list.
  const rows = await all<SkillRow>(c.env,
    `SELECT s.* FROM agent_skills s WHERE s.status <> 'retired' AND (s.scope = 'hq' OR (s.scope = 'company' AND s.company_id = ?)) ORDER BY s.id`, companyId ?? -1);
  const skills: EligibleItem[] = [];
  const states: Array<{ axes: string[]; state: EligibilityState }> = [];
  let hidden = 0;
  for (const s of rows) {
    const row = counted.get(s.id);
    const axes = row ? countAxes(row, tax) : [];
    if (isUnpublished(s) || !(await mayRead(c.env, s, user))) {
      // A draft, or a skill the caller may not read: counted, never named.
      states.push({ axes, state: 'listed' });
      hidden++;
      continue;
    }
    const eligibility = await eligibilityOf(c.env, agent, s, { pinned: pinned.get(s.id) ?? null, category: tax.category });
    states.push({ axes, state: eligibility.state });
    const card: Record<string, any> = eligibility.state === 'unreadable'
      ? { uid: s.uid, scope: s.scope, slug: s.slug, status: s.status, version: s.current_version || null, name: s.name, purpose: s.purpose, job: customerJob(s.purpose), inputs: skillInputsOf(s.slug), tools: [], used_by: 0, run_cost: null }
      : await cardOf(c.env, s, user, tax, '');
    skills.push({
      ...card, uid: s.uid, name: String(card.name), used_by: Number(card.used_by) || 0, eligibility,
      assigned: eligibility.state === 'attached', pinned_version: pinned.get(s.id) ?? null,
      blocked: eligibility.state === 'blocked' ? { code: eligibility.code, tool: eligibility.tool } : null,
      ...(toolPool ? { tools_to_grant: toolsToGrant(Array.isArray(card.tools) ? card.tools : [], toolPool) } : {}),
    });
  }
  skills.sort(byEligibility);
  return {
    skills,
    counts: countEligibility(states.filter((x) => x.state !== 'listed').map((x) => x.state), hidden),
    areas: areaEligibility(states),
  };
}

router.get('/agents/:uid/skills/available', async (c) => {
  const user = await requireAuth(c);
  const got = await readableAgent(c, user);
  if (!got) return say(c, 404, 'not_found', 'There is no such agent.');
  const { a } = got;
  const pinned = new Map((await all<{ skill_id: number; version: number }>(c.env, 'SELECT skill_id, version FROM agent_skill_links WHERE agent_id = ?', a.id)).map((l) => [l.skill_id, l.version]));
  return c.json(await eligibleList(c, user, a, await agentCompanyId(c.env, a), pinned));
});

/**
 * D8768 (TMS07, TMS08): the wizard's read, for an agent not yet added to this team. Its role and persona come from
 * the query. It holds no grants yet, so a skill's tools are judged against the read tools the caller could approve
 * at step 3 (`sponsorToolPool`), and each skill names them as `tools_to_grant`. A pool that cannot be read leaves
 * every skill that needs a tool `unreadable` (`tools_unreadable`), never eligible. Reads only.
 */
router.get('/:scope/:id/skills/eligible', async (c) => {
  const user = await requireAuth(c);
  const scope = await loadScope(c.env, c.req.param('scope'), c.req.param('id'));
  if (!scope) return say(c, 404, 'not_found', 'There is no such team.');
  if (!(await canRead(c.env, scope, user))) return say(c, 403, 'not_member', 'Only the team can see which skills an agent could take.');
  const role = roleOf(c.req.query('role') ?? '');
  if (!role) return say(c, 400, 'role_unknown', SKILL_MESSAGES.role_unknown);
  const personaKey = c.req.query('persona') || null;
  if (personaKey && !personaOf(personaKey)) return say(c, 400, 'persona_unknown', 'Choose one of the agents.');
  const pool = await sponsorToolPool(c.env, user.id);
  const [companyCol, projectCol] = scopeCols(scope);
  const agent: GateAgent = {
    id: null, scope_kind: scope.kind, company_id: companyCol, project_id: projectCol, role_key: role.key, persona_key: personaKey,
    tool_grants_json: JSON.stringify(pool ?? []),
  };
  const companyId = await agentCompanyId(c.env, agent);
  const out = await eligibleList(c, user, agent, companyId, new Map(), pool ?? []);
  if (pool === null) {
    for (const k of out.skills) {
      if (Array.isArray(k.tools) && k.tools.length) k.eligibility = { ...k.eligibility, state: 'unreadable', code: 'tools_unreadable', tool: null };
    }
    out.skills.sort(byEligibility);
    out.counts = countEligibility(out.skills.map((k) => k.eligibility.state), out.counts.drafts);
  }
  return c.json({ ...out, tools_unreadable: pool === null });
});

router.get('/agents/:uid/skills', async (c) => {
  const user = await requireAuth(c);
  const got = await readableAgent(c, user);
  if (!got) return say(c, 404, 'not_found', 'There is no such agent.');
  return c.json({ can_manage: await canManage(c.env, got.scope, user), ...(await agentSkillsDto(c.env, got.a)) });
});

router.put('/agents/:uid/skills', async (c) => {
  const user = await requireAuth(c);
  const got = await readableAgent(c, user);
  if (!got) return say(c, 404, 'not_found', 'There is no such agent.');
  const { a, scope } = got;
  if (!(await canManage(c.env, scope, user))) return say(c, 403, 'not_manager', 'Only the team\'s editors can change an agent\'s skills.');
  if (a.status === 'removed') return say(c, 409, 'agent_removed', 'This agent was removed.');
  const b = await readBody(c);
  if (!b || !Array.isArray(b.skills) || b.skills.length > 40) return say(c, 400, 'body_invalid', 'Send the agent\'s skills as a list of up to 40.');
  const checked = await checkSkillList(c.env, a, b.skills, (sk) => mayRead(c.env, sk as SkillRow, user));
  if (!checked.ok) return refuseBlocked(c, checked.blocked, { skill_uid: checked.skill_uid });
  const before = await linksOf(c.env, a.id);
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM agent_skill_links WHERE agent_id = ? AND skill_id NOT IN (SELECT value FROM json_each(?))').bind(a.id, JSON.stringify(checked.wanted.map((w) => w.s.id))),
    ...checked.wanted.map((w) => linkStatement(c.env, a.id, w.s.id, w.version, user.id)),
  ]);
  // D4534: who added, re-pinned or removed which skills.
  await logSkillsChanged(c.env, a.id, user.id, skillsChange(before, await linksOf(c.env, a.id)));
  return c.json({ can_manage: true, ...(await agentSkillsDto(c.env, a)) });
});

// ── Skill discovery (D4538 part 6, #5967) ───────────────────────────────────

/** The request's keys (SKILL_DISCOVERY_CONTRACT.md). Anything else, such as a role, tools or a record, is refused. */
const DISCOVER_KEYS = new Set(['task', 'output_kind', 'agent_uid', 'taxonomy_focus', 'workflow_context', 'limit']);
const discoverWords: Record<string, string> = {
  task_invalid: 'Describe the task in 1 to 500 characters.',
  output_kind_invalid: 'The output kind is brief, draft or record_change.',
  taxonomy_focus_invalid: 'Name at most 3 skills from the /studio taxonomy.',
  limit_invalid: 'Ask for 1 to 10 skills.',
};

/**
 * The catalogue as discovery reads it: every HQ skill and the agent's company's skills, each described by its
 * current published version (a never-published draft by its draft, with no roles or tags: the gate stops it at
 * `version_not_published`). `readable` is the caller's read gate (`mayRead`), `suspended` the run gate
 * (`skillRunRefusal`) at that version, asked only of skills HQ ever suspended. Reads only.
 */
async function discoveryCatalogue(env: Env, user: User, companyId: number | null): Promise<{ skills: DiscoverySkill[]; rows: Map<string, EvidenceRow> }> {
  type Row = SkillRow & {
    v_version: number | null; v_name: string | null; v_purpose: string | null; v_steps_json: string | null; v_tools_json: string | null;
    v_output_kind: OutputKind | null; v_taxonomy_json: string | null; v_roles_json: string | null;
  };
  const rows = await all<Row>(env,
    `SELECT s.*, v.version AS v_version, v.name AS v_name, v.purpose AS v_purpose, v.steps_json AS v_steps_json,
            v.allowed_tools_json AS v_tools_json, v.output_kind AS v_output_kind, v.taxonomy_json AS v_taxonomy_json, v.roles_json AS v_roles_json
       FROM agent_skills s LEFT JOIN agent_skill_versions v ON v.skill_id = s.id AND v.version = s.current_version
      WHERE s.scope = 'hq' OR (s.scope = 'company' AND s.company_id = ?) ORDER BY s.id`, companyId ?? -1);
  const everSuspended = new Set((await all<{ skill_id: number }>(env,
    `SELECT DISTINCT m.skill_id FROM agent_skill_moderation m JOIN agent_skills s ON s.id = m.skill_id
      WHERE m.action = 'suspend' AND (s.scope = 'hq' OR (s.scope = 'company' AND s.company_id = ?))`, companyId ?? -1)).map((r) => r.skill_id));
  const out: DiscoverySkill[] = [];
  const evidence = new Map<string, EvidenceRow>();
  for (const s of rows) {
    const published = s.v_version != null && s.current_version > 0;
    evidence.set(s.uid, { id: s.id });
    out.push({
      uid: s.uid, scope: s.scope, company: s.company_id, status: s.status, slug: s.slug,
      readable: await mayRead(env, s, user),
      version: published ? s.current_version : null,
      suspended: published && everSuspended.has(s.id) && !!(await skillRunRefusal(env, s.id, s.current_version)),
      name: published ? s.v_name ?? s.name : s.name,
      purpose: published ? s.v_purpose ?? s.purpose : s.purpose,
      steps: parse(published ? s.v_steps_json : s.steps_json, [] as string[]),
      roles: published ? parse(s.v_roles_json, [] as string[]) : [],
      tools: parse(published ? s.v_tools_json : s.allowed_tools_json, [] as string[]),
      output_kind: (published ? s.v_output_kind : null) ?? s.output_kind,
      taxonomy: published ? parse(s.v_taxonomy_json, [] as Tag[]) : [],
    });
  }
  return { skills: out, rows: evidence };
}

/**
 * POST /skills/discover — the contract's request, answered with `discoverSkills` (D4538 part 4) for an agent the
 * caller manages. The agent's role, company and tool grants come from its row; the body carries only the task and
 * the agent's uid. Reads only: nothing is attached, pinned or logged. `no_suitable_skill` and `ambiguous` are 200.
 */
router.post('/skills/discover', async (c) => {
  const user = await requireAuth(c);
  const b = await readBody(c);
  if (!b) return say(c, 400, 'body_invalid', 'Send the task and the agent as a JSON object.');
  const extra = Object.keys(b).find((k) => !DISCOVER_KEYS.has(k));
  if (extra !== undefined) {
    return say(c, 400, 'field_not_accepted', 'Send only the task, the agent, and the optional output kind, taxonomy focus and limit. The agent\'s role and tools are read from the agent.', { field: extra });
  }
  if (typeof b.agent_uid !== 'string' || !/^[a-f0-9]{32}$/.test(b.agent_uid)) return say(c, 400, 'agent_uid_invalid', 'Name the agent by its uid.');
  // Reserved for #4535: a workflow step's identity, once it is stable.
  if (b.workflow_context != null) return say(c, 400, 'workflow_context_invalid', 'Workflow context is not accepted yet; send null.');
  const checked = checkDiscoveryRequest(b);
  if (!checked.ok) return say(c, 400, checked.code, discoverWords[checked.code] ?? 'The request is not valid.');
  if (checked.request.taxonomy_focus.length) {
    const tax = await taxonomy(c.env);
    if (!checked.request.taxonomy_focus.every((slug) => tax.slugs.has(slug))) return say(c, 400, 'taxonomy_focus_invalid', discoverWords.taxonomy_focus_invalid);
  }
  // Only the agent's managers get an answer; anyone else is told what another company's agent tells them.
  const a = await agentByUid(c.env, b.agent_uid);
  const scope = a && await scopeOfAgent(c.env, a);
  if (!a || !scope || !(await canRead(c.env, scope, user)) || !(await canManage(c.env, scope, user))) return say(c, 404, 'not_found', 'There is no such agent.');
  if (a.status === 'removed') return say(c, 409, 'agent_removed', 'This agent was removed.');
  const companyId = await agentCompanyId(c.env, a);
  const agent = { role: a.role_key, company: companyId, tools: grantsOf(a.tool_grants_json).map((g) => g.tool) };
  const catalogue = await discoveryCatalogue(c.env, user, companyId);
  // D4538-p8 (#5968): stages 3 to 5's facts, for the skills that pass the cheap gate: #4667's preflight on the
  // agent's scope, the run path's agent refusals, the published version's quality evidence and this company's run measures.
  const { rules } = await effectiveBook(c.env, scope, a.role_key);
  const skills = await withDiscoveryEvidence(c.env, catalogue.skills, catalogue.rows, agent, {
    agent: a, scope, rules, companyId, output_kind: checked.request.output_kind, now: new Date(),
  });
  return c.json(discoverSkills(checked.request, agent, skills));
});

// ── Run cost (D4121, #4121) ─────────────────────────────────────────────────

const COST_LIST_MAX = 40;
/** A comma-separated list of skill uids from a query parameter (repeatable), or null when it is malformed. */
function uidsOf(c: C, key: string): string[] | null {
  const all = c.req.queries(key) ?? [];
  const out = all.flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean);
  if (out.length > COST_LIST_MAX || out.some((u) => !/^[a-f0-9]{32}$/.test(u))) return null;
  return [...new Set(out)];
}

/** The published skills these uids name that the caller may read, as pins at their current version; null when one is not. */
async function readablePins(c: C, user: User, uids: readonly string[]): Promise<Array<Pin & { uid: string }> | null> {
  const out: Array<Pin & { uid: string }> = [];
  for (const uid of uids) {
    const s = await c.env.DB.prepare('SELECT * FROM agent_skills WHERE uid = ?').bind(uid).first<SkillRow>();
    if (!s || s.status !== 'published' || !s.current_version || !(await mayRead(c.env, s, user))) return null;
    out.push({ uid, skill_id: s.id, version: s.current_version });
  }
  return out;
}

/** The personas live on a team, for the specialist hint (one not already there). */
async function teamPersonas(c: C, scope: Scope): Promise<Set<string>> {
  const [companyId, projectId] = scopeCols(scope);
  const rows = await all<{ persona_key: string | null }>(c.env,
    `SELECT persona_key FROM team_agents WHERE status <> 'removed' AND scope_kind = ? AND IFNULL(company_id, 0) = ? AND IFNULL(project_id, 0) = ?`,
    scope.kind, companyId ?? 0, projectId ?? 0);
  return new Set(rows.map((r) => r.persona_key).filter((k): k is string => !!k));
}

const shape = (e: Estimate) => (e.available ? { skills: e.skills, tokens_per_run: e.tokens_per_run, est_usd_per_run: e.est_usd_per_run } : null);
const THRESHOLDS = { max_skills: RUN_COST_CONFIG.specialistMaxSkills };
/** D8769: one run as `estimate` prices it: the instructions, a typical request and the dearest skill in; a typical proposal out; at what the sponsor pays. */
const BASIS = { request_tokens: RUN_COST_CONFIG.requestTokens, output_tokens: RUN_COST_CONFIG.outputTokens, priced_at: 'sponsor' } as const;

/**
 * The answer both estimate routes give, never a 0 for an unknown price. A run
 * carries one skill (#3954), so `tokens_per_run` / `est_usd_per_run` are the
 * dearest run (with its largest skill), `cheapest` the cheapest, `baseline` a
 * run with no skill, and `runs` a run with each skill, by its uid.
 */
async function costAnswer(c: C, input: {
  model: string; sponsorId: number; prompt: string; capMicro: number | null; before: Pin[]; after: Pin[]; scope: Scope; uids: Map<number, string>;
}) {
  const base = { model: input.model, sponsorId: input.sponsorId, systemPrompt: input.prompt, capMicro: input.capMicro };
  const after = await estimate(c.env, { ...base, pins: input.after });
  if (!after.available) return c.json({ available: false, reason: after.reason });
  const before = await estimate(c.env, { ...base, pins: input.before });
  const hint = await specialistHint(c.env, input.after.map((p) => p.skill_id), await teamPersonas(c, input.scope));
  return c.json({
    available: true,
    model: input.model,
    skills: after.skills,
    tokens_per_run: after.tokens_per_run,
    est_usd_per_run: after.est_usd_per_run,
    cheapest: after.cheapest,
    baseline: after.baseline,
    runs: after.runs.map((r) => ({ skill_uid: input.uids.get(r.skill_id) ?? null, tokens_per_run: r.tokens_per_run, est_usd_per_run: r.est_usd_per_run })),
    monthly_at_cap: after.monthly_at_cap,
    cap_usd: input.capMicro == null ? null : input.capMicro / 1_000_000,
    before: shape(before),
    delta: deltaOf(before, after),
    hint,
    thresholds: THRESHOLDS,
    // D8769 (#8769): what the figure assumes, so the page states its basis instead of restating these numbers.
    basis: BASIS,
  });
}

/**
 * D4121: what this agent costs per run, with `add` skills added and `remove`
 * skills taken off (uids, comma-separated). Any team member may read it.
 */
router.get('/agents/:uid/cost-estimate', async (c) => {
  const user = await requireAuth(c);
  const got = await readableAgent(c, user);
  if (!got) return say(c, 404, 'not_found', 'There is no such agent.');
  const { a, scope } = got;
  const add = uidsOf(c, 'add'); const remove = uidsOf(c, 'remove');
  if (!add || !remove) return say(c, 400, 'skills_invalid', `Name up to ${COST_LIST_MAX} skills by their ids.`);
  const pinned = await all<{ skill_id: number; version: number; uid: string }>(c.env,
    'SELECT l.skill_id, l.version, s.uid FROM agent_skill_links l JOIN agent_skills s ON s.id = l.skill_id WHERE l.agent_id = ? ORDER BY l.skill_id', a.id);
  const adding = await readablePins(c, user, add.filter((u) => !pinned.some((p) => p.uid === u)));
  if (!adding) return say(c, 404, 'skill_not_found', 'One of those skills is not one this agent can be given.');
  const before = pinned.map((p) => ({ skill_id: p.skill_id, version: p.version }));
  const after = [...pinned.filter((p) => !remove.includes(p.uid)).map((p) => ({ skill_id: p.skill_id, version: p.version })), ...adding.map((p) => ({ skill_id: p.skill_id, version: p.version }))];
  const { rules } = await effectiveBook(c.env, scope, a.role_key);
  const label = moduleOf(rules.works_in[0] ?? '')?.label ?? 'its modules';
  return costAnswer(c, {
    model: a.model_id, sponsorId: a.sponsor_user_id ?? user.id, prompt: systemPrompt(a, rules, scope, label),
    capMicro: a.monthly_cap_microusd, before, after, scope,
    uids: new Map([...pinned, ...adding].map((p) => [p.skill_id, p.uid])),
  });
});

/**
 * D4121: what an agent not yet added would cost per run (AG3): its model,
 * role, persona, skills and cap, as the Add-an-agent sheet has them.
 */
router.get('/:scope/:id/cost-estimate', async (c) => {
  const user = await requireAuth(c);
  const scope = await loadScope(c.env, c.req.param('scope'), c.req.param('id'));
  if (!scope) return say(c, 404, 'not_found', 'There is no such team.');
  if (!(await canRead(c.env, scope, user))) return say(c, 403, 'not_member', 'Only the team can see what its agents cost.');
  const model = c.req.query('model') ?? '';
  if (!model || modelRefusal(c.env, model)) return say(c, 422, 'model_not_offered', 'That model is not offered. Choose one from the list.');
  const role = roleOf(c.req.query('role') ?? '');
  if (!role) return say(c, 400, 'role_unknown', SKILL_MESSAGES.role_unknown);
  const personaKey = c.req.query('persona') ?? null;
  if (personaKey && !personaOf(personaKey)) return say(c, 400, 'persona_unknown', 'Choose one of the agents.');
  const capRaw = c.req.query('cap_microusd');
  const cap = capRaw == null || capRaw === '' ? null : Number(capRaw);
  if (cap != null && (!Number.isSafeInteger(cap) || cap <= 0)) return say(c, 400, 'cap_invalid', 'The monthly cap is a whole number of micro-dollars above zero.');
  const uids = uidsOf(c, 'skills');
  if (!uids) return say(c, 400, 'skills_invalid', `Name up to ${COST_LIST_MAX} skills by their ids.`);
  const pins = await readablePins(c, user, uids);
  if (!pins) return say(c, 404, 'skill_not_found', 'One of those skills is not one this agent can be given.');
  const { rules } = await effectiveBook(c.env, scope, role.key);
  const label = moduleOf(rules.works_in[0] ?? '')?.label ?? 'its modules';
  const draft = { role_key: role.key, persona_key: personaKey, first_name: null, last_name: null } as Pick<AgentRow, 'role_key' | 'persona_key' | 'first_name' | 'last_name'>;
  return costAnswer(c, {
    model, sponsorId: user.id, prompt: systemPrompt(draft, rules, scope, label), capMicro: cap,
    before: [], after: pins.map((p) => ({ skill_id: p.skill_id, version: p.version })), scope,
    uids: new Map(pins.map((p) => [p.skill_id, p.uid])),
  });
});

router.get('/skills/:uid/agents', async (c) => {
  const user = await requireAuth(c);
  const s = await skillByUid(c.env, c.req.param('uid'));
  if (!s || !(await mayRead(c.env, s, user))) return noSkill(c);
  const links = await all<AgentRow & { pinned: number }>(c.env,
    `SELECT a.*, l.version AS pinned FROM agent_skill_links l JOIN team_agents a ON a.id = l.agent_id
      WHERE l.skill_id = ? AND a.status <> 'removed' ORDER BY a.id LIMIT 500`, s.id);
  const agents = [];
  for (const a of links) {
    const scope = await scopeOfAgent(c.env, a);
    // A member sees only the agents of the teams they can read: never another company's.
    if (!scope || !(await canRead(c.env, scope, user))) continue;
    agents.push({ uid: a.uid, name: agentName(a), role_key: a.role_key, pinned_version: a.pinned, scope: await scopeLine(c.env, a) });
  }
  agents.sort((x, y) => String(x.scope.company_name ?? '').localeCompare(String(y.scope.company_name ?? ''))
    || String(x.scope.project_name ?? '').localeCompare(String(y.scope.project_name ?? '')) || x.name.localeCompare(y.name));
  return c.json({ agents });
});

/**
 * The live agents the caller might manage: of their companies (and their projects), their own projects; every agent for HQ's admin.
 * With a company chosen in the switcher (`active`), only that company's agents and those on a project with no company, as every
 * founder-ownership read narrows (`projectInActiveCompany`); null means no company chosen.
 */
async function candidateAgents(env: Env, user: User, active: number | null): Promise<AgentRow[]> {
  // D8768: every role. The roles a skill was written for only sort the list (natural fit, D4116).
  if (isAdmin(user)) {
    return all<AgentRow>(env, `SELECT * FROM team_agents WHERE status <> 'removed' ORDER BY id LIMIT 500`);
  }
  return all<AgentRow>(env,
    `SELECT a.* FROM team_agents a LEFT JOIN projects p ON p.id = a.project_id
      WHERE a.status <> 'removed'
        AND (a.company_id IN (SELECT company_id FROM user_company_links WHERE user_id = ?)
          OR p.company_id IN (SELECT company_id FROM user_company_links WHERE user_id = ?)
          OR p.founder_id = ?)
        AND (? IS NULL OR COALESCE(a.company_id, p.company_id) IS NULL OR COALESCE(a.company_id, p.company_id) = ?)
      ORDER BY a.id LIMIT 500`, user.id, user.id, user.founder_id ?? -1, active, active);
}

router.get('/skills/:uid/assignable', async (c) => {
  const user = await requireAuth(c);
  const s = await skillByUid(c.env, c.req.param('uid'));
  if (!s || !(await mayRead(c.env, s, user))) return noSkill(c);
  const current = !isUnpublished(s) ? await versionOf(c.env, s.id, s.current_version) : null;
  const tax = await taxonomy(c.env);
  const agents = [];
  for (const a of await candidateAgents(c.env, user, await activeCompanyFor(c, user))) {
    const scope = await scopeOfAgent(c.env, a);
    if (!scope || !(await canManage(c.env, scope, user))) continue;
    const pinned = await c.env.DB.prepare('SELECT version FROM agent_skill_links WHERE agent_id = ? AND skill_id = ?').bind(a.id, s.id).first<{ version: number }>();
    // A company skill is assignable only inside its company.
    if (s.scope === 'company' && s.company_id !== await agentCompanyId(c.env, a)) continue;
    // D8768: the one rule (`eligibilityOf`); a draft is `listed` for every agent, and fit only sorts.
    const eligibility = await eligibilityOf(c.env, a, s, { pinned: pinned?.version ?? null, category: tax.category });
    const blocked = eligibility.state === 'blocked' || eligibility.state === 'listed' || eligibility.state === 'unreadable'
      ? { code: eligibility.code, tool: eligibility.tool } : null;
    const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM agent_skill_links WHERE agent_id = ?').bind(a.id).first<{ n: number }>();
    // D4121: what a run with this skill would cost this agent over a run with none (#4224 draws it), never a 0 for an unknown price.
    let change: number | null = null;
    if (current) {
      const { rules } = await effectiveBook(c.env, scope, a.role_key);
      change = await skillRunChangeMicro(c.env, {
        model: a.model_id, sponsorId: a.sponsor_user_id ?? user.id,
        systemPrompt: systemPrompt(a, rules, scope, moduleOf(rules.works_in[0] ?? '')?.label ?? 'its modules'),
      }, { skill_id: s.id, version: s.current_version });
    }
    agents.push({
      uid: a.uid, name: agentName(a), role_key: a.role_key, skill_count: Number(count?.n ?? 0), assigned: !!pinned,
      blocked, eligibility, scope: await scopeLine(c.env, a),
      run_cost_change_microusd: change,
    });
  }
  return c.json({ agents, counts: countEligibility(agents.map((x) => x.eligibility.state)) });
});

router.post('/skills/:uid/assign', async (c) => {
  const user = await requireAuth(c);
  const s = await skillByUid(c.env, c.req.param('uid'));
  if (!s || !(await mayRead(c.env, s, user))) return noSkill(c);
  const b = await readBody(c);
  const list = Array.isArray(b?.agent_uids) ? b!.agent_uids : Array.isArray(b?.agents) ? b!.agents : null;
  if (!list || list.length < 1 || list.length > 100) return say(c, 400, 'body_invalid', 'Choose between 1 and 100 agents.');
  // Partial: each agent it can is written; each it cannot is named. One agent never refuses the call.
  const refused: Array<{ agent_uid: string; code: string; tool?: { key: string; label: string } }> = [];
  const targets: AgentRow[] = [];
  for (const uid of new Set(list.filter((x: unknown) => typeof x === 'string') as string[])) {
    const a = await agentByUid(c.env, uid);
    const scope = a && await scopeOfAgent(c.env, a);
    if (!a || !scope || a.status === 'removed' || !(await canRead(c.env, scope, user))) { refused.push({ agent_uid: uid, code: 'not_found' }); continue; }
    if (!(await canManage(c.env, scope, user))) { refused.push({ agent_uid: uid, code: 'not_manager' }); continue; }
    const pinned = await c.env.DB.prepare('SELECT version FROM agent_skill_links WHERE agent_id = ? AND skill_id = ?').bind(a.id, s.id).first<{ version: number }>();
    if (pinned) continue;
    const blocked = await attachCheck(c.env, a, s, s.current_version);
    if (blocked) { refused.push({ agent_uid: uid, code: blocked.code, ...(blocked.tool ? { tool: blocked.tool } : {}) }); continue; }
    targets.push(a);
  }
  const res = targets.length ? await c.env.DB.batch(targets.map((a) => c.env.DB.prepare(
    'INSERT INTO agent_skill_links (agent_id, skill_id, version, linked_by) VALUES (?, ?, ?, ?) ON CONFLICT (agent_id, skill_id) DO NOTHING',
  ).bind(a.id, s.id, s.current_version, user.id))) : [];
  const added = res.reduce((n, r) => n + Number(r?.meta?.changes ?? 0), 0);
  // D4534: one event per agent the skill was added to.
  for (const [i, a] of targets.entries()) {
    if (Number(res[i]?.meta?.changes ?? 0) > 0) await logSkillsChanged(c.env, a.id, user.id, { added: [{ uid: s.uid, version: s.current_version }], repinned: [], removed: [] });
  }
  return c.json({ added, refused, used_by: await usedBy(c.env, s.id) });
});

// ── Team coverage (A2) ──────────────────────────────────────────────────────

router.get('/:scope/:id/coverage', async (c) => {
  const user = await requireAuth(c);
  const scope = await loadScope(c.env, c.req.param('scope'), c.req.param('id'));
  if (!scope) return say(c, 404, 'not_found', 'There is no such team.');
  if (!(await canRead(c.env, scope, user))) return say(c, 403, 'not_member', 'Only the team can see its coverage.');
  const [companyId, projectId] = scopeCols(scope);
  const tax = await taxonomy(c.env);
  const rows = await all<{ taxonomy_json: string }>(c.env,
    `SELECT v.taxonomy_json FROM team_agents a
       JOIN agent_skill_links l ON l.agent_id = a.id
       JOIN agent_skill_versions v ON v.skill_id = l.skill_id AND v.version = l.version
      WHERE a.status <> 'removed' AND a.scope_kind = ? AND IFNULL(a.company_id, 0) = ? AND IFNULL(a.project_id, 0) = ?`,
    scope.kind, companyId ?? 0, projectId ?? 0);
  const agentAxes = axesOf(rows.flatMap((r) => versionTags(r)), tax.category);
  const people = await peopleAxes(c.env, await teamUserIds(c.env, scope.kind === 'company' ? { kind: 'company', id: scope.id } : { kind: 'project', id: scope.id, founder_id: scope.founder_id }));
  return c.json({
    axes: agentAxes.map((x) => ({ slug: x.slug, label: x.label, people_level: people.get(x.slug) ?? null, agent_level: x.level })),
  });
});

export default router;
