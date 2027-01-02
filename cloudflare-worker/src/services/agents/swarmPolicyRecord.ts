/**
 * D5586 part 6 (#5586): the coordinator's caps and each venture's swarm policy, read from their D1 records (the owner's
 * answer D1, 2026-11-28): `swarm_provider_caps` and `swarm_venture_policies`. Read-only: nothing in the Worker writes
 * either table; the quota screen will, once its canvas (#8832) lands.
 *
 * EMPTY ROWS ADMIT NOTHING.
 *   - A provider or `provider:region` with no cap row gets no entry in `AdmissionLimits`, which #5570 reads as 0.
 *   - A venture with no policy row reads as `none`, with `closedPolicy`: no modality, 0 concurrency, a 0 budget and a 0
 *     quota, so `swarm.request` refuses `modality_not_allowed` and `promote` admits nothing.
 *   - A row that does not read whole (a modality entry that does not parse, a provider outside `PROVIDERS`) is
 *     `unavailable`, never read in part, and admits nothing either.
 *   - A statement that fails is `unavailable`: the caps fall back to the base limits (no provider cap, so no compute
 *     lease is admitted), and a venture's policy is not assumed.
 *
 * Every policy statement is bound to the venture's tenant and company; the caps are coordinator-wide (D5586-p3 §2).
 */
import type { Env } from '../../types';
import { PROVIDERS, type Provider } from './workspaceSpec';
import type { AdmissionLimits } from './workspaceAdmission';
import { readStorageUsed } from './swarmStorage';
import { MODALITIES, ventureKey, type Modality, type ModalityPolicy, type VenturePolicy } from './swarmAdmission';

export type Venture = { tenant_id: number; company_id: number };
export type CapRow = { provider: string; region: string; max_running: number };
export type PolicyRow = {
  tenant_id: number; company_id: number; halted: number; max_concurrent: number; max_waiting: number; modalities_json: string;
  render_budget_microusd: number; storage_quota_bytes: number; render_approval_required: number;
};
export type PolicyRead = { state: 'recorded'; policy: VenturePolicy } | { state: 'none'; policy: VenturePolicy } | { state: 'unavailable' };
export type CapsRead = { state: 'recorded' | 'none'; limits: AdmissionLimits; caps: number } | { state: 'unavailable'; limits: AdmissionLimits; caps: 0 };

const whole = (n: unknown, min = 0) => Number.isSafeInteger(n) && (n as number) >= min;
const REGION = /^[a-z][a-z0-9-]{1,31}$/;
const MODEL = /^[\w@.:/-]{1,120}$/;

/** A venture with no record: nothing is allowed, nothing has room. */
export const closedPolicy = (v: Venture): VenturePolicy => Object.freeze({
  tenant_id: v.tenant_id, company_id: v.company_id, halted: false, max_concurrent: 0, max_waiting: 0,
  modalities: Object.freeze({}), render_budget_microusd: 0, storage_quota_bytes: 0, render_approval_required: true,
});

/**
 * The caps rows over `base`. Each row sets a provider's cap (region '') or a `provider:region` pair's. A row that does
 * not read is skipped, which leaves its provider or pair at no cap (admits nothing), never at a guess.
 */
export function limitsFromCaps(base: AdmissionLimits, rows: readonly CapRow[]): { limits: AdmissionLimits; caps: number } {
  const provider: Partial<Record<Provider, number>> = {};
  const region: Record<string, number> = {};
  let caps = 0;
  for (const r of rows) {
    if (!r || !(PROVIDERS as readonly string[]).includes(r.provider) || !whole(r.max_running)) continue;
    if (r.region === '') provider[r.provider as Provider] = r.max_running;
    else if (typeof r.region === 'string' && REGION.test(r.region)) region[`${r.provider}:${r.region}`] = r.max_running;
    else continue;
    caps++;
  }
  return { limits: Object.freeze({ ...base, per_provider_running: Object.freeze(provider), per_region_running: Object.freeze(region) }), caps };
}

/** The coordinator's caps from `swarm_provider_caps`. A failed read keeps `base`'s caps and says `unavailable`. */
export async function readSwarmCaps(env: Partial<Pick<Env, 'DB'>> | undefined, base: AdmissionLimits): Promise<CapsRead> {
  if (!env?.DB) return { state: 'unavailable', limits: base, caps: 0 };
  try {
    const { results } = await env.DB.prepare('SELECT provider, region, max_running FROM swarm_provider_caps ORDER BY provider, region').all<CapRow>();
    const { limits, caps } = limitsFromCaps(base, results ?? []);
    return { state: caps > 0 ? 'recorded' : 'none', limits, caps };
  } catch {
    return { state: 'unavailable', limits: base, caps: 0 };
  }
}

function modalityPolicy(v: unknown): ModalityPolicy | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { max_concurrent, providers, models } = v as Record<string, unknown>;
  if (!whole(max_concurrent) || (max_concurrent as number) > 1000 || !Array.isArray(providers) || !Array.isArray(models)) return null;
  if (!providers.every(p => (PROVIDERS as readonly unknown[]).includes(p)) || new Set(providers).size !== providers.length) return null;
  if (!models.every(m => typeof m === 'string' && MODEL.test(m)) || new Set(models).size !== models.length) return null;
  return Object.freeze({ max_concurrent: max_concurrent as number, providers: Object.freeze([...providers]) as readonly Provider[], models: Object.freeze([...models]) as readonly string[] });
}

/** One row as a `VenturePolicy`, or null when any part of it does not read (the whole row is then `unavailable`). */
export function policyFromRow(row: PolicyRow, v: Venture): VenturePolicy | null {
  if (!row || row.tenant_id !== v.tenant_id || row.company_id !== v.company_id) return null;
  if (![0, 1].includes(row.halted) || ![0, 1].includes(row.render_approval_required)) return null;
  if (!whole(row.max_concurrent) || !whole(row.max_waiting) || !whole(row.render_budget_microusd) || !whole(row.storage_quota_bytes)) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(row.modalities_json); } catch { return null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const modalities: Partial<Record<Modality, ModalityPolicy>> = {};
  for (const [k, raw] of Object.entries(parsed as Record<string, unknown>)) {
    if (!(MODALITIES as readonly string[]).includes(k)) return null;
    const m = modalityPolicy(raw);
    if (!m) return null;
    modalities[k as Modality] = m;
  }
  return Object.freeze({
    tenant_id: v.tenant_id, company_id: v.company_id, halted: row.halted === 1,
    max_concurrent: row.max_concurrent, max_waiting: row.max_waiting, modalities: Object.freeze(modalities),
    render_budget_microusd: row.render_budget_microusd, storage_quota_bytes: row.storage_quota_bytes,
    render_approval_required: row.render_approval_required === 1,
  });
}

/** One venture's policy. `none` carries `closedPolicy`; `unavailable` carries nothing, so no caller can admit on it. */
export async function readVenturePolicy(env: Partial<Pick<Env, 'DB'>> | undefined, v: Venture): Promise<PolicyRead> {
  if (!env?.DB || !whole(v?.tenant_id, 1) || !whole(v?.company_id, 1)) return { state: 'unavailable' };
  let row: PolicyRow | null;
  try {
    row = await env.DB.prepare(`SELECT tenant_id, company_id, halted, max_concurrent, max_waiting, modalities_json,
      render_budget_microusd, storage_quota_bytes, render_approval_required
      FROM swarm_venture_policies WHERE tenant_id = ? AND company_id = ?`)
      .bind(v.tenant_id, v.company_id).first<PolicyRow>();
  } catch {
    return { state: 'unavailable' };
  }
  if (!row) return { state: 'none', policy: closedPolicy(v) };
  const policy = policyFromRow(row, v);
  return policy ? { state: 'recorded', policy } : { state: 'unavailable' };
}

/**
 * The policies of several ventures, keyed by `ventureKey`, in the shape `swarm.promote` takes. A venture whose policy is
 * `unavailable` is left out, and `promote` admits nothing for a venture that is not in the map. Storage use is
 * `readStorageUsed` (part 8), read only under a recorded policy; null keeps a ticket that needs storage waiting
 * `storage_unverified`.
 */
export async function readPromotePolicies(env: Partial<Pick<Env, 'DB'>> | undefined, ventures: readonly Venture[]):
  Promise<Record<string, { policy: VenturePolicy; storage_used_bytes: number | null }>> {
  const out: Record<string, { policy: VenturePolicy; storage_used_bytes: number | null }> = {};
  const seen = new Set<string>();
  for (const v of ventures) {
    const key = ventureKey(v);
    if (seen.has(key)) continue;
    seen.add(key);
    const r = await readVenturePolicy(env, v);
    if (r.state !== 'unavailable') out[key] = { policy: r.policy, storage_used_bytes: r.state === 'recorded' ? await readStorageUsed(env, v) : null };
  }
  return out;
}
