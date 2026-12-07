/**
 * D9191 (#9191): the Worker's configuration flags, moved off the public `GET /api/health`. Which bindings, GitHub-sync
 * settings and OAuth connectors are configured: booleans and catalogue keys only, never an env var name, a value or a
 * client id. Served by `routes/health_detail.ts` to a Super Admin or the release check, never to an anonymous caller.
 */
import type { Env } from '../types';
import { REGISTRY, getProviderImpl, readinessOf } from '../integrations/registry';

/**
 * D751 T9 (#1921): each OAuth connector the catalogue offers (oauth2, an implementation, not coming soon), read from
 * the same REGISTRY, mapped to T1's readiness: true set, false unset, null unreadable. Never throws.
 */
export async function connectorsOauth(env: Env): Promise<Record<string, boolean | null>> {
  const offered = REGISTRY.filter((p) => p.auth_type === 'oauth2' && p.status !== 'coming_soon' && getProviderImpl(p.key));
  const values = await Promise.all(offered.map((p) => readinessOf(env, p).then((r) => r ?? null, () => null)));
  return Object.fromEntries(offered.map((p, i) => [p.key, values[i]]));
}

/** The flags the public probe carried before D9191, in the same shape. */
export async function healthDetail(env: Env) {
  return {
    bindings: {
      db: !!env.DB,
      kv_tokens: !!env.TOKENS,
      kv_rate_limits: !!env.RATE_LIMITS,
      durable_pipeline: !!(env as any).PIPELINE_ROOM,
      durable_onboarding: !!(env as any).ONBOARDING_CHAT,
    },
    // Task #9: ticket↔GitHub sync config presence (flags only, no values).
    github_sync: {
      token: !!env.GITHUB_ACCESS_TOKEN,
      repo: !!(env.GITHUB_REPO_OWNER && env.GITHUB_REPO_NAME),
      webhook_secret: !!env.GITHUB_WEBHOOK_SECRET,
    },
    connectors_oauth: await connectorsOauth(env),
  };
}
