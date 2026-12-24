/**
 * D8913 (#8913): an entry of the agent registry (D8080) deployed as a team agent, held to one manifest version.
 *
 *   offerableOf        what a manifest version may give a team copy, or why it may not be offered
 *   offerStatements    HQ offers one exact version, replacing the name's live offer; withdrawStatement ends it
 *   deployPlan         a team's deploy against the live offer: the capabilities, the PRs a day and the monthly cap
 *   deployStatements   the agent, its grants and its budget in one batch, only while that offer is still live
 *   manifestOf         the manifest a deployed copy is held to; null for an agent added the ordinary way
 *   beyondManifest     the names a grant would add past the manifest
 *   manifestRunTokens  a run whose text and answer would pass the manifest's tokens per run
 *
 * Nothing is deployable until a Super Admin offers it, and a changed manifest is a new version that must be offered
 * again. A capability is carried only when the manifest names it and a team agent may hold it (`CAPABILITY_CATALOGUE`):
 * the repository's own actions (`issue.write`, `ci.dispatch`, `code.enqueue`…) are never carried. A deployed copy is
 * checked against its grants even while HQ's enforcement is off (`agentCapabilities.ts`).
 */
import type { Env } from '../../types';
import { CAPABILITY_CATALOGUE, CAPABILITY_REASON_MAX, readCapabilityPolicy } from '../agentCapabilities';

type DbEnv = Pick<Env, 'DB'>;
export type Limits = { runtime: number | null; tokens: number | null; parallel_tasks: number | null; child_agents: number | null; prs: number | null };
export const LIMIT_KEYS = ['runtime', 'tokens', 'parallel_tasks', 'child_agents', 'prs'] as const;
export type Entry = {
  name: string; version: string; kind: 'platform' | 'venture'; status: 'live' | 'paused' | 'retired';
  capabilities: string[]; models: string[]; limits: Limits | null; superseded: boolean;
};
export type Offer = { id: number; name: string; version: string; max_cap_microusd: number; offered_by_user_id: number; offered_at: string; reason: string };
export type Problem = { ok: false; status: number; code: string; message: string; extra?: Record<string, unknown> };
const no = (status: number, code: string, message: string, extra?: Record<string, unknown>): Problem => ({ ok: false, status, code, message, extra });

const NAME = /^[a-z][a-z0-9-]{0,59}$/;
const VERSION = /^[0-9a-f]{12}$/;

/** The team capabilities a manifest's list covers, wildcards expanded, and the names a team agent can never hold. */
export function carriedCapabilities(names: readonly string[]): { carried: string[]; not_carried: string[] } {
  const carried = new Set<string>();
  const left: string[] = [];
  for (const n of names) {
    const hits = CAPABILITY_CATALOGUE.filter((c) => c.grantable && (n.endsWith('.*') ? c.domain === n.slice(0, -2) : c.name === n));
    if (hits.length) hits.forEach((c) => carried.add(c.name)); else left.push(n);
  }
  return { carried: [...carried].sort(), not_carried: left.sort() };
}

type EntryRow = { name: string; version: string; kind: Entry['kind']; status: Entry['status']; capabilities_json: string; models_json: string; limits_json: string | null; superseded_at: string | null };
const ENTRY_COLUMNS = 'name, version, kind, status, capabilities_json, models_json, limits_json, superseded_at';
const entryOf = (r: EntryRow): Entry => ({
  name: r.name, version: r.version, kind: r.kind, status: r.status, capabilities: JSON.parse(r.capabilities_json), models: JSON.parse(r.models_json),
  limits: r.limits_json == null ? null : JSON.parse(r.limits_json), superseded: r.superseded_at != null,
});

export async function entryAt(env: DbEnv, name: unknown, version: unknown): Promise<Entry | null> {
  if (typeof name !== 'string' || !NAME.test(name) || typeof version !== 'string' || !VERSION.test(version)) return null;
  const r = await env.DB.prepare(`SELECT ${ENTRY_COLUMNS} FROM agent_registry WHERE name = ? AND version = ?`).bind(name, version).first<EntryRow>();
  return r ? entryOf(r) : null;
}

/** May this version be deployed at all, and with which capabilities? The offer and the deploy both ask. */
export function offerableOf(e: Entry): { ok: true; carried: string[]; not_carried: string[]; limits: Limits } | Problem {
  if (e.superseded) return no(409, 'manifest_superseded', 'This version has been replaced by a newer manifest. Use the current one.');
  if (e.status !== 'live') return no(409, 'manifest_not_live', `This agent is ${e.status} in its manifest, so no copy can be deployed.`);
  if (!e.limits) return no(409, 'manifest_limits_unrecorded', 'This version’s limits were not recorded. Sync the registry again first.');
  if (e.limits.tokens === 0) return no(422, 'manifest_no_tokens', 'This agent’s manifest gives it no model tokens, so a team copy could not work.');
  const { carried, not_carried } = carriedCapabilities(e.capabilities);
  if (!carried.length) return no(422, 'manifest_nothing_to_grant', 'Nothing this agent’s manifest allows is something a team’s agent may do.');
  return { ok: true, carried, not_carried, limits: e.limits };
}

// ── HQ's offers ─────────────────────────────────────────────────────────────

const OFFER_COLUMNS = 'id, name, version, max_cap_microusd, offered_by_user_id, offered_at, reason';
export async function liveOffer(env: DbEnv, name: string): Promise<Offer | null> {
  return env.DB.prepare(`SELECT ${OFFER_COLUMNS} FROM agent_registry_offers WHERE name = ? AND withdrawn_at IS NULL`).bind(name).first<Offer>();
}

/** The live offers with their entries: what HQ reads, and (deployable ones only) what a team reads. */
export async function offersWithEntries(env: DbEnv): Promise<{ offer: Offer; entry: Entry }[]> {
  const rows = (await env.DB.prepare(
    `SELECT o.id, o.max_cap_microusd, o.offered_by_user_id, o.offered_at, o.reason, ${ENTRY_COLUMNS.split(', ').map((k) => `r.${k}`).join(', ')}
       FROM agent_registry_offers o JOIN agent_registry r ON r.name = o.name AND r.version = o.version
      WHERE o.withdrawn_at IS NULL ORDER BY o.name`,
  ).all<Offer & EntryRow>()).results ?? [];
  return rows.map((r) => ({
    offer: { id: r.id, name: r.name, version: r.version, max_cap_microusd: r.max_cap_microusd, offered_by_user_id: r.offered_by_user_id, offered_at: r.offered_at, reason: r.reason },
    entry: entryOf(r),
  }));
}

export const withdrawStatement = (env: DbEnv, name: string, by: number) =>
  env.DB.prepare('UPDATE agent_registry_offers SET withdrawn_at = CURRENT_TIMESTAMP, withdrawn_by_user_id = ? WHERE name = ? AND withdrawn_at IS NULL').bind(by, name);

/** One live offer per name: the old one is withdrawn by the same person in the same batch. */
export const offerStatements = (env: DbEnv, o: { name: string; version: string; max_cap_microusd: number; by: number; reason: string }) => [
  withdrawStatement(env, o.name, o.by),
  env.DB.prepare('INSERT INTO agent_registry_offers (name, version, max_cap_microusd, offered_by_user_id, reason) VALUES (?, ?, ?, ?, ?)')
    .bind(o.name, o.version, o.max_cap_microusd, o.by, o.reason),
];

// ── A team's deploy ─────────────────────────────────────────────────────────

export type DeployPlan = { ok: true; offer: Offer; entry: Entry; capabilities: string[]; prs_per_day_cap: number | null };

/**
 * `capabilities` left out is everything the offer carries; `prs_per_day_cap` left out is the manifest's. Either may be
 * narrower. Anything wider is refused by name, never trimmed.
 */
export async function deployPlan(env: DbEnv, b: Record<string, unknown>): Promise<DeployPlan | Problem> {
  if (typeof b.registry_name !== 'string' || !NAME.test(b.registry_name) || typeof b.registry_version !== 'string' || !VERSION.test(b.registry_version)) {
    return no(400, 'invalid_registry_entry', 'Name the registry entry and its version.');
  }
  const offer = await liveOffer(env, b.registry_name);
  if (!offer) return no(404, 'registry_not_offered', 'Axal VC HQ does not offer that agent to teams.');
  if (offer.version !== b.registry_version) return no(409, 'registry_version_changed', 'Axal VC HQ now offers another version of that agent. Reload it and try again.', { version: offer.version });
  const entry = await entryAt(env, offer.name, offer.version);
  if (!entry) return no(404, 'registry_not_offered', 'Axal VC HQ does not offer that agent to teams.');
  const may = offerableOf(entry);
  if (!may.ok) return may;
  // A copy's tools and skills are checked against its grants, which exist only once it does: they are added afterwards.
  if ((Array.isArray(b.tool_grants) && b.tool_grants.length) || (Array.isArray(b.skills) && b.skills.length)) {
    return no(422, 'add_after_deploy', 'Deploy the agent first, then give it skills. It cannot start with skills or tools.');
  }
  let capabilities = may.carried;
  if (b.capabilities !== undefined) {
    if (!Array.isArray(b.capabilities) || !b.capabilities.length || b.capabilities.length > 40 || b.capabilities.some((x) => typeof x !== 'string')) {
      return no(400, 'invalid_capabilities', 'Send the capabilities as a list of names.');
    }
    const beyond = (b.capabilities as string[]).find((n) => !may.carried.includes(n));
    if (beyond !== undefined) return no(422, 'beyond_manifest', `${beyond.slice(0, 60)} is more than this agent’s manifest allows.`, { capability: beyond.slice(0, 60) });
    capabilities = [...new Set(b.capabilities as string[])].sort();
  }
  const policy = await readCapabilityPolicy(env);
  if (!policy) return no(503, 'capability_unreadable', 'The agent capability policy could not be read. Nothing was done.');
  const outside = policy.ceiling ? capabilities.find((n) => !policy.ceiling!.includes(n)) : undefined;
  if (outside) return no(403, 'capability_not_offered', `The platform does not offer ${outside} to agents this month.`, { capability: outside });
  let prs = may.limits.prs;
  if (b.prs_per_day_cap !== undefined) {
    const v = b.prs_per_day_cap;
    if (!Number.isSafeInteger(v) || (v as number) < 0 || (v as number) > 1000) return no(400, 'invalid_budget', 'Pull requests a day is a whole number from 0 to 1000.');
    if (prs != null && (v as number) > prs) return no(422, 'beyond_manifest', `This agent’s manifest allows at most ${prs} pull requests a day.`, { limit: prs });
    prs = v as number;
  }
  return { ok: true, offer, entry, capabilities, prs_per_day_cap: prs };
}

/** HQ's most a month for a copy of this version: its latest offer's, live or withdrawn. Null when it was never offered. */
export async function maxCapOfCopy(env: DbEnv, name: string, version: string): Promise<number | null> {
  const r = await env.DB.prepare('SELECT max_cap_microusd FROM agent_registry_offers WHERE name = ? AND version = ? ORDER BY id DESC LIMIT 1')
    .bind(name, version).first<{ max_cap_microusd: number }>();
  return r ? Number(r.max_cap_microusd) : null;
}
export const capAboveOffer = (max: number) => no(422, 'cap_above_offer', `Axal VC HQ allows a monthly cap of at most $${(max / 1e6).toFixed(2)} for this agent.`, { max_cap_microusd: max });

export type NewCopy = {
  uid: string; scope_kind: 'company' | 'project'; company_id: number | null; project_id: number | null; role_key: string; persona_key: string;
  first_name: string | null; last_name: string | null; model_id: string; sponsor_id: number; monthly_cap_microusd: number;
};

/**
 * The copy, its grants and its budget together. The agent row is written only while the offer it was planned on is
 * live, so a withdrawal in between leaves nothing. HQ's offer is the authority for each grant, so the grant names the
 * Super Admin who offered it, never the sponsor.
 */
export function deployStatements(env: DbEnv, p: DeployPlan, a: NewCopy) {
  const reason = `Deployed from ${p.entry.name} ${p.entry.version}`.slice(0, CAPABILITY_REASON_MAX);
  return [
    env.DB.prepare(
      `INSERT INTO team_agents (uid, scope_kind, company_id, project_id, role_key, persona_key, first_name, last_name, model_id,
         tool_grants_json, sponsor_user_id, monthly_cap_microusd, created_by, registry_name, registry_version)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, name, version FROM agent_registry_offers WHERE id = ? AND withdrawn_at IS NULL`,
    ).bind(a.uid, a.scope_kind, a.company_id, a.project_id, a.role_key, a.persona_key, a.first_name, a.last_name, a.model_id,
      a.sponsor_id, a.monthly_cap_microusd, a.sponsor_id, p.offer.id),
    ...p.capabilities.map((name) => env.DB.prepare(
      'INSERT INTO agent_capabilities (agent_id, capability, granted_by, grant_reason) SELECT id, ?, ?, ? FROM team_agents WHERE uid = ?',
    ).bind(name, p.offer.offered_by_user_id, reason, a.uid)),
    env.DB.prepare('INSERT INTO agent_budgets (agent_id, prs_per_day_cap, set_by) SELECT id, ?, ? FROM team_agents WHERE uid = ?')
      .bind(p.prs_per_day_cap, p.offer.offered_by_user_id, a.uid),
  ];
}

// ── Holding a copy to its manifest ──────────────────────────────────────────

type Bound = { registry_name?: string | null; registry_version?: string | null };
export const isDeployed = (a: Bound): boolean => a.registry_name != null;

/** The manifest version a copy is held to; null for an ordinary agent. A copy whose version is gone throws: it is never treated as ordinary. */
export async function manifestOf(env: DbEnv, a: Bound): Promise<Entry | null> {
  if (!isDeployed(a)) return null;
  const e = await entryAt(env, a.registry_name, a.registry_version);
  if (!e) throw new Error('registry_version_missing');
  return e;
}

/** The first name a grant would add past the manifest, or null. */
export const beyondManifest = (e: Entry, names: readonly string[]): string | null => {
  const { carried } = carriedCapabilities(e.capabilities);
  return names.find((n) => !carried.includes(n)) ?? null;
};

/** The manifest's tokens per run against this run's whole text (four characters a token) and its longest answer. */
export async function manifestRunTokens(env: DbEnv, a: Bound, characters: number, answerTokens: number): Promise<Problem | null> {
  const e = await manifestOf(env, a);
  const limit = e?.limits?.tokens;
  if (limit == null) return null;
  const wanted = Math.ceil(characters / 4) + answerTokens;
  return wanted > limit ? no(402, 'manifest_run_limit', `This run could use ${wanted} tokens. This agent’s manifest allows ${limit} in one run.`, { limit }) : null;
}
