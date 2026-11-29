/**
 * D7721 (#7721): the `market_reading` kind — a comparable-price reading (`research_market_readings`), read under the
 * rule `GET /api/research/market-readings/:uid` applies: the owner's own only (`owner_user_id` is the viewer). It is
 * always labelled a service-engagement price in US dollars, never a competitor's product price. A reading is never
 * edited: the pin is the row, and the newer version is a later run for the same service line (newest `ran_at`, then
 * the later save, the order the readings list uses). A reading with no service line has no later run.
 */
import type { StudyRefKind, StudyRefResolution } from './types';

/** The words every reading carries, whatever surface shows it. */
export const READING_PRICE_LABEL = Object.freeze({
  price_kind: 'service_engagement',
  currency: 'USD',
  price_label: 'Service-engagement price in US dollars, not a competitor’s product price',
});

const UID_RE = /^[A-Za-z0-9_-]{8,64}$/;
type ReadingRow = {
  uid: string; owner_user_id: number; offering_id: number | null; metric: string; range_low_cents: number;
  range_high_cents: number; comparable_count: number; ran_at: string; scope: string | null;
};

export const kinds: StudyRefKind[] = [{
  kind: 'market_reading',
  topics: ['pricing'],
  available: true,
  summary_fields: [],
  async locate(env, viewer, sourceKey) {
    if (!UID_RE.test(sourceKey)) return null;
    const row = await env.DB.prepare(`SELECT uid, owner_user_id, offering_id, metric, range_low_cents, range_high_cents, comparable_count, ran_at, scope FROM research_market_readings WHERE uid = ? AND owner_user_id = ?`)
      .bind(sourceKey, viewer.id).first<ReadingRow>();
    if (!row) return null;
    return { source_key: row.uid, venture_project_id: null, pinned_version: row.uid, label: String(row.metric).slice(0, 200) };
  },
  async resolve(env, viewer, refs) {
    const uids = [...new Set(refs.map((r) => r.pinned_version))];
    const rows = (await env.DB.prepare(`SELECT uid, owner_user_id, offering_id, metric, range_low_cents, range_high_cents, comparable_count, ran_at, scope FROM research_market_readings WHERE uid IN (SELECT value FROM json_each(?))`)
      .bind(JSON.stringify(uids)).all<ReadingRow>()).results ?? [];
    const byUid = new Map(rows.map((r) => [r.uid, r]));
    const own = rows.filter((r) => Number(r.owner_user_id) === Number(viewer.id) && r.offering_id != null);
    const offerings = [...new Set(own.map((r) => Number(r.offering_id)))];
    const newest = new Map<number, string>();
    if (offerings.length) {
      const heads = (await env.DB.prepare(
        `SELECT offering_id, uid FROM (
           SELECT offering_id, uid, ROW_NUMBER() OVER (PARTITION BY offering_id ORDER BY ran_at DESC, id DESC) AS n
             FROM research_market_readings WHERE owner_user_id = ? AND offering_id IN (SELECT value FROM json_each(?)))
          WHERE n = 1`,
      ).bind(viewer.id, JSON.stringify(offerings)).all<{ offering_id: number; uid: string }>()).results ?? [];
      for (const h of heads) newest.set(Number(h.offering_id), h.uid);
    }
    const out = new Map<number, StudyRefResolution>();
    for (const r of refs) {
      const row = byUid.get(r.pinned_version);
      // A deleted reading: gone to the owner who added it (the only one who could read it), refused to anyone else.
      if (!row) { out.set(r.id, Number(viewer.id) === Number(r.owner_user_id) ? { state: 'gone' } : { state: 'refused' }); continue; }
      if (Number(row.owner_user_id) !== Number(viewer.id)) { out.set(r.id, { state: 'refused' }); continue; }
      out.set(r.id, {
        state: 'ok', label: row.metric, pinned_version: r.pinned_version,
        current_version: row.offering_id == null ? row.uid : (newest.get(Number(row.offering_id)) ?? row.uid),
        pinned: { ...READING_PRICE_LABEL, metric: row.metric, scope: row.scope, range_low_cents: row.range_low_cents,
          range_high_cents: row.range_high_cents, comparable_count: row.comparable_count, ran_at: row.ran_at },
      });
    }
    return out;
  },
}];
