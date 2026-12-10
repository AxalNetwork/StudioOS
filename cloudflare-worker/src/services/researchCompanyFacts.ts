/**
 * D7828 (#7828): a company's sourced business facts and what is supported for each research job.
 *
 * Reads research_company_facts (migration 202611232026_7828) for one company the caller's route
 * has already found served through researchCompanyRead (D7819). The publisher a fact names is
 * joined to the publisher reference of D7810 for its licence. Nothing here writes: the store is
 * filled only by migrations compiled from a reviewed manifest (scripts/import-company-facts.mjs).
 *
 * A member read returns the review date, never who reviewed. Completeness gives each job's fields
 * as supported with their evidence or "Not recorded" with "Needs research": no number, no score.
 * A failed read throws; the route answers 503, never an empty list.
 */
import type { Env } from '../types';
import {
  ABSENCE_STATES,
  EVIDENCE_STATE_LABELS,
  NOT_RECORDED,
  STATEMENT_TYPE_LABELS,
  checkedByAxal,
  type EvidenceState,
  type StatementType,
} from './researchEvidenceVocabulary';
import { COUNTED_COMPANIES } from './researchCompanyRead';
import { foldResearchCompanySearch } from './researchCompanySearchFold';

/** The closed attribute list; the migration's CHECK holds the same twelve. */
export const COMPANY_FACT_ATTRIBUTES = Object.freeze([
  'product',
  'capability',
  'use_case',
  'buyer',
  'customer_segment',
  'markets_served',
  'business_model',
  'delivery_model',
  'pricing_model',
  'partner_programme',
  'integration_listing',
  'contact_path',
] as const);
export type CompanyFactAttribute = (typeof COMPANY_FACT_ATTRIBUTES)[number];

export const COMPANY_FACT_LABELS: Readonly<Record<CompanyFactAttribute, string>> = Object.freeze({
  product: 'Product',
  capability: 'Capability',
  use_case: 'Use case',
  buyer: 'Buyer',
  customer_segment: 'Customer segment',
  markets_served: 'Markets served',
  business_model: 'Business model',
  delivery_model: 'Delivery model',
  pricing_model: 'Pricing model',
  partner_programme: 'Partner programme',
  integration_listing: 'Integration listing',
  contact_path: 'Contact or application path',
});

/** Caps the migration's CHECKs hold: a passage is a short quotation, never a page. */
export const FACT_VALUE_MAX = 300;
export const FACT_PASSAGE_MAX = 400;

// Explicit member projection: reviewed_by and manifest_name are never selected.
const FACTS_SQL = `SELECT f.id,f.fact_key,f.attribute,f.value,f.statement_type,f.source_url,f.publisher,
 f.passage,f.source_field,f.market_country,f.published_at,f.retrieved_at,f.reviewed_at,f.state,
 f.conflicts_with_key,f.replaces_key,f.replaced_by_key,
 p.licence_id,p.licence_name,p.licence_link,p.required_attribution
 FROM research_company_facts f LEFT JOIN research_company_publishers p ON p.source_name=f.publisher
 WHERE f.company_uid=? ORDER BY f.attribute,f.id`;

type Row = {
  fact_key: string;
  attribute: CompanyFactAttribute;
  value: string | null;
  statement_type: StatementType;
  source_url: string;
  publisher: string;
  passage: string | null;
  source_field: string | null;
  market_country: string | null;
  published_at: string | null;
  retrieved_at: string;
  reviewed_at: string;
  state: EvidenceState;
  conflicts_with_key: string | null;
  replaces_key: string | null;
  replaced_by_key: string | null;
  licence_id: string | null;
  licence_name: string | null;
  licence_link: string | null;
  required_attribution: string | null;
};

export type CompanyFact = ReturnType<typeof project>;

function project(row: Row, conflicts: string[]) {
  return {
    key: row.fact_key,
    attribute: row.attribute,
    attribute_label: COMPANY_FACT_LABELS[row.attribute] ?? row.attribute,
    state: row.state,
    state_label: EVIDENCE_STATE_LABELS[row.state] ?? row.state,
    current: row.state !== 'outdated',
    value: row.value,
    market_country: row.market_country,
    statement_type: row.statement_type,
    statement_type_label: STATEMENT_TYPE_LABELS[row.statement_type] ?? row.statement_type,
    source: {
      url: row.source_url,
      publisher: row.publisher,
      passage: row.passage,
      field: row.source_field,
      licence: row.licence_id
        ? {
            id: row.licence_id,
            name: row.licence_name,
            link: row.licence_link,
            required_attribution: row.required_attribution,
          }
        : null,
      licence_state: row.licence_id ? 'reviewed' : 'licence terms not reviewed',
    },
    published_at: row.published_at,
    retrieved_at: row.retrieved_at,
    reviewed_at: row.reviewed_at,
    checked_label: checkedByAxal(row.reviewed_at),
    conflicts_with: conflicts,
    replaces: row.replaces_key,
    replaced_by: row.replaced_by_key,
  };
}

/** Every fact recorded for one company uid, projected for a member. Errors propagate. */
export async function readCompanyFactRows(env: Pick<Env, 'DB'>, uid: string): Promise<CompanyFact[]> {
  const result = await env.DB.prepare(FACTS_SQL).bind(uid).all<Row>();
  const rows = result.results || [];
  const keys = new Set(rows.map((r) => r.fact_key));
  // A conflict is marked on both sides, whichever side the manifest named it on.
  const conflicts = new Map<string, Set<string>>();
  const mark = (a: string, b: string) => {
    if (!conflicts.has(a)) conflicts.set(a, new Set());
    conflicts.get(a)!.add(b);
  };
  for (const r of rows)
    if (r.conflicts_with_key && keys.has(r.conflicts_with_key)) {
      mark(r.fact_key, r.conflicts_with_key);
      mark(r.conflicts_with_key, r.fact_key);
    }
  return rows.map((r) => project(r, [...(conflicts.get(r.fact_key) ?? [])].sort()));
}

/** A company's facts: current and superseded apart, and each attribute's answer, 'no row' included. */
export function companyFacts(uid: string, facts: CompanyFact[]) {
  const current = facts.filter((f) => f.current);
  const superseded = facts.filter((f) => !f.current);
  const attributes = COMPANY_FACT_ATTRIBUTES.map((attribute) => {
    const own = current.filter((f) => f.attribute === attribute);
    if (!own.length) {
      const old = superseded.some((f) => f.attribute === attribute);
      return {
        attribute,
        label: COMPANY_FACT_LABELS[attribute],
        state: old ? 'outdated' : NOT_RECORDED.state,
        reason: old ? 'Only outdated facts are recorded. Needs research' : NOT_RECORDED.reason,
        facts: [] as string[],
      };
    }
    // Found wins; otherwise the absence most recently checked answers for the attribute.
    const latest = [...own].sort((a, b) => String(b.retrieved_at).localeCompare(String(a.retrieved_at)))[0];
    return {
      attribute,
      label: COMPANY_FACT_LABELS[attribute],
      state: own.some((f) => f.state === 'found') ? 'found' : latest.state,
      reason: null,
      facts: own.map((f) => f.key),
    };
  });
  return {
    uid,
    facts: { current, superseded },
    attributes,
    not_recorded: NOT_RECORDED,
    boundary:
      'Each fact is shown with its source, its passage or field and its dates. An absence names the source checked and when; an attribute with no row reads Not recorded.',
  };
}

type FieldSpec = { field: string; label: string; attributes: CompanyFactAttribute[] };
const one = (attribute: CompanyFactAttribute): FieldSpec => ({
  field: attribute,
  label: COMPANY_FACT_LABELS[attribute],
  attributes: [attribute],
});

/** The audit's two fact-backed jobs and the fields each needs. */
export const FACT_JOBS: Readonly<Record<'competitor_research' | 'partner_discovery', { label: string; fields: FieldSpec[] }>> =
  Object.freeze({
    competitor_research: {
      label: 'Competitor research',
      fields: [
        one('product'),
        { field: 'buyer_or_customer_segment', label: 'Buyer or customer segment', attributes: ['buyer', 'customer_segment'] },
        one('use_case'),
        one('markets_served'),
      ],
    },
    partner_discovery: {
      label: 'Partner discovery',
      fields: [
        one('capability'),
        one('customer_segment'),
        one('markets_served'),
        {
          field: 'partner_path',
          label: 'Partner programme, integration listing or contact path',
          attributes: ['partner_programme', 'integration_listing', 'contact_path'],
        },
      ],
    },
  });

/** Lookup is read from the served record's identity, not from the fact store. */
const LOOKUP_FIELDS = [
  { field: 'name', label: 'Name' },
  { field: 'website', label: 'Website' },
  { field: 'country', label: 'Country' },
] as const;

const needsResearch = (field: string, label: string, checked: CompanyFact[] = []) => ({
  field,
  label,
  status: NOT_RECORDED.state,
  status_label: NOT_RECORDED.label,
  reason: NOT_RECORDED.reason,
  evidence: [] as unknown[],
  checked: checked.map((f) => ({
    key: f.key,
    state: f.state,
    state_label: f.state_label,
    source: f.source,
    retrieved_at: f.retrieved_at,
  })),
});

/** Per-job completeness for one served company record. Every answer is a word, never a number. */
export function companyCompleteness(record: Record<string, any>, facts: CompanyFact[]) {
  const nonBlank = (v: unknown) => typeof v === 'string' && v.trim() !== '';
  const lookupFields = LOOKUP_FIELDS.map(({ field, label }) =>
    nonBlank(record[field])
      ? {
          field,
          label,
          status: 'supported',
          status_label: 'Supported',
          reason: null,
          evidence: [
            {
              value: String(record[field]),
              source: { url: record.source_url ?? null, publisher: record.source_name ?? null },
              as_of: record.as_of ?? null,
            },
          ],
          checked: [],
        }
      : needsResearch(field, label),
  );
  const current = facts.filter((f) => f.current);
  const jobFields = (spec: FieldSpec[]) =>
    spec.map(({ field, label, attributes }) => {
      const found = current.filter((f) => attributes.includes(f.attribute) && f.state === 'found');
      if (!found.length)
        return needsResearch(
          field,
          label,
          current.filter((f) => attributes.includes(f.attribute) && (ABSENCE_STATES as string[]).includes(f.state)),
        );
      return {
        field,
        label,
        status: 'supported',
        status_label: 'Supported',
        reason: null,
        evidence: found.map((f) => ({
          key: f.key,
          attribute: f.attribute,
          value: f.value,
          statement_type: f.statement_type,
          statement_type_label: f.statement_type_label,
          source: f.source,
          published_at: f.published_at,
          retrieved_at: f.retrieved_at,
          reviewed_at: f.reviewed_at,
          checked_label: f.checked_label,
          conflicts_with: f.conflicts_with,
        })),
        checked: [],
      };
    });
  const job = <T extends { status: string }>(label: string, fields: T[]) => ({
    label,
    status: fields.every((f) => f.status === 'supported') ? 'supported' : 'needs_research',
    status_label: fields.every((f) => f.status === 'supported') ? 'Supported' : 'Needs research',
    fields,
  });
  return {
    uid: record.uid,
    jobs: {
      lookup: job('Lookup', lookupFields),
      competitor_research: job(FACT_JOBS.competitor_research.label, jobFields(FACT_JOBS.competitor_research.fields)),
      partner_discovery: job(FACT_JOBS.partner_discovery.label, jobFields(FACT_JOBS.partner_discovery.fields)),
      investment_firm_discovery: {
        label: 'Investment-firm discovery',
        status: 'not_assessed',
        status_label: 'Not assessed in this read',
        reason:
          'Roles are recorded on organisations and mandate statements in the fund statement store (#7743), read through #7748 and #7749.',
        fields: [
          { field: 'organisation_role', label: 'Organisation role', status: 'not_assessed', status_label: 'Not assessed in this read' },
          { field: 'mandate_statements', label: 'Mandate statements', status: 'not_assessed', status_label: 'Not assessed in this read' },
        ],
      },
    },
    boundary: 'Each field is supported with its evidence or reads Not recorded with Needs research. No number and no score.',
  };
}

// ---------------------------------------------------------------------------
// D7859 (#7859): capability search over the facts of the companies the directory serves.
// ---------------------------------------------------------------------------

/** Page size: 25 by default, 100 at most, as the company directory pages. */
export const CAPABILITY_SEARCH_LIMIT_DEFAULT = 25;
export const CAPABILITY_SEARCH_LIMIT_MAX = 100;
/** The longest term accepted, as the directory's `q`. */
export const CAPABILITY_SEARCH_TERM_MAX = 120;

/** A bad query string: a 400 with its own code, never a silent default. */
export class CapabilitySearchQueryError extends Error {
  readonly code: 'capability_search_attribute_unknown' | 'capability_search_query_invalid';
  readonly field: string;
  readonly sentence: string;
  constructor(code: CapabilitySearchQueryError['code'], field: string, sentence: string) {
    super(code);
    this.code = code;
    this.field = field;
    this.sentence = sentence;
  }
}

/**
 * The normalised form a term and a value are compared in: the company-search fold (D9669: lower case,
 * accents and letter equivalents folded), then every run of anything that is not a letter or a digit
 * becomes one space. "Route-planning" and "route planning" are the same two terms.
 */
export function normalizeCapabilityText(raw: string): string {
  return foldResearchCompanySearch(raw.normalize('NFKC'))
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** True when the normalised term occurs in the normalised value as whole terms, never inside a longer one. */
export function wholeTermMatch(normalizedValue: string, normalizedTerm: string): boolean {
  if (!normalizedTerm) return true;
  return ` ${normalizedValue} `.includes(` ${normalizedTerm} `);
}

export type CapabilitySearchQuery = {
  attribute: CompanyFactAttribute;
  term: string | null;
  normalized_term: string | null;
  limit: number;
  offset: number;
};

function boundedInt(field: string, raw: string | undefined, min: number, max: number, fallback: number): number {
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max)
    throw new CapabilitySearchQueryError(
      'capability_search_query_invalid',
      field,
      `${field} must be a whole number from ${min} to ${max}.`,
    );
  return Number(raw);
}

/** Read and validate the query string. An attribute outside the closed list of D7828 is refused. */
export function parseCapabilitySearch(get: (k: string) => string | undefined): CapabilitySearchQuery {
  const attribute = String(get('attribute') ?? '').trim();
  if (!(COMPANY_FACT_ATTRIBUTES as readonly string[]).includes(attribute))
    throw new CapabilitySearchQueryError(
      'capability_search_attribute_unknown',
      'attribute',
      `Choose an attribute from the recorded list: ${COMPANY_FACT_ATTRIBUTES.join(', ')}.`,
    );
  const rawTerm = get('term');
  let term: string | null = null;
  let normalized: string | null = null;
  if (rawTerm !== undefined && rawTerm.trim() !== '') {
    term = rawTerm.trim();
    if (term.length > CAPABILITY_SEARCH_TERM_MAX)
      throw new CapabilitySearchQueryError(
        'capability_search_query_invalid',
        'term',
        `The term is longer than ${CAPABILITY_SEARCH_TERM_MAX} characters.`,
      );
    normalized = normalizeCapabilityText(term);
    if (!normalized)
      throw new CapabilitySearchQueryError('capability_search_query_invalid', 'term', 'The term has no letters or digits.');
  }
  return {
    attribute: attribute as CompanyFactAttribute,
    term,
    normalized_term: normalized,
    limit: boundedInt('limit', get('limit'), 1, CAPABILITY_SEARCH_LIMIT_MAX, CAPABILITY_SEARCH_LIMIT_DEFAULT),
    offset: boundedInt('offset', get('offset'), 0, 1_000_000, 0),
  };
}

// The served company rows (COUNTED_COMPANIES, D7819): no held, excluded or withdrawn record, the same
// rows the directory list counts. Member projection as FACTS_SQL; the conflict partners of each fact
// are read across the company's attributes, as readCompanyFactRows marks them.
const CAPABILITY_SEARCH_SQL = `SELECT c.uid AS company_uid,c.name AS company_name,
 f.id,f.fact_key,f.attribute,f.value,f.statement_type,f.source_url,f.publisher,
 f.passage,f.source_field,f.market_country,f.published_at,f.retrieved_at,f.reviewed_at,f.state,
 f.conflicts_with_key,f.replaces_key,f.replaced_by_key,
 p.licence_id,p.licence_name,p.licence_link,p.required_attribution,
 (SELECT group_concat(o.fact_key, char(31)) FROM research_company_facts o
   WHERE o.company_uid=f.company_uid AND o.fact_key<>f.fact_key
   AND (o.conflicts_with_key=f.fact_key OR f.conflicts_with_key=o.fact_key)) AS conflict_keys
 FROM ${COUNTED_COMPANIES} c JOIN research_company_facts f ON f.company_uid=c.uid AND f.attribute=?
 LEFT JOIN research_company_publishers p ON p.source_name=f.publisher
 ORDER BY c.name COLLATE NOCASE ASC,c.uid ASC,f.id`;
const SERVED_COMPANIES_SQL = `SELECT COUNT(*) AS n FROM ${COUNTED_COMPANIES} c`;

type SearchRow = Row & { company_uid: string; company_name: string; conflict_keys: string | null };

/**
 * One attribute's facts across the served companies, and how many companies are served.
 * Errors propagate: the route answers 503, never an empty list or a zero count.
 */
export async function readCapabilitySearchRows(env: Pick<Env, 'DB'>, attribute: CompanyFactAttribute) {
  const [rows, served] = await Promise.all([
    env.DB.prepare(CAPABILITY_SEARCH_SQL).bind(attribute).all<SearchRow>(),
    env.DB.prepare(SERVED_COMPANIES_SQL).first<{ n: number }>(),
  ]);
  if (!rows || !Array.isArray(rows.results)) throw new Error('capability_search_rows_missing');
  if (!served || typeof served.n !== 'number') throw new Error('capability_search_served_missing');
  return { rows: rows.results, served: served.n };
}

/**
 * The search answer. A company matches when a current found fact for the attribute holds the term as
 * whole terms (any found fact when no term is given); only found facts support. Of the rest, a company
 * with any row for the attribute (a found fact that does not hold the term, an absence, an outdated
 * fact) is recorded but not supporting; a served company with no row is "needs research". The three
 * counts add up to the served companies. Order is name, then uid; no fit, no score.
 */
export function capabilitySearch(q: CapabilitySearchQuery, read: { rows: SearchRow[]; served: number }) {
  const companies = new Map<string, { uid: string; name: string; supporting: CompanyFact[] }>();
  for (const row of read.rows) {
    let company = companies.get(row.company_uid);
    if (!company) {
      company = { uid: row.company_uid, name: row.company_name, supporting: [] };
      companies.set(row.company_uid, company);
    }
    if (row.state !== 'found' || typeof row.value !== 'string') continue;
    if (q.normalized_term && !wholeTermMatch(normalizeCapabilityText(row.value), q.normalized_term)) continue;
    const conflicts = row.conflict_keys ? [...new Set(row.conflict_keys.split('\u001f'))].sort() : [];
    company.supporting.push(project(row, conflicts));
  }
  const matching = [...companies.values()].filter((c) => c.supporting.length > 0);
  const recorded = companies.size;
  // The two reads disagree (a write between them): no count is better than a wrong one.
  if (recorded > read.served) throw new Error('capability_search_counts_inconsistent');
  return {
    attribute: q.attribute,
    attribute_label: COMPANY_FACT_LABELS[q.attribute],
    term: q.term,
    normalized_term: q.normalized_term,
    items: matching.slice(q.offset, q.offset + q.limit).map((c) => ({ uid: c.uid, name: c.name, facts: c.supporting })),
    limit: q.limit,
    offset: q.offset,
    counts: {
      served: read.served,
      matches: matching.length,
      recorded_not_supporting: recorded - matching.length,
      needs_research: read.served - recorded,
    },
    count_labels: {
      matches: 'Companies with a sourced fact that supports this search',
      recorded_not_supporting: 'Companies with a recorded fact for this attribute that does not support this search',
      needs_research: 'Nothing recorded for this attribute. Needs research',
    },
    boundary:
      'Only found facts support a search, and a term matches whole terms of the recorded value, never part of a word. Results are ordered by name, with no fit or score. A company with nothing recorded needs research; it is not a non-match.',
  };
}
