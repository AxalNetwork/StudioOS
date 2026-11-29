/**
 * Task #7 — Cloudflare Worker secrets management client.
 *
 * Thin wrapper around the Cloudflare API endpoints that manage Worker
 * script secrets. Used by the admin Integration Keys route to promote
 * admin-entered Client ID / Client Secret pairs into real Worker
 * secrets (so they live alongside the other env-pinned secrets and
 * `loadOauthCreds()`'s env-first lookup picks them up automatically
 * on the next isolate boot).
 *
 * Endpoints:
 *   PUT    /accounts/{account_id}/workers/scripts/{script}/secrets
 *           body: { name, text, type: 'secret_text' }
 *   DELETE /accounts/{account_id}/workers/scripts/{script}/secrets/{name}
 *
 * Required env (Worker secrets):
 *   - CLOUDFLARE_API_TOKEN     — scoped to `Workers Scripts: Edit`
 *   - CLOUDFLARE_ACCOUNT_ID    — 32-hex account UUID (reused from analytics)
 *   - CF_WORKER_SCRIPT_NAME    — defaults to 'studioos' (the prod script name)
 *                                on HQ; REQUIRED on a branch, see resolveConfig
 *
 * Never logs token values. Returns a structured result the caller maps
 * to a stable error code (`cloudflare_api_token_missing`,
 * `cf_api_forbidden`, `cf_api_failed`) for the UI toast.
 */
import { fetchWithTimeout } from '../util/fetchWithTimeout';
import type { Env } from '../types';
import { branchOf } from '../util/branch';

export interface CfSecretResult {
  ok: boolean;
  status: number;
  /** Stable error code for the route layer to surface to the UI. */
  code?: 'cloudflare_api_token_missing' | 'cf_api_forbidden' | 'cf_api_failed';
  /** Short human-readable detail (no token values, no secret values). */
  error?: string;
}

const CF_API_BASE = 'https://api.cloudflare.com/client/v4';

function resolveConfig(env: Env): { token: string; accountId: string; script: string } | { missing: true } {
  const e = env as unknown as Record<string, string | undefined>;
  const token = e.CLOUDFLARE_API_TOKEN;
  const accountId = e.CLOUDFLARE_ACCOUNT_ID;
  // D106 — THE `|| 'studioos'` FALLBACK IS GONE ON A BRANCH, and this is the
  // one leak on the list whose consequence is a write rather than a read. A
  // branch admin entering their own Google client secret on Integration Keys
  // calls this; with the fallback, an unset `CF_WORKER_SCRIPT_NAME` would
  // PUT that secret onto HQ's script — overwriting production's credential
  // with a subsidiary's, from a screen that reported success.
  //
  // HQ keeps the fallback because HQ is the script the fallback names, and
  // `wrangler.toml` has never had to set the var for the behaviour to be
  // right. A branch config always sets it (the generator writes
  // `CF_WORKER_SCRIPT_NAME = "studioos-<code>"`), so an unset value on a
  // branch means the config is not the generated one, and guessing is
  // exactly the wrong response to that.
  const onBranch = branchOf(env) !== null;
  const script = e.CF_WORKER_SCRIPT_NAME || (onBranch ? '' : 'studioos');
  if (!token || !accountId || !script) return { missing: true };
  return { token, accountId, script };
}

/**
 * D209 — the script a secret write from this Worker would land on, or `null`
 * when this Worker cannot write one (no token, no account id, or a branch with
 * no script name). Read by the topology page, which states that three screens
 * write Worker secrets through the Cloudflare API; asking `resolveConfig`
 * rather than re-deriving the script is what keeps the page from naming a
 * target the write would not use. Never returns a credential.
 */
export function secretWriteTarget(env: Env): string | null {
  const cfg = resolveConfig(env);
  return 'missing' in cfg ? null : cfg.script;
}

function classifyError(status: number, body: string): CfSecretResult {
  // Trim body to avoid leaking large responses into logs / audit rows.
  const detail = (body || '').slice(0, 300);
  if (status === 401 || status === 403) {
    return { ok: false, status, code: 'cf_api_forbidden', error: detail || 'Cloudflare API rejected the token (401/403).' };
  }
  return { ok: false, status, code: 'cf_api_failed', error: detail || `Cloudflare API call failed (${status}).` };
}

/**
 * Push a single Worker secret. Overwrites any existing value with the
 * same name. The Cloudflare API treats PUT as upsert.
 */
export async function setSecret(env: Env, name: string, value: string): Promise<CfSecretResult> {
  const cfg = resolveConfig(env);
  if ('missing' in cfg) {
    return {
      ok: false,
      status: 0,
      code: 'cloudflare_api_token_missing',
      error: 'CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID must be set as Worker secrets before integration keys can be promoted.',
    };
  }
  if (!name || !value) {
    return { ok: false, status: 0, code: 'cf_api_failed', error: 'secret name and value are required' };
  }
  let res: Response;
  try {
    res = await fetchWithTimeout(
      `${CF_API_BASE}/accounts/${encodeURIComponent(cfg.accountId)}/workers/scripts/${encodeURIComponent(cfg.script)}/secrets`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name, text: value, type: 'secret_text' }),
      },
    );
  } catch (e: any) {
    // Network / fetch failure — never includes a token value.
    return { ok: false, status: 0, code: 'cf_api_failed', error: `network: ${String(e?.message || e).slice(0, 200)}` };
  }
  const body = await res.text().catch(() => '');
  if (res.ok) {
    // A 200 IS NOT A WRITE. The Cloudflare v4 API answers HTTP 200 with
    // `{"success": false, "errors": [...]}` for a whole class of refusals,
    // so checking `res.ok` alone reports a green "saved" toast for a secret
    // that was never written — and the admin then spends their time
    // debugging the feature instead of the credential. Parse the envelope
    // and believe `success`, not the status line.
    //
    // A body that will not parse is treated as a PASS on purpose: the write
    // is far more likely to have landed than not, and failing closed on an
    // unparseable-but-2xx response would refuse working saves.
    try {
      const parsed = JSON.parse(body) as { success?: boolean; errors?: Array<{ code?: number; message?: string }> };
      if (parsed && parsed.success === false) {
        const first = Array.isArray(parsed.errors) ? parsed.errors[0] : null;
        const detail = first?.message ? String(first.message).slice(0, 200) : 'the API reported success:false with no message';
        return { ok: false, status: res.status, code: 'cf_api_failed', error: `cloudflare refused the write: ${detail}` };
      }
    } catch { /* unparseable 2xx — see above */ }
    return { ok: true, status: res.status };
  }
  return classifyError(res.status, body);
}

/**
 * Delete a single Worker secret by name. Treats 404 as success (the
 * secret is already absent — idempotent delete).
 */
export async function deleteSecret(env: Env, name: string): Promise<CfSecretResult> {
  const cfg = resolveConfig(env);
  if ('missing' in cfg) {
    return {
      ok: false,
      status: 0,
      code: 'cloudflare_api_token_missing',
      error: 'CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID must be set as Worker secrets before integration keys can be promoted.',
    };
  }
  if (!name) return { ok: false, status: 0, code: 'cf_api_failed', error: 'secret name is required' };
  let res: Response;
  try {
    res = await fetchWithTimeout(
      `${CF_API_BASE}/accounts/${encodeURIComponent(cfg.accountId)}/workers/scripts/${encodeURIComponent(cfg.script)}/secrets/${encodeURIComponent(name)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${cfg.token}` },
      },
    );
  } catch (e: any) {
    return { ok: false, status: 0, code: 'cf_api_failed', error: `network: ${String(e?.message || e).slice(0, 200)}` };
  }
  if (res.ok || res.status === 404) return { ok: true, status: res.status };
  const body = await res.text().catch(() => '');
  return classifyError(res.status, body);
}

/**
 * Mask a Client ID for safe display in the admin UI. Returns
 * `first4••••last4` when the value is at least 8 chars, otherwise
 * `null` (too short to mask meaningfully without leaking the whole
 * value).
 */
export function maskClientId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = String(raw);
  if (s.length < 8) return null;
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}
