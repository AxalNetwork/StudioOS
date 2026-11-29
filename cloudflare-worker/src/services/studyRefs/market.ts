/**
 * D7721 (#7721): the `directory_market` kind — a market in `research_market_directory`, by slug, read as
 * `GET /api/research/markets/:slug` reads it (any signed-in member). The pin is the row's `as_of` date. The directory
 * keeps only its current row, so while the dates match the current content is the pinned content; once `as_of` moves
 * the reference keeps its old pin and reads `unreadable` (the owner's answer B), never the new row under the old date.
 */
import type { StudyRefKind, StudyRefResolution } from './types';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
type MarketRow = { slug: string; name: string; supplied_count: number; source_name: string; source_boundary: string; as_of: string };

export const kinds: StudyRefKind[] = [{
  kind: 'directory_market',
  topics: ['customer_definition', 'size', 'competition'],
  available: true,
  summary_fields: [],
  async locate(env, _viewer, sourceKey) {
    if (!SLUG_RE.test(sourceKey)) return null;
    const row = await env.DB.prepare(`SELECT slug, name, company_count AS supplied_count, source_name, source_boundary, as_of FROM research_market_directory WHERE slug = ?`).bind(sourceKey).first<MarketRow>();
    if (!row) return null;
    return { source_key: row.slug, venture_project_id: null, pinned_version: String(row.as_of), label: String(row.name).slice(0, 200) };
  },
  async resolve(env, _viewer, refs) {
    const slugs = [...new Set(refs.map((r) => r.source_key))];
    const rows = (await env.DB.prepare(`SELECT slug, name, company_count AS supplied_count, source_name, source_boundary, as_of FROM research_market_directory WHERE slug IN (SELECT value FROM json_each(?))`)
      .bind(JSON.stringify(slugs)).all<MarketRow>()).results ?? [];
    const bySlug = new Map(rows.map((r) => [r.slug, r]));
    const out = new Map<number, StudyRefResolution>();
    for (const r of refs) {
      const row = bySlug.get(r.source_key);
      if (!row) { out.set(r.id, { state: 'gone' }); continue; }
      if (String(row.as_of) !== r.pinned_version) {
        out.set(r.id, { state: 'unreadable', reason: 'pinned_version_not_kept', current_version: String(row.as_of) });
        continue;
      }
      out.set(r.id, { state: 'ok', label: row.name, pinned_version: r.pinned_version, current_version: String(row.as_of),
        pinned: { slug: row.slug, name: row.name, supplied_count: row.supplied_count, source_name: row.source_name,
          source_boundary: row.source_boundary, as_of: row.as_of } });
    }
    return out;
  },
}];
