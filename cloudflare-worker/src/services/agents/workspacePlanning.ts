import { holds, type AdmissionLimits, type AdmissionSlot, type AdmissionState } from './workspaceAdmission';
import { PROVIDERS, type Provider } from './workspaceSpec';

const ROW_LIMIT = 50;
const counts = () => ({ admitted: 0, waiting: 0, reconciling: 0 });
type Counts = ReturnType<typeof counts>;
type Region = Counts & { region: string; cap: number | null };

export function planningLease(slot: AdmissionSlot) {
  return {
    run_uid: slot.run_uid, tenant_id: slot.tenant_id, provider: slot.provider, region: slot.region,
    state: slot.state, enqueued_at: slot.enqueued_at, admitted_at: slot.admitted_at, lease_expires_at: slot.lease_expires_at,
    reserve_microusd: slot.compute_reserve_microusd,
    charged_microusd: slot.settlement?.charged_microusd ?? null,
    measured: slot.settlement?.measured ?? null,
  };
}

export function workspacePlanning(state: AdmissionState, limits: AdmissionLimits) {
  const totals = counts();
  const tenants = new Map<number, Counts & { oldest_wait_at: number | null }>();
  const regions = new Map<Provider, Map<string, Region>>(PROVIDERS.map(provider => [provider, new Map()]));
  const queued: AdmissionSlot[] = [];
  let oldestWait: number | null = null;
  for (const provider of PROVIDERS) {
    const providerRegions = regions.get(provider)!;
    for (const [key, cap] of Object.entries(limits.per_region_running)) {
      if (!key.startsWith(provider + ':')) continue;
      const region = key.slice(provider.length + 1);
      providerRegions.set(region, { region, cap, ...counts() });
    }
  }

  for (const slot of Object.values(state.slots)) {
    if (!holds(slot) && slot.state !== 'waiting') continue;
    const field = slot.state as keyof Counts;
    totals[field]++;
    const tenant = tenants.get(slot.tenant_id) ?? { ...counts(), oldest_wait_at: null };
    tenant[field]++;
    tenants.set(slot.tenant_id, tenant);
    const providerRegions = regions.get(slot.provider)!;
    const region = providerRegions.get(slot.region) ?? { region: slot.region, cap: null, ...counts() };
    region[field]++;
    providerRegions.set(slot.region, region);
    if (field === 'waiting') {
      oldestWait = Math.min(oldestWait ?? slot.enqueued_at, slot.enqueued_at);
      tenant.oldest_wait_at = Math.min(tenant.oldest_wait_at ?? slot.enqueued_at, slot.enqueued_at);
    }
    if (field !== 'admitted') queued.push(slot);
  }

  const providers = PROVIDERS.map(provider => {
    const all = [...regions.get(provider)!.values()];
    const cap = limits.per_provider_running[provider] ?? null;
    const summary = counts();
    let regionalCap = 0;
    for (const region of all) {
      regionalCap += region.cap ?? 0;
      summary.admitted += region.admitted;
      summary.waiting += region.waiting;
      summary.reconciling += region.reconciling;
    }
    return {
      provider, cap, ...summary, effective_cap: Math.min(cap ?? 0, regionalCap),
      region_count: all.length,
      regions: all.sort((a, b) => a.region.localeCompare(b.region)).slice(0, ROW_LIMIT),
    };
  });
  return {
    ...totals, held: totals.admitted + totals.reconciling, oldest_wait_at: oldestWait,
    effective_cap: providers.reduce((sum, provider) => sum + provider.effective_cap, 0),
    limits: {
      halted: limits.halted, per_tenant_running: limits.per_tenant_running,
      per_tenant_waiting: limits.per_tenant_waiting, max_waiting: limits.max_waiting,
    },
    providers,
    tenant_count: tenants.size,
    tenants: [...tenants].sort(([a], [b]) => a - b).slice(0, ROW_LIMIT).map(([tenant_id, summary]) => ({ tenant_id, ...summary })),
    queue_count: queued.length,
    queue: queued.sort((a, b) => a.sequence - b.sequence).slice(0, ROW_LIMIT).map(slot => {
      const provider = providers.find(row => row.provider === slot.provider)!;
      const region = regions.get(slot.provider)!.get(slot.region)!;
      const quota = provider.cap == null || region.cap == null ? 'unset'
        : provider.admitted + provider.reconciling >= provider.cap || region.admitted + region.reconciling >= region.cap ? 'full' : 'available';
      return { ...planningLease(slot), quota };
    }),
  };
}

export type WorkspacePlanning = ReturnType<typeof workspacePlanning>;
export type PlanningLease = ReturnType<typeof planningLease>;
