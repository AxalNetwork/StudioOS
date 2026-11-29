/**
 * D7721 (#7721): the `market_observation` kind — a shared market observation, read through
 * `services/researchObservations.ts` (`readObservationsBatch`, the rows and `provenanceOf` projection
 * `GET /api/research/observations/:id` returns). The gate is that route's: any signed-in member, so no viewer is
 * refused. The pin is the observation row; the newest row of its revision chain is the current version.
 */
import type { StudyRefKind, StudyRefResolution } from './types';
import { readObservationsBatch } from '../researchObservations';

const idOf = (key: string) => (/^[1-9]\d{0,15}$/.test(key) ? Number(key) : NaN);
const labelOf = (p: Record<string, unknown>) =>
  [p.metric_label ?? p.metric_key, p.geography_code, p.period].filter((v) => v != null && v !== '').join(' · ').slice(0, 200) || 'Observation';

export const kinds: StudyRefKind[] = [{
  kind: 'market_observation',
  topics: ['customer_definition', 'demand', 'size', 'pricing', 'channels', 'risks'],
  available: true,
  summary_fields: [],
  async locate(env, _viewer, sourceKey) {
    const id = idOf(sourceKey);
    if (!Number.isSafeInteger(id)) return null;
    const row = (await readObservationsBatch(env, [id])).get(id);
    if (!row) return null;
    return { source_key: String(id), venture_project_id: null, pinned_version: String(id), label: labelOf(row.provenance) };
  },
  async resolve(env, _viewer, refs) {
    const ids = refs.map((r) => idOf(r.pinned_version)).filter(Number.isSafeInteger);
    const rows = await readObservationsBatch(env, ids);
    const out = new Map<number, StudyRefResolution>();
    for (const r of refs) {
      const row = rows.get(idOf(r.pinned_version));
      out.set(r.id, row
        ? { state: 'ok', label: labelOf(row.provenance), pinned: { ...row.provenance }, pinned_version: r.pinned_version, current_version: String(row.current_id) }
        : { state: 'gone' });
    }
    return out;
  },
}];
