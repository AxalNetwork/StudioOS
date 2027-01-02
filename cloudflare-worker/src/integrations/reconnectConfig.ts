/**
 * #11226 (D11226): the settings a member keeps when they connect again.
 *
 * Connecting again updates the same row. What the provider just said (its account, its host, what it granted)
 * replaces what was stored; what the member chose stays. The two settings every connector has always stay. A
 * provider's own settings name things in one account (a pipeline, a stage, a Page), so they stay only when the
 * member signed in to the same account. GitHub repositories and Vercel projects are checked against the new grant
 * instead: the ones it no longer reaches are dropped, and the connection's log says so.
 */
import type { ConnectResult, IntegrationRow } from './registry';

type Config = Record<string, unknown>;
export interface ReconnectConfig {
  config: Config;
  /** One sentence for the connection's log when something the member chose was not kept; null when all of it was. */
  note: string | null;
}

/** What every connector keeps (`validateConnectorSettings`). */
const COMMON = ['sync_frequency', 'send_modes'] as const;
/** What each provider's own settings are: its `validateConfig` keys, and the ones its own route saves. */
const PROVIDER_KEYS: Readonly<Record<string, readonly string[]>> = {
  hubspot: ['pipeline_id', 'pipeline_label', 'dealstage_map'],
  salesforce: ['stage_map', 'field_map'],
  stripe: ['project_id'],
  calendly: ['booking_url', 'default_event_type_uri', 'default_event_type_name'],
  carta: ['issuer_id', 'issuer_name', 'project_id'],
  facebook: ['pages_by_company'],
};

const pick = (from: Config, keys: readonly string[]): Config =>
  Object.fromEntries(keys.filter((k) => Object.hasOwn(from, k)).map((k) => [k, from[k]]));
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);
const configOf = (raw: string | null | undefined): Config => {
  try { return JSON.parse(raw || '{}') ?? {}; } catch { return {}; }
};

/** GitHub: the chosen repositories the new grant still reaches, under the names GitHub gives them now. */
async function githubChoice(stored: Config, result: ConnectResult): Promise<ReconnectConfig> {
  const chosen = strings(stored.repositories);
  const base = pick(stored, ['project_id']);
  if (!chosen.length) return { config: base, note: null };
  const token = typeof result.credentials.access_token === 'string' ? result.credentials.access_token : '';
  const installations = Array.isArray(result.config?.installations) ? result.config.installations as number[] : [];
  let kept = chosen;
  try {
    const { accessibleRepositories } = await import('./providers/github');
    const reach = new Map((await accessibleRepositories(token, installations)).map((r) => [r.full_name.toLowerCase(), r.full_name]));
    kept = chosen.flatMap((name) => reach.get(name.toLowerCase()) ?? []);
  } catch { /* GitHub did not list them: the choice stays, and the next sync says what it cannot read */ }
  const marks = new Map(Object.entries(stored.synced_with ?? {}).map(([name, mark]) => [name.toLowerCase(), mark]));
  const synced = Object.fromEntries(kept.filter((name) => marks.has(name.toLowerCase())).map((name) => [name, marks.get(name.toLowerCase())]));
  const lost = chosen.filter((name) => !kept.some((k) => k.toLowerCase() === name.toLowerCase()));
  return {
    config: { ...base, repositories: kept, ...(Object.keys(synced).length ? { synced_with: synced } : {}) },
    note: lost.length ? `GitHub no longer grants ${lost.join(', ')}, so ${lost.length === 1 ? 'it was' : 'they were'} removed from the repositories to sync.` : null,
  };
}

/** Vercel: the chosen projects the new installation still reaches. A new install is a new id, so there is no account to compare. */
async function vercelChoice(stored: Config, result: ConnectResult): Promise<ReconnectConfig> {
  const chosen = strings(stored.projects);
  const base = pick(stored, ['project_id']);
  if (!chosen.length) return { config: base, note: null };
  const c = result.credentials;
  try {
    const { reachableProjects } = await import('./providers/vercel');
    const reach = await reachableProjects({
      access_token: String(c.access_token), configuration_id: String(c.configuration_id), team_id: typeof c.team_id === 'string' ? c.team_id : null,
    });
    const known = reach.projects.map((p) => p.id);
    const kept = chosen.filter((id) => known.includes(id));
    const lost = chosen.length - kept.length;
    return {
      config: { ...base, projects: kept, known_projects: known },
      note: lost ? `Vercel no longer grants ${lost} of the chosen projects, so ${lost === 1 ? 'it was' : 'they were'} removed.` : null,
    };
  } catch {
    return { config: { ...base, projects: chosen, known_projects: strings(stored.known_projects) }, note: null };
  }
}

/** The config to store when `existing` is connected again with `result`. */
export async function reconnectConfig(
  providerKey: string, existing: Pick<IntegrationRow, 'config_json' | 'external_account_id'>, result: ConnectResult,
): Promise<ReconnectConfig> {
  const stored = configOf(existing.config_json);
  const fresh = result.config ?? {};
  const common = pick(stored, COMMON);
  if (providerKey === 'github' || providerKey === 'vercel') {
    const own = await (providerKey === 'github' ? githubChoice : vercelChoice)(stored, result);
    return { config: { ...fresh, ...own.config, ...common }, note: own.note };
  }
  const own = pick(stored, PROVIDER_KEYS[providerKey] ?? []);
  const before = existing.external_account_id, now = result.external_account_id;
  const moved = (!!before && !!now && String(before) !== String(now)) || stored.audience !== fresh.audience;
  if (moved) {
    return { config: { ...fresh, ...common }, note: Object.keys(own).length ? 'This is a different account, so the settings that belonged to the last one were not kept.' : null };
  }
  // Calendly's link is its own until the member changes it: an unchanged one follows the account's new address.
  if (own.booking_url === stored.scheduling_url) delete own.booking_url;
  return { config: { ...fresh, ...own, ...common }, note: null };
}
