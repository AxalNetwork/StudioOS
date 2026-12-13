/** D7822 part 2 (#7822): a shared, synthetic register fixture. It writes code-only register companies, and the crosswalk
 * lines that place them, into a migrated test database, so the summary (#7829), the Companies filters (#7830) and the
 * Markets pages (#7834) assert mapping shares on one set of rows instead of restating codes.
 *
 * Every scheme name, code, title, market and company here is synthetic. The national scheme's lines name `nace_rev21`
 * (owner answer A on #7822) as their parent, as the 2025 register revisions do. No publisher list is read, no network is
 * used, and nothing here is a reviewed production line: the reviewed register file is S04's, and waits on #7822.
 *
 * The crosswalk SQL is written by the repository's own generator (`buildRegisterCrosswalk`), so the fixture cannot drift
 * from what a reviewed register file would seed.
 */
import type { DatabaseSync } from 'node:sqlite';
import { buildRegisterCrosswalk } from '../../scripts/build-classification-crosswalk.mjs';

/** The synthetic national scheme (a 2025 register revision) and the European parent its lines name. */
export const REGISTER_SCHEME = Object.freeze({ scheme: 'Synthetic SN', scheme_version: '2025' });
export const REGISTER_PARENT = Object.freeze({ scheme: 'nace_rev21', scheme_version: '2.1' });
/** A version of the same scheme that has no crosswalk line: a code under it stays not yet considered. */
export const UNLINED_VERSION = '2007';

export const REGISTER_MARKET = Object.freeze({ slug: 'synthetic-register-ads', name: 'Synthetic register advertising' });

const source = (scheme: string, scheme_version: string) => ({
  scheme, scheme_version, publisher: 'Synthetic publisher', licence: 'Synthetic licence',
  source_url: 'https://example.invalid/register-list', retrieved_on: '2026-12-03',
});

/** The reviewed synthetic register crosswalk file: one mapped line and one outside line, each naming its nace_rev21 parent. */
export const REGISTER_CROSSWALK_FILE = Object.freeze({
  reviewed_on: '2026-12-03',
  reviewer: 'Synthetic owner',
  schemes: [source(REGISTER_SCHEME.scheme, REGISTER_SCHEME.scheme_version), source(REGISTER_PARENT.scheme, REGISTER_PARENT.scheme_version)],
  lines: [
    {
      ...REGISTER_SCHEME, code: '73.110', match_kind: 'exact', title: 'Synthetic advertising agency activity',
      state: 'mapped', market_slug: REGISTER_MARKET.slug, reason: 'The activity is the market’s own.',
      parent: { ...REGISTER_PARENT, code: '73.11', title: 'Synthetic parent advertising activity' },
    },
    {
      ...REGISTER_SCHEME, code: '01.110', match_kind: 'exact', title: 'Synthetic cereal growing',
      state: 'outside_tracked_markets', market_slug: null, reason: 'No tracked market covers growing crops.',
      parent: { ...REGISTER_PARENT, code: '01.11', title: 'Synthetic parent cereal growing' },
    },
  ],
});

export type RegisterShape = 'mapped_by_code' | 'outside_by_code' | 'unlined_version' | 'held_mapped_by_code';
export interface RegisterCompany {
  uid: string; shape: RegisterShape; name: string; country: string;
  scheme_version: string; code: string;
  review: 'held' | null;
  /** What `recomputeCompanyClassifications` stores for it, and whether the served directory counts it. */
  expected: { state: string; market_slug: string | null; method: 'code' | null; industry_code: string | null; counted: boolean };
}

/** The four shapes requested on #7822 (comment 7551809403). Every company is code-only: no sector label, no native label. */
export const REGISTER_COMPANIES: readonly RegisterCompany[] = Object.freeze([
  { uid: 'reg-fx-mapped', shape: 'mapped_by_code', name: 'Synthetic Mapped Register AS', country: 'Norway',
    scheme_version: '2025', code: '73.110', review: null,
    expected: { state: 'mapped', market_slug: REGISTER_MARKET.slug, method: 'code', industry_code: '73.11', counted: true } },
  { uid: 'reg-fx-outside', shape: 'outside_by_code', name: 'Synthetic Outside Register AS', country: 'Norway',
    scheme_version: '2025', code: '01.110', review: null,
    expected: { state: 'outside_tracked_markets', market_slug: null, method: 'code', industry_code: '01.11', counted: true } },
  { uid: 'reg-fx-unlined', shape: 'unlined_version', name: 'Synthetic Unlined Register AS', country: 'Norway',
    scheme_version: UNLINED_VERSION, code: '73.110', review: null,
    expected: { state: 'not_yet_considered', market_slug: null, method: null, industry_code: null, counted: true } },
  { uid: 'reg-fx-held', shape: 'held_mapped_by_code', name: 'Synthetic Held Register AS', country: 'Norway',
    scheme_version: '2025', code: '73.110', review: 'held',
    // The mapping is computed for every physical row, held ones included; the served directory does not count it.
    expected: { state: 'mapped', market_slug: REGISTER_MARKET.slug, method: 'code', industry_code: '73.11', counted: false } },
]);

/**
 * Writes the market, the crosswalk lines and the four companies into a database migrated to main's schema. Returns the
 * rows written. It reads no network and deletes nothing, so a test may add its own rows beside these. Companies are
 * inserted in the order given; pass a reordering to check that the order does not matter.
 */
export function seedRegisterFixtures(db: DatabaseSync, companies: readonly RegisterCompany[] = REGISTER_COMPANIES) {
  db.prepare(`INSERT OR IGNORE INTO research_market_directory (slug, name, company_count, source_name, source_boundary, as_of)
    VALUES (?, ?, 0, 'Synthetic', 'Synthetic only', '2026-12-03')`).run(REGISTER_MARKET.slug, REGISTER_MARKET.name);
  db.exec(buildRegisterCrosswalk(REGISTER_CROSSWALK_FILE, 'synthetic register fixture'));
  const company = db.prepare(`INSERT INTO research_company_directory (uid, name, website, country, as_of, source_name, source_url)
    VALUES (?, ?, '', ?, '2026-12-01', 'Synthetic register', 'https://example.invalid/register-record')`);
  const native = db.prepare(`INSERT INTO research_company_classifications
    (company_uid, scheme, scheme_version, code, native_label, language, source, position) VALUES (?, ?, ?, ?, NULL, NULL, 'Synthetic register', 0)`);
  const review = db.prepare(`INSERT INTO research_company_reviews (uid, status, reason_code, reviewer, reviewed_on)
    VALUES (?, 'held', 'quality_hold', 1, '2026-12-02 09:00:00')`);
  for (const c of companies) {
    company.run(c.uid, c.name, c.country);
    native.run(c.uid, REGISTER_SCHEME.scheme, c.scheme_version, c.code);
    if (c.review === 'held') review.run(c.uid);
  }
  return { market: REGISTER_MARKET, companies, uids: companies.map((c) => c.uid) };
}
