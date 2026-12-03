/** D7722: a channel's recorded month beside Grow's current month, and the four recorded market-readiness parts. */
import type { Env } from '../../types';
import { channelRows, marketRows, readiness, type ChannelRow } from '../growCycle';
import { canAccessProject, readMembershipFacts } from '../projectAccess';
import { changeMarker, referenceVentures, splitKey, ventureById } from './validate';
import type { StudyRefKind, StudyRefResolution } from './types';

type Reading = Record<string, unknown>;
const summaryFields = ['month', 'currency', 'spend_cents', 'customers', 'cac_cents', 'cac_reason', 'read_at'] as const;
function channelReading(row: ChannelRow, now: number) {
  return { month: new Date(now).toISOString().slice(0, 7), currency: 'USD', spend_cents: row.spend_cents,
    customers: row.customers, cac_cents: row.cac_cents, cac_reason: row.cac_reason };
}
function storedMonth(json: string | null): Reading | null {
  if (!json) return null;
  const v = JSON.parse(json);
  if (!v || !/^\d{4}-(0[1-9]|1[0-2])$/.test(v.month) || v.currency !== 'USD' || !Number.isSafeInteger(v.customers)
      || ![v.spend_cents, v.cac_cents].every(n => n === null || Number.isSafeInteger(n))
      || !(v.cac_reason === null || typeof v.cac_reason === 'string') || typeof v.read_at !== 'string') return null;
  return Object.fromEntries(summaryFields.map(k => [k, v[k]]));
}
async function readings(env: Env, projectId: number, channel: boolean, now: number) {
  const out = new Map<string, Reading>();
  if (channel) {
    for (const r of await channelRows({ env, projectId, now, href: () => '' })) out.set(r.uid, channelReading(r, now));
  } else {
    for (const m of await marketRows(env, projectId)) {
      const parts = (['demand','regulation','partners','cost'] as const).map(k => ({
        part: k, score: m[`${k}_score`], out_of: 10, source: m[`${k}_source`], state: m[`${k}_score`] == null ? 'not_recorded' : 'recorded',
      }));
      out.set(m.uid, { name: m.name, state: m.state, decision: m.decision, decided_on: m.decided_on, parts,
        score: readiness(m).score, out_of: 40, source: 'As recorded in Grow' });
    }
  }
  return out;
}
function growKind(channel: boolean): StudyRefKind & { requiresLinkedVenture: true } {
  const label = channel ? 'Growth channel' : 'Market readiness';
  return {
    kind: channel ? 'grow_channel_month' : 'grow_market_readiness', topics: channel ? ['channels','demand'] : ['risks','demand'],
    available: true, requiresLinkedVenture: true, summary_fields: channel ? summaryFields : [],
    async locate(env, viewer, sourceKey) {
      const key = splitKey(sourceKey);
      if (!key) return null;
      const venture = await ventureById(env, key.project);
      if (!venture || venture.deleted_at || !await canAccessProject(env, viewer, venture)) return null;
      const now = Date.now();
      const reading = (await readings(env, venture.id, channel, now)).get(key.record);
      if (!reading) return null;
      return { source_key: sourceKey, venture_project_id: venture.id, label, pinned_version: await changeMarker(reading),
        pinned_summary: channel ? { ...reading, read_at: new Date(now).toISOString() } : null };
    },
    async resolve(env, viewer, refs) {
      const ventures = await referenceVentures(env, refs);
      const ids = [...new Set([...ventures.values()].map(v => v.id).filter(Boolean))];
      const membership = await readMembershipFacts(env, viewer.id, ids);
      const now = Date.now();
      const cache = new Map<number, Map<string, Reading>>();
      const result = new Map<number, StudyRefResolution>();
      for (const ref of refs) {
        const v = ventures.get(ref.id);
        const key = splitKey(ref.source_key);
        if (v && v.id == null) { result.set(ref.id, { state: 'gone' }); continue; }
        if (!v || !key || key.project !== v.id || v.linked_id !== v.id || !await canAccessProject(env, viewer, v, { membership })) {
          result.set(ref.id, { state: 'refused' }); continue;
        }
        if (v.deleted_at) { result.set(ref.id, { state: 'gone' }); continue; }
        if (!cache.has(v.id)) cache.set(v.id, await readings(env, v.id, channel, now));
        const current = cache.get(v.id)!.get(key.record);
        if (!current) { result.set(ref.id, { state: 'refused' }); continue; }
        const attached = channel ? storedMonth(ref.pinned_summary) : null;
        if (channel && !attached) { result.set(ref.id, { state: 'unreadable', reason: 'pinned_version_not_kept' }); continue; }
        result.set(ref.id, { state: 'ok', label, pinned: channel ? { attached, current } : current,
          pinned_version: ref.pinned_version, current_version: await changeMarker(current) });
      }
      return result;
    },
  };
}
export const kinds = [growKind(true), growKind(false)];
