/**
 * D10413 (#10413) — the `github.repos` and `vercel.deployments` readers: the repositories and the deployments
 * connected to the venture a run works on, for the CTO role. Both answer from rows the connectors already synced to D1.
 * Neither calls GitHub or Vercel.
 *
 * WHO. The agent's sponsor must be on the venture's team (`isTeamViewer`), as the other typed readers ask.
 *
 * WHICH CONNECTION. One that reads this venture now: its config names the project, it is enabled for the venture's
 * company, and its owner still belongs to that company (`projectEnabled`, companyScope.ts). With none, the answer is
 * `withheld` with the reason, never an empty list. A connection whose sign-in failed says since when, and its last
 * rows are still answered.
 *
 * WHAT IS LEFT OUT. A personal account's login: `github_repo_facts` stores `owner/name`, so a repository a personal
 * account owns, or whose owner is not recorded, is named without its owner, and a pull request says its number only.
 * Also contributors, branches, preview links, domains, build errors, and anything a repository or a build contains.
 */
import type { Env } from '../../types';
import { connectionOf, connectedDeployments } from '../vercel/buildReads';
import { isTeamViewer } from '../mercury/teamViewer';
import { coverageOf, sponsorOf, withheld, type ReadContext, type Withheld } from './reads';

export const REPOSITORY_LIMIT = 24;
export const DEPLOYMENT_LIMIT = 24;
const cut = (v: unknown, n = 100) => (v == null ? null : String(v).slice(0, n));

interface Connection { id: number; status: string; last_synced_at: string | null; last_error_at: string | null; config: Record<string, unknown> }

const CONNECTIONS = `SELECT i.id, i.status, i.last_synced_at, i.last_error_at, i.config_json
  FROM integrations i
  JOIN projects p ON p.id = ? AND p.deleted_at IS NULL
  JOIN integration_companies ic ON ic.integration_id = i.id AND ic.company_id = p.company_id AND ic.enabled = 1
  JOIN user_company_links ucl ON ucl.company_id = ic.company_id AND ucl.user_id = i.user_id
 WHERE i.provider_key = ? AND i.status <> 'disconnected' ORDER BY i.id`;

/** The provider's connections that read this venture now. */
async function connectionsFor(env: Env, provider: 'github' | 'vercel', projectId: number): Promise<Connection[]> {
  const { results } = await env.DB.prepare(CONNECTIONS).bind(projectId, provider).all<Omit<Connection, 'config'> & { config_json: string | null }>();
  return results.flatMap(({ config_json, ...row }) => {
    let config: unknown;
    try { config = JSON.parse(config_json || '{}'); } catch { return []; }
    if (!config || typeof config !== 'object' || Number((config as Record<string, unknown>).project_id) !== projectId) return [];
    return [{ ...row, config: config as Record<string, unknown> }];
  });
}

/** The venture a run is about when its sponsor may read what is connected to it, or why not. */
async function ventureOf(env: Env, c: ReadContext, what: string): Promise<number | Withheld> {
  if (!c.projectId) return withheld(`${what} are connected to a venture, and this run is about none.`);
  const who = await sponsorOf(env, c);
  if (!who || !(await isTeamViewer(env, { id: Number(who.id), founder_id: who.founder_id ?? null }, c.projectId))) {
    return withheld(`Only the venture's team reads its ${what.toLowerCase()}.`);
  }
  return c.projectId;
}

const FACTS = `SELECT integration_id, repository, owner_kind, licence, updated_at FROM github_repo_facts
 WHERE project_id = ? AND integration_id IN (SELECT value FROM json_each(?))`;
// `issue:owner/name#12`, `pull:owner/name#12` and `release:owner/name@99`: the ledger's own keys, counted by repository.
const COUNTS = `SELECT integration_id, kind, COUNT(*) AS n,
       lower(substr(external_id, instr(external_id, ':') + 1, instr(external_id, CASE kind WHEN 'release' THEN '@' ELSE '#' END) - instr(external_id, ':') - 1)) AS repository
  FROM connector_fed_items
 WHERE project_id = ? AND integration_id IN (SELECT value FROM json_each(?)) AND kind IN ('issue', 'pull_request', 'release')
 GROUP BY 1, 2, 4`;
const nameOnly = (repository: string) => repository.slice(repository.indexOf('/') + 1);

// Function declarations, not consts: `reads.ts` registers both while the modules are still loading each other.
export async function githubRepos(env: Env, c: ReadContext) {
  const projectId = await ventureOf(env, c, 'Repositories');
  if (typeof projectId !== 'number') return projectId;
  const connections = await connectionsFor(env, 'github', projectId);
  if (!connections.length) return withheld('No GitHub connection reads this venture, so no repository is on record.');
  // The connection's own choice is the list: a repository taken off it keeps its old facts row, and is not answered.
  const chosen = connections.flatMap((k) => (Array.isArray(k.config.repositories) ? k.config.repositories : [])
    .filter((r): r is string => typeof r === 'string' && r.includes('/')).map((repository) => ({ connection: k.id, repository })));
  if (!chosen.length) return withheld('GitHub is connected to this venture, and no repository is chosen on it yet.');

  const ids = JSON.stringify(connections.map((k) => k.id));
  const [facts, counts] = await Promise.all([
    env.DB.prepare(FACTS).bind(projectId, ids).all<{ integration_id: number; repository: string; owner_kind: string; licence: string | null; updated_at: string }>(),
    env.DB.prepare(COUNTS).bind(projectId, ids).all<{ integration_id: number; kind: string; repository: string; n: number }>(),
  ]);
  const key = (id: number, repository: string) => `${id}:${repository.toLowerCase()}`;
  const factOf = new Map(facts.results.map((f) => [key(f.integration_id, f.repository), f]));
  const countOf = new Map(counts.results.map((n) => [`${key(n.integration_id, n.repository)}:${n.kind}`, Number(n.n)]));
  // Two teammates may each connect the same repository: it is one, from the connection that has read it.
  const one = new Map<string, (typeof chosen)[number]>();
  for (const r of chosen) {
    const k = r.repository.toLowerCase(), had = one.get(k);
    if (!had || (!factOf.has(key(had.connection, k)) && factOf.has(key(r.connection, k)))) one.set(k, r);
  }
  const all = [...one.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, r]) => r);
  const records = all.slice(0, REPOSITORY_LIMIT).map((r) => {
    const f = factOf.get(key(r.connection, r.repository));
    // A count is a measured zero only once the repository was read; before that it is not recorded.
    const count = (kind: string) => countOf.get(`${key(r.connection, r.repository)}:${kind}`) ?? (f ? 0 : null);
    return {
      repository: cut(f?.owner_kind === 'organisation' ? r.repository : nameOnly(r.repository), 160),
      owner_kind: f?.owner_kind ?? null, licence: cut(f?.licence),
      ...(f && !f.licence ? { licence_note: 'No licence file' } : {}),
      issues: count('issue'), pull_requests: count('pull_request'), releases: count('release'), at: f?.updated_at ?? null,
      ...(f ? {} : { missing: ['owner_kind', 'licence', 'at'] }),
    };
  });
  return {
    records, coverage: coverageOf(records.length, all.length), connection: connectionOf(connections, false),
    at_note: '`at` is when Axal last read the repository, not when its code last changed.', source: 'github_repo_facts, connector_fed_items',
    ...(records.some((r) => r.missing) ? { missing_fields: ['owner_kind', 'licence', 'at'] } : {}),
  };
}

export async function vercelDeployments(env: Env, c: ReadContext) {
  const projectId = await ventureOf(env, c, 'Deployments');
  if (typeof projectId !== 'number') return projectId;
  const connections = await connectionsFor(env, 'vercel', projectId);
  if (!connections.length) return withheld('No Vercel connection reads this venture, so no deployment is on record.');
  const read = await connectedDeployments(env, projectId, connections.map((k) => k.id), DEPLOYMENT_LIMIT);
  if (!read.projects.length) return withheld('Vercel is connected to this venture, and has not brought any project yet.');
  return {
    projects: read.projects.map((p) => {
      const d = read.latest.get(p.vercel_project_id);
      return { name: cut(p.name), state: p.live_state, since: p.live_since ?? null, latest_production: d ? { state: d.state, at: d.created_at, commit: d.commit_sha ?? null } : null };
    }),
    records: read.recent.map((d) => ({
      ref: `deployment:${d.deployment_id}`, project: cut(d.name), target: d.target, state: d.state, at: d.created_at,
      commit: d.commit_sha ?? null, pull_request: d.pr_number ?? null,
    })),
    coverage: coverageOf(read.recent.length, read.total), connection: connectionOf(read.projects, true), source: 'vercel_projects, vercel_deployments',
  };
}
