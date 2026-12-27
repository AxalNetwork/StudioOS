/**
 * #1903 — the lease that serializes one connection's OAuth token refresh.
 *
 * HubSpot, Calendly, Carta, DocuSign and Salesforce each refresh behind a
 * lease on `<provider>:refresh:<uid>`. Each once wrote it to KV with
 * `expirationTtl: 30`, below Workers KV's 60-second minimum, so the `put`
 * threw, the `catch` swallowed it, and no caller ever held the lease: every
 * expired-token read polled D1 for ~3 s and then refreshed anyway, and
 * concurrent reads each refreshed. One helper now holds the logic so the
 * copies cannot drift apart again.
 *
 * D10556 (#10556): the lease is taken in the `AiGovernor` Durable Object
 * (`services/atomicLease.ts`), which applies its calls one at a time, so a
 * lease has one holder. KV could not say that: a verify read shows a caller
 * its own write, not another place's. The KV path remains only for a Worker
 * with no `AI_GOVERNOR` binding (unit tests, a local `wrangler dev` without
 * Durable Objects); every environment in wrangler.toml binds it.
 *
 * A lease ends after REFRESH_LEASE_TTL_S, so a token call slower than that can
 * still meet a second one. The providers' D1 re-checks around the lease stay.
 */
import type { Env } from '../types';
import { releaseNamedLease, takeNamedLease } from '../services/atomicLease';

/**
 * The lease only has to outlive one token call; a holder that dies mid-refresh
 * costs the others the 3-second poll, as it always did. 60 is also KV's
 * minimum TTL, for the path without the Durable Object.
 */
export const REFRESH_LEASE_TTL_S = 60;

export interface RefreshLease {
  /** Whether this caller holds the lease. */
  acquired: boolean;
  /** The lease could not be asked for, so nobody is known to hold it. `acquired` is then false. */
  unavailable: boolean;
  /** End the lease, only if this caller acquired it. Never throws. */
  release(): Promise<void>;
}

/** Take the lease named `key` for REFRESH_LEASE_TTL_S. Never throws: a lease that could not be asked for is not acquired. */
export async function acquireLease(env: Env, key: string): Promise<RefreshLease> {
  const holder = crypto.randomUUID();
  const atomic = Boolean(env.AI_GOVERNOR);
  let acquired = false;
  let unavailable = false;
  try {
    acquired = atomic
      ? (await takeNamedLease(env, key, holder, REFRESH_LEASE_TTL_S * 1000)).taken
      : await takeInKv(env, key, holder);
  } catch { unavailable = true; }
  return {
    acquired,
    unavailable,
    async release() {
      if (!acquired) return;
      try {
        if (atomic) await releaseNamedLease(env, key, holder);
        else await env.RATE_LIMITS.delete(key);
      } catch { /* the TTL clears it */ }
    },
  };
}

export const acquireRefreshLease = (env: Env, provider: string, uid: string): Promise<RefreshLease> =>
  acquireLease(env, `${provider}:refresh:${uid}`);

/** Best-effort: KV is eventually consistent, so two places can both believe they won. */
async function takeInKv(env: Env, key: string, holder: string): Promise<boolean> {
  if (await env.RATE_LIMITS.get(key)) return false;
  await env.RATE_LIMITS.put(key, holder, { expirationTtl: REFRESH_LEASE_TTL_S });
  return (await env.RATE_LIMITS.get(key)) === holder;
}
