/**
 * D7837 (#7837): the companies a competitor run takes from the directory: the served records mapped to the same tracked
 * market, those with a sourced fact for the customer countries first. No model runs here and nothing is written.
 */
import type { AnalysisInputs } from './competitorAnalysis';
import type { RunContext } from './competitorRunContext';
import { readRecords, type DirectoryRecord } from './competitorDirectoryLink';
import { COUNTED_COMPANIES } from './researchCompanyRead';

/** How many of a market's mapped records one run looks at. */
export const MARKET_ROWS = 400;

export type Retrieved = { record: DirectoryRecord; market: string };

/**
 * The tracked market a run is in: the saved context's, else the one whose name is the market as typed, else the one the
 * subject's record is mapped to.
 */
const MARKET_SQL = `SELECT m.slug, m.name FROM research_market_directory m
  LEFT JOIN research_company_mapping s ON s.company_uid = ?3 AND s.state = 'mapped' AND s.market_slug = m.slug
  WHERE m.slug = ?1 OR lower(trim(m.name)) = lower(trim(?2)) OR s.company_uid IS NOT NULL
  ORDER BY m.slug = ?1 DESC, lower(trim(m.name)) = lower(trim(?2)) DESC, m.slug LIMIT 1`;

// The index is named, so a missing one fails the read instead of scanning every mapping. `state <> 'withdrawn'` is the
// condition of the links' own partial index, which SQLite uses only when a read repeats it.
const MARKET_COMPANIES_SQL = `WITH mapped AS (
    SELECT company_uid AS uid FROM research_company_mapping INDEXED BY idx_research_company_mapping_market
    WHERE state = 'mapped' AND market_slug = ?1 ORDER BY company_uid LIMIT ${MARKET_ROWS}
  )
  SELECT c.uid, (SELECT COUNT(DISTINCT f.market_country) FROM research_company_facts f WHERE f.company_uid = c.uid AND f.attribute = 'markets_served'
      AND f.state = 'found' AND f.market_country IN (SELECT value FROM json_each(?2))) AS countries
  FROM mapped CROSS JOIN ${COUNTED_COMPANIES} c ON c.uid = mapped.uid
  WHERE c.uid IS NOT ?3 AND trim(COALESCE(c.website, '')) <> ''
    AND NOT EXISTS (SELECT 1 FROM research_organization_record_links l JOIN research_organization_roles r ON r.organization_id = l.organization_id
      WHERE l.record_type = 'company' AND l.record_uid = c.uid AND l.state <> 'withdrawn' AND l.state = 'confirmed' AND r.role = 'registered_investment_adviser')
  ORDER BY countries DESC, lower(c.name), c.uid LIMIT ?4`;

/**
 * At most `limit` records with a site to read. None when the run names no tracked market, or when the directory cannot be
 * read: the run then goes on with the names it was given. The caller asks only for an account the Companies rule admits.
 */
export async function retrieveCandidates(db: D1Database, inputs: AnalysisInputs, context: RunContext | null | undefined, limit: number): Promise<Retrieved[]> {
  if (limit < 1) return [];
  const subject = inputs.subject?.uid ?? null;
  try {
    const market = await db.prepare(MARKET_SQL).bind(context?.fields.market_slug ?? null, inputs.market ?? '', subject).first<{ slug: string; name: string }>();
    if (!market) return [];
    const rows = (await db.prepare(MARKET_COMPANIES_SQL).bind(market.slug, JSON.stringify(context?.fields.customer_countries ?? []), subject, limit)
      .all<{ uid: string }>()).results || [];
    const records = await readRecords(db, rows.map((r) => r.uid));
    // A record whose only site a reviewer rejected has nothing to read.
    return rows.flatMap((r) => { const record = records.get(r.uid); return record?.site ? [{ record, market: market.name }] : []; });
  } catch (e) {
    console.warn('[competitors] directory retrieval failed:', (e as Error).message);
    return [];
  }
}
