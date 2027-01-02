/**
 * D7824 (#7824): one access decision for every projection of a Research › Companies directory record. Each projection
 * (a route that returns directory company data) is named in `COMPANY_PROJECTIONS` with its rule, and the rules are
 * decided here, in the Worker. The Companies rule itself is D7178's (`admitsCompanies`, researchCompaniesAccess.ts),
 * and its one refusal keeps D7178's code, so pages need no new sentence.
 *
 * The rules (the owner's option A on Q1 to Q5):
 *   companies          An account the Companies rule does not admit gets `refuseCompanies`, decided before the record
 *                      is read, so an existing and a missing record answer the same. An admitted account still reads
 *                      not found, held and withdrawn as states.
 *   companies_fields   Every signed-in account reads the projection; the directory fields in it (a directory uid, a
 *                      fresh name or state, a link, a record-level field) go only to an account the Companies rule
 *                      admits. For anyone else each one is left out and named in `withheld`, never sent empty. A new
 *                      directory subject is refused with `refuseCompanies` (Q2 A); a saved analysis or comparison
 *                      keeps the names it saved (Q3 A).
 *   sector             Q5 A: counts, and on Sector pages each company's name and country, for every signed-in account;
 *                      the record-level fields and source links for an account the Companies rule admits.
 *   counts             Q5 A: the Research overview's totals, for every signed-in account. No record is returned.
 *   fund_list          Q4 A: the fund list a company profile reads. A Funds-page account reads it unchanged; an
 *                      account the Companies rule admits and the Funds pages do not reads `FUND_LIST_KEYS` only. The
 *                      fund directory's own admission is otherwise left as it is.
 *   funds              Q4 A: the fund kind in a project comparison follows the Funds pages' admission.
 *   own_rule           A projection whose rule a decision of its own already records (named in `decided`).
 */
import type { Context } from 'hono';
import type { User } from '../types';
import { holdsLicence } from './accountLicences';
import { admitsCompanies, refuseCompanies } from './researchCompaniesAccess';

export { admitsCompanies, refuseCompanies };

type Viewer = Pick<User, 'role' | 'spinout_lab_active'> & { licences?: readonly string[] };

/** The licences that open the Funds pages: the SPA's `RESEARCH_ACCESS.funds` (admin and Founder), plus an active Lab. */
export const FUNDS_LICENCES = ['founder'] as const;

/** True when `user` may open the Funds pages: an admin, an active Spin-Out Lab, or a held Founder licence. */
export function admitsFunds(user: Viewer): boolean {
  if (String(user.role || '').toLowerCase() === 'admin') return true;
  if (Number(user.spinout_lab_active ?? 0) === 1) return true;
  return FUNDS_LICENCES.some((licence) => holdsLicence(user, licence));
}

/** Both admissions at once, for a route that answers several kinds. */
export function companyAccess(user: Viewer): { companies: boolean; funds: boolean } {
  return { companies: admitsCompanies(user), funds: admitsFunds(user) };
}

/** The `companies` rule at a route: null when admitted, else the one refusal. Call it before the record is read. */
export function gateCompanies(c: Context<any>, user: Viewer): Response | null {
  return admitsCompanies(user) ? null : refuseCompanies(c);
}

/**
 * The fund kind's refusal (Q4 A): an account the Funds pages do not admit. It keeps D7178's code and sentence, which
 * already name the licences, so a page needs no new sentence. Not a Companies refusal in substance; a Funds one.
 */
export function refuseFunds(c: Context<any>): Response {
  return refuseCompanies(c);
}

/**
 * Leaves `keys` out of `value` and names them in `withheld`, so a page can tell a withheld field from no record.
 * Keys already withheld are kept in the list once.
 */
export function withhold<T extends Record<string, unknown>>(value: T, keys: readonly string[]): Omit<T, never> & { withheld: string[] } {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) if (!keys.includes(k)) out[k] = v;
  const before = Array.isArray(value.withheld) ? (value.withheld as string[]) : [];
  out.withheld = [...new Set([...before, ...keys])];
  return out as T & { withheld: string[] };
}

/** Leaves `keys` out of every object nested in `value` (arrays and plain objects), returning a new value. */
export function withoutKeysDeep<T>(value: T, keys: readonly string[]): T {
  if (Array.isArray(value)) return value.map((v) => withoutKeysDeep(v, keys)) as unknown as T;
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (!keys.includes(k)) out[k] = withoutKeysDeep(v, keys);
    return out as T;
  }
  return value;
}

/**
 * The `companies_fields` rule on a whole answer: unchanged for an admitted account; for anyone else `keys` are left out
 * wherever they appear and named once in a top-level `withheld`.
 */
export function companyFieldsFor<T extends Record<string, unknown>>(user: Viewer, answer: T, keys: readonly string[]): T {
  if (admitsCompanies(user)) return answer;
  return withhold(withoutKeysDeep(answer, keys), keys) as unknown as T;
}

/** Q5 A: the record-level fields of a company row on a Sector page (and, with #7834, Markets and Geographies). */
export const SECTOR_RECORD_FIELDS = ['uid', 'sector', 'founded_year', 'employee_count', 'as_of', 'source_url'] as const;

/** Q4 A, item 3: the fund list a company profile reads (`FundList` in CompanyProfile.jsx), and its row citation (D597). */
export const FUND_LIST_KEYS = Object.freeze({
  page: ['items', 'total'] as const,
  item: ['uid', 'name', 'hq', 'fund_size_cents', 'size_currency', 'fund_year', 'source'] as const,
});

/**
 * The `fund_list` rule on a fund directory page. A Funds-page account, and an account neither rule admits (the fund
 * directory's own admission, left as it is), read it unchanged. An account the Companies rule admits and the Funds
 * pages do not reads `FUND_LIST_KEYS` and nothing else; every key left out is named in `withheld`.
 */
export function fundListFor(user: Viewer, page: Record<string, unknown>): Record<string, unknown> {
  if (admitsFunds(user) || !admitsCompanies(user)) return page;
  const pageKeys: readonly string[] = FUND_LIST_KEYS.page;
  const itemKeys: readonly string[] = FUND_LIST_KEYS.item;
  const items = Array.isArray(page.items) ? (page.items as Record<string, unknown>[]) : [];
  const leftItem = new Set<string>();
  const out: Record<string, unknown> = {
    items: items.map((row) => {
      const kept: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) (itemKeys.includes(k) ? (kept[k] = v) : leftItem.add(k));
      return kept;
    }),
    total: page.total,
  };
  const leftPage = Object.keys(page).filter((k) => !pageKeys.includes(k));
  out.withheld = [...leftPage, ...[...leftItem].sort().map((k) => `items[].${k}`)];
  return out;
}

// ---------------------------------------------------------------------------
// The register: every route that returns directory company data, and its rule
// ---------------------------------------------------------------------------

export type CompanyRule = 'companies' | 'companies_fields' | 'sector' | 'counts' | 'fund_list' | 'funds' | 'own_rule';

export interface CompanyProjection {
  /** The projection's name, as the matrix test and D7824 use it. */
  key: string;
  rule: CompanyRule;
  /** The file (under cloudflare-worker/src) that applies the rule. */
  file: string;
  /** What it serves, method and path. */
  routes: readonly string[];
  /** The issue that applies the rule, when that is not this one. */
  appliedBy?: string;
  /** For `own_rule`: the decision that records it. */
  decided?: string;
}

/** Every projection of a directory company record. A route that lands later adds its own line here. */
export const COMPANY_PROJECTIONS: readonly CompanyProjection[] = Object.freeze([
  { key: 'directory_list', rule: 'companies', file: 'routes/research.ts', routes: ['GET /api/research/company-directory'] },
  { key: 'directory_summary', rule: 'companies', file: 'routes/research_company_summary.ts', routes: ['GET /api/research/company-summary (the coverage part of the directory list, D7829)'] },
  { key: 'profile', rule: 'companies', file: 'routes/research.ts', routes: ['GET /api/research/company-directory/:uid', 'GET /api/research/company-directory/:uid?part='] },
  { key: 'publishers', rule: 'companies', file: 'routes/research_company_publishers.ts', routes: ['GET /api/research/company-publishers'] },
  { key: 'record_identity', rule: 'companies', file: 'routes/research_record_identity.ts', routes: ['GET /api/research/record-identity/:kind/:uid (company kind)'] },
  { key: 'business_facts', rule: 'companies', file: 'routes/research_company_facts.ts', routes: ['GET /api/research/company-directory/:uid/facts', 'GET /api/research/company-directory/:uid/completeness', 'GET /api/research/company-facts/search'] },
  { key: 'organizations', rule: 'companies', file: 'routes/research_organizations.ts', routes: ['GET /api/research/organizations/record/:type/:uid (company type)', 'GET /api/research/organizations/:uid (an organization derived from a company record, D7826)'] },
  { key: 'competitive_context', rule: 'own_rule', file: 'routes/research_competitive_contexts.ts', routes: ['/api/research/competitive-contexts (a directory company named in a context: its name only while served to an admitted caller, else not_available)'], decided: 'D7835' },
  { key: 'analysis', rule: 'companies_fields', file: 'routes/competitors.ts', routes: ['POST /api/competitors/analyze', 'GET /api/competitors', 'GET /api/competitors/:id', 'GET /api/competitors/:id/export'] },
  { key: 'analysis_copy', rule: 'companies_fields', file: 'routes/research_project_attachments.ts', routes: ['POST /api/research/projects/:uid/attachments (an analysis copy names its subject)'] },
  { key: 'project_comparisons_company', rule: 'companies_fields', file: 'routes/research_project_comparisons.ts', routes: ['GET /api/research/projects/:uid/comparisons', 'POST /api/research/projects/:uid/subjects', 'POST /api/research/projects/:uid/comparisons', 'POST /api/research/projects/with-comparison', 'POST /api/research/projects/:uid/comparisons/:comparisonUid/members'] },
  { key: 'project_comparisons_fund', rule: 'funds', file: 'routes/research_project_comparisons.ts', routes: ['the same routes, fund kind'] },
  { key: 'comparison_table_company', rule: 'companies_fields', file: 'services/researchComparisonTable.ts', routes: ['GET /api/research/projects/:uid/comparisons/:comparisonUid/table (company kind, D7841)'] },
  { key: 'comparison_table_fund', rule: 'funds', file: 'services/researchComparisonTable.ts', routes: ['the same route, fund kind (D7841)'] },
  { key: 'validate_competitor_picker', rule: 'companies_fields', file: 'services/records/validate.ts', routes: ['the Validate competitor picker (its directory list)', 'the competitor record’s Research › Companies link'] },
  { key: 'validate_competitor_writer', rule: 'companies_fields', file: 'routes/cycle_validate.ts', routes: ['POST the Validate competitor writer with a directory_uid'] },
  { key: 'sector_pages', rule: 'sector', file: 'routes/research_sectors.ts', routes: ['GET /api/research/sectors', 'GET /api/research/sectors/:slug'] },
  { key: 'markets_geographies', rule: 'sector', file: 'routes/research_markets.ts', routes: ['the Markets and Geographies reads'], appliedBy: '#7834' },
  { key: 'overview_totals', rule: 'counts', file: 'routes/research_overview.ts', routes: ['GET /api/research/overview'] },
  { key: 'fund_list', rule: 'fund_list', file: 'routes/research.ts', routes: ['GET /api/research/fund-directory'] },
  { key: 'price_observations', rule: 'companies_fields', file: 'routes/competitor_prices.ts', routes: ['GET /api/competitor-prices', 'GET /api/competitor-prices/series', 'GET /api/competitor-prices/proposals', 'POST /api/competitor-prices', 'POST /api/competitor-prices/:uid/withdraw'] },
  { key: 'study_alternatives', rule: 'own_rule', file: 'routes/research_study_alternatives.ts', routes: ['a kept subject name and a uid only'], decided: 'D7724' },
  { key: 'study_competitor_refs', rule: 'own_rule', file: 'services/studyRefs/competitor.ts', routes: ['a kept subject name and a uid only'], decided: 'D7724' },
  { key: 'partnership_prospects', rule: 'companies', file: 'routes/research_partnership_prospects.ts', routes: ['POST /api/research/partnership-prospects', 'GET /api/research/partnership-prospects', 'GET /api/research/partnership-prospects/vocabulary', 'GET /api/research/partnership-prospects/export', 'GET /api/research/partnership-prospects/:uid', 'PATCH /api/research/partnership-prospects/:uid', 'POST /api/research/partnership-prospects/:uid/close'] },
]);

/** Files that read directory company data and return no directory company record to a member, with why. */
export const NOT_PROJECTIONS: Readonly<Record<string, string>> = Object.freeze({
  'routes/research_markets.ts#listed': 'The Listed companies read returns no directory company record.',
  'routes/research_company_mapping.ts': 'Admin writes (requireAdmin): recompute and sector overrides; no member read.',
  'routes/research_company_reviews.ts': 'Admin writes to the review ledger (requireAdmin); no member read.',
  'routes/research_company_summary.ts#recompute': 'POST /api/research/company-summary/recompute: admin only (requireAdmin); answers when and from what the summary was computed, no company record (D7829).',
  'services/researchFundOrgRole.ts': 'Read by the fund directory, the fund profile and the fund mandate (D7844). Its own viewer rule (D7826) hides a company-linked organisation from an account the Companies rule does not admit, and from every account while that company is not served (REACHABLE_COMPANIES), so it returns no directory company record.',
  'routes/research_project_findings.ts': 'Reads the analysis copies attachments already stored; the subject was decided when the copy was made (analysis_copy).',
});

/** Projections that land with a later issue, listed until their reader is on main. */
export const EXPECTED_PROJECTIONS: Readonly<Record<string, string>> = Object.freeze({
  network_directory_record: '#7674: a company or fund record reached from a Network directory organisation through #7672’s bridge. It answers as the record’s own profile route answers that account; a held or withdrawn record shows its state; a refused account gets the one refusal and no sign the record exists.',
});
