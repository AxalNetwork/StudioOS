/**
 * D11104 (#11104): one Super Admin switch per connected provider. While a provider's switch is thrown, nothing
 * here opens a customer's stored credentials for it, so no request on a customer's behalf reaches it.
 *
 * THE STORE is the operator switches' (services/operatorSwitches.ts, migration 283) and its KV mirror
 * (services/emergencySwitches.ts), under `provider_off:<provider key>`. No second store.
 *
 * WHERE IT IS ASKED:
 *   - `decryptCredentials` (integrations/secrets.ts), by the connection's uid. Every provider kept in `integrations`
 *     reads its token there, so a provider added later is covered with no line of its own.
 *   - The paths that reach a provider with no stored connection yet: connect, sign-in start and callback, webhooks.
 *   - Google's and Microsoft's token endpoints, whose grants live in tables of their own.
 *   - The scheduled syncs' `scheduledConnectorEnabled`, so a paused connection is skipped, not marked failed.
 *
 * WHEN THE STORES CANNOT BE READ. A throw in either half holds, and a half that was read once keeps its last reading.
 * With neither ever read, the provider keeps working, as Eadwyn does (services/advisor/rollout.ts): nobody has decided
 * to stop it. A connection whose provider cannot be looked up is refused, because then no switch can be checked.
 */
import type { Env } from '../types';
import { bindingKey } from '../util/schemaBootstrap';
import { emergencyThrown, readEmergencySwitch } from './emergencySwitches';
import { readOperatorSwitches, type ProviderSwitchKey } from './operatorSwitches';

export const PROVIDER_SWITCH_PREFIX = 'provider_off:';
export const providerSwitchKey = (provider: string): ProviderSwitchKey => `provider_off:${provider}`;

/** Two registry rows can share one grant. A switch on either stops both: they hold one token between them. */
export const GOOGLE_GRANT_KEYS: readonly string[] = ['google_calendar', 'google_workspace'];
const switchesOver = (provider: string): readonly string[] => (GOOGLE_GRANT_KEYS.includes(provider) ? GOOGLE_GRANT_KEYS : [provider]);

/** What a member reads. It says who paused it and that nothing of theirs is wrong or lost. */
export const pausedSentence = (name: string): string =>
  `Axal has paused ${name} for every customer. Nothing is wrong with your connection, and it is kept. Nothing is sent to ${name} until Axal turns it back on.`;

/** Thrown where a paused provider's credentials would have been opened. */
export class ProviderPausedError extends Error {
  readonly code = 'provider_paused';
  readonly provider: string;
  constructor(provider: string) {
    super(pausedSentence('this provider'));
    this.name = 'ProviderPausedError';
    this.provider = provider;
  }
}

/** Is this provider switched off by HQ. The KV mirror is asked first, so a throw holds with D1 down. */
export async function providerPaused(env: Env, provider: string, opts: { now?: number } = {}): Promise<boolean> {
  const keys = switchesOver(provider).map(providerSwitchKey);
  for (const key of keys) if (emergencyThrown(await readEmergencySwitch(env, key, opts))) return true;
  if (!bindingKey(env)) return false; // no database bound: no switch is stored
  const stored = await readOperatorSwitches(env, opts);
  return stored.readable && keys.some((key) => stored.rows.get(key)?.thrown === true);
}

export async function assertProviderRunning(env: Env, provider: string): Promise<void> {
  if (await providerPaused(env, provider)) throw new ProviderPausedError(provider);
}

/** A connection's uid never changes provider, so one lookup per isolate and database is enough. */
const providerByUid = new WeakMap<object, Map<string, string>>();
const UID_CACHE_MAX = 2000;

/**
 * Refuse to open a paused provider's credentials. A uid with no row is a connection still being made, or one kept in
 * another table: its own path asks. A lookup that fails is refused.
 */
export async function assertConnectionRunning(env: Env, uid: string): Promise<void> {
  const binding = bindingKey(env);
  if (!binding) return; // no database bound: no connection is stored
  let known = providerByUid.get(binding);
  if (!known) { known = new Map(); providerByUid.set(binding, known); }
  let provider = known.get(uid);
  if (!provider) {
    const row = await env.DB.prepare('SELECT provider_key FROM integrations WHERE uid = ?').bind(uid).first<{ provider_key: string }>();
    if (!row?.provider_key) return;
    provider = String(row.provider_key);
    if (known.size >= UID_CACHE_MAX) known.clear();
    known.set(uid, provider);
  }
  await assertProviderRunning(env, provider);
}
