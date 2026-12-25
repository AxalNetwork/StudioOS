/**
 * D7829 (#7829): the company directory's stored summary — coverage, facets and the breakdowns (by country,
 * publisher, information type and mapping state) computed once over the served rows and kept in
 * `research_company_directory_summary`, so a list call reads one row instead of recounting the directory.
 *
 * KEEPING IT CURRENT. Imports reach production as migrations or direct batches, where no Worker code runs, so the
 * summary records what it was computed from and each read compares three markers, each a keyed read:
 *   review     MAX(id) of research_company_review_history;
 *   mapping    research_company_mapping_revision.revision and the row's `mapping_writes`, which the migration's
 *              triggers move on every stored mapping row written (a recompute leaves the revision as it was),
 *              after the rules version this code maps by;
 *   migration  MAX(rowid) of schema_migrations.
 * A stale summary is recomputed by the one read that takes the lease (`computing_since`); a concurrent read answers
 * from the stored summary and says it is being recomputed. A row written by a direct batch, with no migration
 * applied, moves no marker: it is in the summary after the admin recompute (`recomputeCompanySummary`).
 *
 * HONESTY. Every count is a catalogue count: how many records this directory holds, never a market's size or
 * share. A store this database does not have is `not_recorded`, never 0. Held records are counted apart.
 *
 * `readCompanySummary(env)` is the exported read for #7830 and #7834; `GET /api/research/company-summary` answers it.
 */
import type { Env } from '../types';
import { COMPANY_MAPPING_RULES_VERSION } from './researchCompanyClassification';
import { loadOverrides, mapCompanyCountry, type Overrides } from './researchTaxonomy';
import { COUNTED_COMPANIES, REACHABLE_COMPANIES } from './researchCompanyRead';
import { COVERAGE_FIELDS } from './researchCompanyDirectory';

/** The words a list or breakdown carries beside its counts. */
export const CATALOGUE_BASIS = 'Counts are catalogue counts: how many records this directory holds, not the size or share of any market.';

/** How long a recompute lease is honoured before another read may take it over. */
export const LEASE_SECONDS = 120;

/** A headline metric is recorded: any of the directory's metric columns. Literals of this file. */
const HEADLINE_METRIC = `(funding_total IS NOT NULL OR last_funding_amount IS NOT NULL OR revenue IS NOT NULL
  OR employee_count IS NOT NULL OR valuation IS NOT NULL OR market_share_pct IS NOT NULL)`;

/** The migration-370 evidence tables, by the key the profile uses for each. Literals of this file. */
const EVIDENCE_TABLES: Readonly<Record<string, string>> = {
  financials: 'company_financials',
  employment: 'company_employment_history',
  sources: 'company_sources',
  funding_rounds: 'company_funding_rounds',
};

const NOT_RECORDED = (reason: string) => ({ status: 'not_recorded' as const, reason });
const missingTable = (e: unknown) => /no such table/i.test(String((e as Error)?.message ?? e));
/** A read of a store this database may not have: null when the table is missing; any other failure propagates. */
async function optional<T>(read: () => Promise<T>): Promise<T | null> {
  try { return await read(); } catch (e) { if (missingTable(e)) return null; throw e; }
}

type Fields = Record<string, number>;
/** The summary as stored. Country codes are not stored: they follow the taxonomy overrides, applied at read. */
export interface StoredSummary {
  counted: number;
  fields: Fields;
  headline_metric: number;
  latest_as_of: string | null;
  latest_review_on: string | null;
  held: { total: number; fields: Fields };
  sector_labels: Array<{ label: string; count: number }>;
  countries: Array<{ country: string; count: number; fields: Fields }>;
  publishers: Array<{ source_name: string | null; publisher: string | null; count: number }> | null;
  evidence: Record<string, number> | null;
  mapping: { states: Record<string, number>; markets: Array<{ slug: string; count: number }> } | null;
}

interface Markers { review: number | null; mapping: string | null; migration: number | null }
export type SummaryStatus = 'current' | 'computed' | 'recomputing' | 'computed_unstored';
export interface LoadedSummary { summary: StoredSummary; status: SummaryStatus; computed_at: string | null; computed_from: Markers | null }

const sums = () => Object.entries(COVERAGE_FIELDS).map(([k, expr]) => `SUM(CASE WHEN ${expr} THEN 1 ELSE 0 END) AS ${k}`).join(', ');
const fieldsOf = (row: Record<string, unknown> | null | undefined): Fields => {
  const out: Fields = {};
  for (const k of Object.keys(COVERAGE_FIELDS)) out[k] = Number(row?.[k] ?? 0);
  return out;
};

/** Recount everything the summary holds over the served rows. Every expression is a literal of this file. */
export async function computeCompanySummary(env: Env): Promise<StoredSummary> {
  const evidenceSql = Object.entries(EVIDENCE_TABLES).map(([kind, table]) =>
    `SELECT '${kind}' AS kind, COUNT(DISTINCT company_id) AS n FROM ${table} WHERE company_id IN (SELECT id FROM ${COUNTED_COMPANIES} c)`).join(' UNION ALL ');
  const [totals, held, sectors, countries, publishers, evidence, mapping, review] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) AS total, ${sums()}, SUM(CASE WHEN ${HEADLINE_METRIC} THEN 1 ELSE 0 END) AS headline_metric,
      MAX(as_of) AS latest_as_of FROM ${COUNTED_COMPANIES} c`).first<Record<string, any>>(),
    env.DB.prepare(`SELECT COUNT(*) AS total, ${sums()} FROM ${REACHABLE_COMPANIES} c WHERE review_status = 'held'`).first<Record<string, any>>(),
    env.DB.prepare(`SELECT TRIM(sector) AS label, COUNT(*) AS n FROM ${COUNTED_COMPANIES} c
      WHERE TRIM(COALESCE(sector, '')) <> '' GROUP BY 1 ORDER BY n DESC, label COLLATE NOCASE`).all<{ label: string; n: number }>(),
    // `name`, not `country`: a coverage sum is named `country`, and ORDER BY would take that alias.
    env.DB.prepare(`SELECT country AS name, COUNT(*) AS n, ${sums()} FROM ${COUNTED_COMPANIES} c
      WHERE TRIM(COALESCE(country, '')) <> '' GROUP BY 1 ORDER BY name COLLATE NOCASE`).all<Record<string, any>>(),
    optional(() => env.DB.prepare(`SELECT c.source_name AS source_name, p.publisher AS publisher, COUNT(*) AS n FROM ${COUNTED_COMPANIES} c
      LEFT JOIN research_company_publishers p ON p.source_name = c.source_name GROUP BY c.source_name ORDER BY n DESC, c.source_name`).all<Record<string, any>>()),
    optional(() => env.DB.prepare(evidenceSql).all<{ kind: string; n: number }>()),
    // `no_mapping_row` is every company with no current mapping: none stored, or one stored under older rules (D7821's needs_recompute).
    optional(() => env.DB.prepare(`SELECT COALESCE(m.state, 'no_mapping_row') AS state, m.market_slug AS slug, COUNT(*) AS n FROM ${COUNTED_COMPANIES} c
      LEFT JOIN research_company_mapping m ON m.company_uid = c.uid
       AND m.rules_version = ? || ':' || COALESCE((SELECT revision FROM research_company_mapping_revision WHERE id = 1), 0) GROUP BY 1, 2 ORDER BY 1, 2`).bind(COMPANY_MAPPING_RULES_VERSION).all<{ state: string; slug: string | null; n: number }>()),
    env.DB.prepare('SELECT MAX(reviewed_on) AS on_ FROM research_company_review_history').first<{ on_: string | null }>(),
  ]);
  const states: Record<string, number> = {};
  const markets: Array<{ slug: string; count: number }> = [];
  for (const r of mapping?.results || []) {
    states[r.state] = (states[r.state] ?? 0) + Number(r.n);
    if (r.slug) markets.push({ slug: r.slug, count: Number(r.n) });
  }
  markets.sort((a, b) => b.count - a.count || a.slug.localeCompare(b.slug));
  return {
    counted: Number(totals?.total ?? 0),
    fields: fieldsOf(totals),
    headline_metric: Number(totals?.headline_metric ?? 0),
    latest_as_of: totals?.latest_as_of ?? null,
    latest_review_on: review?.on_ ?? null,
    held: { total: Number(held?.total ?? 0), fields: fieldsOf(held) },
    sector_labels: (sectors.results || []).map((r) => ({ label: r.label, count: Number(r.n) })),
    countries: (countries.results || []).map((r) => ({ country: r.name, count: Number(r.n), fields: fieldsOf(r) })),
    publishers: publishers ? (publishers.results || []).map((r) => ({ source_name: r.source_name ?? null, publisher: r.publisher ?? null, count: Number(r.n) })) : null,
    evidence: evidence ? Object.fromEntries((evidence.results || []).map((r) => [r.kind, Number(r.n)])) : null,
    mapping: mapping ? { states, markets } : null,
  };
}

const MARKERS_SQL = `SELECT s.body AS body, s.review_marker AS review_marker, s.mapping_marker AS mapping_marker,
  s.migration_marker AS migration_marker, s.computed_at AS computed_at, s.computing_since AS computing_since,
  (SELECT MAX(id) FROM research_company_review_history) AS review_now,
  COALESCE((SELECT revision FROM research_company_mapping_revision WHERE id = 1), 0) || ':' || COALESCE(s.mapping_writes, 0) AS mapping_now,
  (SELECT MAX(rowid) FROM schema_migrations) AS migration_now
  FROM (SELECT 1) one LEFT JOIN research_company_directory_summary s ON s.id = 1`;

const CLAIM_SQL = `INSERT INTO research_company_directory_summary (id, computing_since) VALUES (1, ?)
  ON CONFLICT(id) DO UPDATE SET computing_since = excluded.computing_since
  WHERE (computing_since IS NULL OR datetime(computing_since) < datetime(excluded.computing_since, '-${LEASE_SECONDS} seconds'))
    AND (? = 1 OR body IS NULL OR review_marker IS NOT ? OR mapping_marker IS NOT ? OR migration_marker IS NOT ?)`;

const STORE_SQL = `UPDATE research_company_directory_summary SET body = ?, review_marker = ?, mapping_marker = ?, migration_marker = ?,
  computed_at = ?, computing_since = NULL WHERE id = 1`;

const sqlNow = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const num = (v: unknown) => (v == null ? null : Number(v));

/** What the summary would be computed from now. The rules version is code, so a deploy that changes it moves no row. */
const markersNow = (row: Record<string, any> | null): Markers => ({
  review: num(row?.review_now), migration: num(row?.migration_now),
  mapping: row?.mapping_now == null ? null : `${COMPANY_MAPPING_RULES_VERSION}:${row.mapping_now}`,
});

/** Take the lease, compute, store. Null when another read holds the lease or the summary is already current. */
async function claimAndCompute(env: Env, now: Markers, force: boolean): Promise<{ summary: StoredSummary; computed_at: string } | null> {
  const at = sqlNow();
  const claim = await env.DB.prepare(CLAIM_SQL).bind(at, force ? 1 : 0, now.review, now.mapping, now.migration).run();
  if (Number(claim.meta?.changes ?? 0) !== 1) return null;
  try {
    const summary = await computeCompanySummary(env);
    await env.DB.prepare(STORE_SQL).bind(JSON.stringify(summary), now.review, now.mapping, now.migration, at).run();
    return { summary, computed_at: at };
  } catch (e) {
    await env.DB.prepare('UPDATE research_company_directory_summary SET computing_since = NULL WHERE id = 1').run();
    throw e;
  }
}

/**
 * The stored summary, recomputed first when a marker moved or none is stored. One keyed read when it is current.
 * A database without this issue's migration answers with a fresh recount it does not store (`computed_unstored`).
 */
export async function loadCompanySummary(env: Env): Promise<LoadedSummary> {
  let row: Record<string, any> | null;
  try {
    row = await env.DB.prepare(MARKERS_SQL).first<Record<string, any>>();
  } catch (e) {
    if (!missingTable(e)) throw e;
    return { summary: await computeCompanySummary(env), status: 'computed_unstored', computed_at: null, computed_from: null };
  }
  const now: Markers = markersNow(row);
  const stored = row?.body ? (JSON.parse(row.body) as StoredSummary) : null;
  const storedFrom: Markers = { review: num(row?.review_marker), mapping: row?.mapping_marker ?? null, migration: num(row?.migration_marker) };
  if (stored && storedFrom.review === now.review && storedFrom.mapping === now.mapping && storedFrom.migration === now.migration) {
    return { summary: stored, status: 'current', computed_at: row?.computed_at ?? null, computed_from: storedFrom };
  }
  const fresh = await claimAndCompute(env, now, false);
  if (fresh) return { summary: fresh.summary, status: 'computed', computed_at: fresh.computed_at, computed_from: now };
  // Another read holds the lease: answer from what is stored, and say it is being recomputed.
  if (stored) return { summary: stored, status: 'recomputing', computed_at: row?.computed_at ?? null, computed_from: storedFrom };
  return { summary: await computeCompanySummary(env), status: 'computed_unstored', computed_at: null, computed_from: null };
}

/** The admin recompute: computes and stores now, whatever the markers say. Null when a recompute is already running. */
export async function recomputeCompanySummary(env: Env) {
  const row = await env.DB.prepare(MARKERS_SQL).first<Record<string, any>>();
  const now: Markers = markersNow(row);
  const fresh = await claimAndCompute(env, now, true);
  return fresh ? { status: 'recomputed' as const, computed_at: fresh.computed_at, computed_from: now } : null;
}

const share = (n: number, of: number) => (of > 0 ? n / of : null);
const codeOf = (country: string, ov: Overrides) => mapCompanyCountry(country, ov).targets[0] ?? null;

/** The coverage and facet fields the list carries, unchanged in name and meaning (D534, D7179). */
export function listShape(s: StoredSummary, ov: Overrides) {
  return {
    coverage: { of: s.counted, fields: { ...s.fields } },
    facets: {
      sector_labels: s.sector_labels.map((r) => ({ ...r })),
      sector_none: s.counted - (s.fields.sector ?? 0),
      countries: s.countries.map((r) => ({ country: r.country, code: codeOf(r.country, ov), count: r.count })),
      has: { funding: s.fields.funding ?? 0, revenue: s.fields.revenue ?? 0, headcount: s.fields.headcount ?? 0 },
    },
  };
}

/** The raw country strings the crosswalk maps to `code`, from the summary: no read of the directory. */
export function countriesMappingTo(s: StoredSummary, code: string, ov: Overrides): string[] {
  return s.countries.map((r) => r.country).filter((c) => codeOf(c, ov) === code);
}

/** How many of the largest countries the concentration figure names (D7829: 60.3% in three on 19 November). */
export const LARGEST_COUNTRIES = 3;

/** The latest as-of date a counted record carries, or why there is none. The list and the breakdown both answer this. */
export const latestDataOn = (s: StoredSummary) => s.latest_as_of || NOT_RECORDED('No record in the directory carries an as-of date.');

/** The breakdown read: what the summary holds, with its dates, its basis and what it was computed from. */
export function presentCompanySummary(loaded: LoadedSummary, ov: Overrides) {
  const s = loaded.summary;
  const of = s.counted;
  const countries = s.countries.map((r) => ({ country: r.country, code: codeOf(r.country, ov), count: r.count, share: share(r.count, of), fields: { ...r.fields } }));
  const largest = [...countries].sort((a, b) => b.count - a.count || a.country.localeCompare(b.country)).slice(0, LARGEST_COUNTRIES);
  const mapped = s.mapping;
  const notYet = mapped ? (mapped.states.not_yet_considered ?? 0) + (mapped.states.no_mapping_row ?? 0) : 0;
  return {
    status: loaded.status,
    computed_at: loaded.computed_at,
    computed_from: loaded.computed_from && {
      review_history_id: loaded.computed_from.review, mapping: loaded.computed_from.mapping, migration_ledger_row: loaded.computed_from.migration,
    },
    latest_data_on: latestDataOn(s),
    latest_review_on: s.latest_review_on ?? NOT_RECORDED('No review has been recorded.'),
    basis: CATALOGUE_BASIS,
    counted: of,
    held: { total: s.held.total, fields: { ...s.held.fields }, basis: 'Held records are counted here only, never in the counts above.' },
    coverage: { of, fields: { ...s.fields } },
    information_types: {
      website: s.fields.website ?? 0,
      founded_year: s.fields.founded_year ?? 0,
      sector_label: s.fields.sector ?? 0,
      headline_metric: s.headline_metric,
      tracked_market_state: mapped ? of - (mapped.states.no_mapping_row ?? 0) : NOT_RECORDED('This database keeps no stored mapping.'),
      evidence: s.evidence ? { status: 'ok' as const, companies_with_rows: { ...s.evidence } } : NOT_RECORDED('This database keeps no evidence tables.'),
    },
    countries,
    largest_countries: { countries: largest.map(({ fields: _f, ...r }) => r), share: share(largest.reduce((n, r) => n + r.count, 0), of) },
    publishers: s.publishers
      ? { status: 'ok' as const, rows: s.publishers.map((r) => ({ ...r, share: share(r.count, of) })) }
      : NOT_RECORDED('This database keeps no publisher references.'),
    mapping: mapped
      ? {
        status: 'ok' as const,
        states: { ...mapped.states },
        markets: mapped.markets.map((m) => ({ ...m })),
        shares: {
          mapped: share(mapped.states.mapped ?? 0, of),
          outside_tracked_markets: share(mapped.states.outside_tracked_markets ?? 0, of),
          not_yet_considered: share(notYet, of),
          // D7821's two other states each keep their own share, so the five shares cover every counted company.
          no_label: share(mapped.states.no_label ?? 0, of),
          pinned_unmapped_by_hand: share(mapped.states.pinned_unmapped_by_hand ?? 0, of),
        },
      }
      : NOT_RECORDED('This database keeps no stored mapping.'),
  };
}

/** The exported read for #7830 and #7834: the breakdown exactly as `GET /api/research/company-summary` answers it. */
export async function readCompanySummary(env: Env) {
  const [ov, loaded] = await Promise.all([loadOverrides(env), loadCompanySummary(env)]);
  return presentCompanySummary(loaded, ov);
}
