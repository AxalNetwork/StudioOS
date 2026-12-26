/**
 * D10433 (#10433) — one invented corpus for the Research company and fund directories. Every name, list and figure
 * here is made up; hosts are under `.example`. Tests load it with `loadDirectoryCorpus(db)` over migrated tables.
 *
 * What the crosswalk makes of a place or a focus (`code`, `hq_codes`, `markets`) is written by hand, so a test that
 * compares counts with this file does not ask the crosswalk to check itself.
 */
import type { DatabaseSync } from 'node:sqlite';

export type Review = 'admitted' | 'held' | 'excluded' | 'withdrawn';

export interface CorpusCompany {
  /** `website` is required by the table, so a missing one is blank text. */
  uid: string; name: string; website: string; country: string | null;
  /** The ISO code `country` stands for; null when it is blank or no known country. */
  code: string | null;
  year: number | null; sector: string | null; funding: number | null; currency: string | null;
  last_round: number | null; revenue: number | null; employees: number | null;
  /** Its review; null when none is recorded, which is served. */
  review: Review | null;
  legal_name?: string; aliases?: string[];
}

export interface CorpusFund {
  uid: string; name: string; number: string | null; hq: string | null; hq_codes: string[]; focus: string | null; markets: string[];
  size_cents: number | null; currency: string | null; year: number | null; lps: string | null; eif: 0 | 1; eifo: 0 | 1;
  kind: 'vehicle' | 'manager' | 'accelerator' | 'resource' | null; list: string;
  legal_name?: string; aliases?: string[];
}

/** 66 characters: longer than the 48 a 50-byte LIKE pattern leaves for a term. */
export const LONG_COMPANY_PREFIX = 'Northwind Instrumentation and Measurement Holdings of the Invented';
export const LONG_FUND_PREFIX = 'Southbank Patient Capital Partners for the Invented Industries Fund';

const co = (uid: string, name: string, rest: Partial<CorpusCompany> = {}): CorpusCompany => ({
  uid, name, website: `https://${uid}.example`, country: null, code: null, year: null, sector: null, funding: null, currency: null,
  last_round: null, revenue: null, employees: null, review: null, ...rest,
});

export const COMPANIES: readonly CorpusCompany[] = [
  co('long-one', `${LONG_COMPANY_PREFIX} One`, { country: 'Germany', code: 'DE', year: 2001, sector: 'Quantum Widgets', funding: 5_000_000, currency: 'USD', employees: 40 }),
  co('long-two', `${LONG_COMPANY_PREFIX} Two`, { country: 'Germany', code: 'DE', year: 2002, sector: 'Quantum Widgets', funding: 7_000_000, currency: 'USD' }),
  co('accented', 'Café Éclair Systems', { country: 'France', code: 'FR', year: 2010, sector: 'Bakery Tools', revenue: 900_000 }),
  co('plain', 'Cafe Eclair Supply', { country: 'France', code: 'FR', year: 2011, sector: 'Bakery Tools' }),
  // The same name twice, with every sort key tied: only the uid orders them.
  co('twin-a', 'Twin Pines', { country: 'USA', code: 'US', year: 2015, sector: 'Forestry', funding: 3_000_000, currency: 'EUR' }),
  co('twin-b', 'Twin Pines', { country: 'United States', code: 'US', year: 2015, sector: 'Forestry', funding: 3_000_000, currency: 'EUR' }),
  // Same letters, another case: one place in a case-insensitive order.
  co('twin-c', 'TWIN PINES', { country: 'United States', code: 'US', year: 2015, sector: 'forestry' }),
  co('dollar', 'Dollar Mill', { country: 'Spain', code: 'ES', year: 2018, sector: 'Milling', funding: 1_000_000, currency: 'USD', last_round: 400_000 }),
  co('euro', 'Euro Mill', { country: 'Spain', code: 'ES', year: 2019, sector: 'Milling', funding: 9_000_000, currency: 'EUR', revenue: 2_000_000, employees: 12 }),
  co('pound', 'Pound Mill', { country: 'Atlantis', year: 2020, sector: 'Milling', funding: 2_000_000, currency: 'GBP' }),
  co('zero', 'Zero Raised', { country: 'Atlantis', year: 2021, funding: 0, currency: 'USD', revenue: 0, employees: 0 }),
  co('percent', '100%_Proof Labs', { country: 'Germany', code: 'DE', year: 1999, sector: 'Distilling' }),
  // Nothing recorded but a name; and blanks that are not nulls.
  co('bare', 'Bare Record', { website: '' }),
  co('blank', 'Blank Record', { website: ' ', country: ' ', sector: ' ' }),
  // Found by its own name today. Its other names are recorded, and the company search does not read them.
  co('renamed', 'Heliotrope', { country: 'Switzerland', code: 'CH', year: 2005, legal_name: 'Violet Dawn Holding AG', aliases: ['Turnsole'] }),
  co('admitted', 'Reviewed Mill', { country: 'Spain', code: 'ES', year: 2018, sector: 'Milling', review: 'admitted' }),
  // Never listed, counted or offered as a filter value.
  co('held', 'Held Mill', { country: 'Spain', code: 'ES', year: 2018, sector: 'Milling', funding: 8_000_000, currency: 'USD', review: 'held' }),
  co('excluded', 'Excluded Mill', { country: 'Iceland', code: 'IS', year: 2018, sector: 'Hidden Sector', employees: 9, review: 'excluded' }),
  co('withdrawn', 'Withdrawn Mill', { country: 'Spain', code: 'ES', year: 2018, sector: 'Milling', revenue: 5, review: 'withdrawn' }),
];

/** The invented lists, and each one's terms review: null when no review is recorded. */
export const LISTS: ReadonlyArray<{ name: string; verdict: 'republish allowed' | 'cite only' | 'not allowed' | null }> = [
  { name: 'Invented Open List', verdict: 'republish allowed' },
  { name: 'Invented Cited List', verdict: 'cite only' },
  { name: 'Invented Refused List', verdict: 'not allowed' },
  { name: 'Invented Unreviewed List', verdict: null },
];
const [OPEN, CITED, REFUSED, UNREVIEWED] = LISTS.map((l) => l.name);

const M = 1_000_000_00;
const fund = (uid: string, name: string, rest: Partial<CorpusFund> = {}): CorpusFund => ({
  uid, name, number: null, hq: null, hq_codes: [], focus: null, markets: [], size_cents: null, currency: null, year: null, lps: null,
  eif: 0, eifo: 0, kind: null, list: OPEN, ...rest,
});

export const FUNDS: readonly CorpusFund[] = [
  fund('f-long-one', `${LONG_FUND_PREFIX} One`, { hq: 'Berlin', hq_codes: ['DE'], focus: 'Fintech', markets: ['fintech'], size_cents: 40 * M, currency: 'EUR', year: 2020, lps: 'Invented pension', kind: 'vehicle' }),
  fund('f-long-two', `${LONG_FUND_PREFIX} Two`, { hq: 'Germany', hq_codes: ['DE'], focus: 'Fintech', markets: ['fintech'], size_cents: 60 * M, currency: 'EUR', year: 2021, lps: 'EIF', eif: 1, kind: 'vehicle' }),
  fund('f-accented', 'Évora Partners', { hq: 'Paris', hq_codes: ['FR'], focus: 'Fintech · AI', markets: ['ai', 'fintech'], size_cents: 25 * M, currency: 'EUR', year: 2020, kind: 'manager', list: CITED }),
  fund('f-plain', 'Evora Growth', { hq: 'Paris', hq_codes: ['FR'], focus: 'Robotics', markets: ['robotics'], size_cents: 25 * M - 1, currency: 'EUR', year: 2020, kind: 'manager', list: CITED }),
  // One manager name, two vehicles told apart by number; every sort key tied.
  fund('f-twin-1', 'Twin Oak', { number: 'II', hq: 'London', hq_codes: ['GB'], focus: 'Robotics', markets: ['robotics'], size_cents: 500 * M, currency: 'EUR', year: 2018, lps: 'EIFO', eifo: 1, kind: 'vehicle' }),
  fund('f-twin-2', 'Twin Oak', { number: 'III', hq: 'London', hq_codes: ['GB'], focus: 'Robotics', markets: ['robotics'], size_cents: 500 * M, currency: 'EUR', year: 2018, lps: 'Invented family office', kind: 'vehicle' }),
  fund('f-dollar', 'Dollar Vessel', { hq: 'Bay Area, Israel', hq_codes: ['IL', 'US'], focus: 'Healthtech', markets: ['digital-health'], size_cents: 30 * M, currency: 'USD', year: 2022, kind: 'vehicle' }),
  fund('f-pound', 'Pound Vessel', { hq: 'London', hq_codes: ['GB'], focus: 'Underwater basketry', size_cents: 120 * M, currency: 'GBP', year: 2022, kind: 'accelerator', list: CITED }),
  fund('f-uncoded', 'Uncoded Vessel', { hq: 'Nowhereville', focus: 'Deep Tech', markets: ['deeptech'], size_cents: 70 * M, year: 2023, kind: 'resource' }),
  fund('f-bare', 'Bare Vessel'),
  fund('f-blank', 'Blank Vessel', { hq: ' ', focus: ' ', lps: ' ' }),
  fund('f-renamed', 'Marigold', { hq: 'Madrid', hq_codes: ['ES'], year: 2019, legal_name: 'Crimson Dusk Management SL', aliases: ['Calendula'], kind: 'manager' }),
  // Withheld: a refused list, and a list nobody has reviewed.
  fund('f-refused', 'Refused Vessel', { hq: 'Berlin', hq_codes: ['DE'], focus: 'Fintech', markets: ['fintech'], size_cents: 45 * M, currency: 'EUR', year: 2020, eif: 1, lps: 'EIF', kind: 'vehicle', list: REFUSED }),
  fund('f-unreviewed', 'Unreviewed Vessel', { hq: 'Berlin', hq_codes: ['DE'], focus: 'Fintech', markets: ['fintech'], size_cents: 45 * M, currency: 'EUR', year: 2020, kind: 'vehicle', list: UNREVIEWED }),
];

const HIDDEN: readonly Review[] = ['held', 'excluded', 'withdrawn'];
/** The rows the access rules leave, written here by hand and not read from the services. */
export const servedCompanies = () => COMPANIES.filter((c) => !c.review || !HIDDEN.includes(c.review));
export const servedFunds = () => FUNDS.filter((f) => ['republish allowed', 'cite only'].includes(LISTS.find((l) => l.name === f.list)?.verdict ?? ''));

/** Write the corpus into the migrated tables, replacing whatever rows a migration put in them. */
export function loadDirectoryCorpus(db: DatabaseSync): void {
  db.exec(`DELETE FROM research_company_directory; DELETE FROM research_fund_directory;
    DELETE FROM research_fund_sources; DELETE FROM research_fund_list_defaults;
    DELETE FROM research_record_names; DELETE FROM research_record_identifiers;`);
  const names = db.prepare(`INSERT INTO research_record_names (record_kind, record_uid, name_type, name, source_name) VALUES (?, ?, ?, ?, 'Invented register')`);
  const nameRows = (kind: string, r: { uid: string; legal_name?: string; aliases?: string[] }) => {
    if (r.legal_name) names.run(kind, r.uid, 'legal', r.legal_name);
    for (const a of r.aliases ?? []) names.run(kind, r.uid, 'alias', a);
  };
  const company = db.prepare(`INSERT INTO research_company_directory (uid, name, website, country, founded_year, sector, source_name, source_url, as_of,
      funding_total, funding_currency, last_funding_amount, revenue, employee_count)
    VALUES (?, ?, ?, ?, ?, ?, 'Invented register', 'https://register.example/x', '2026-10-04', ?, ?, ?, ?, ?)`);
  const review = db.prepare(`INSERT INTO research_company_reviews (uid, status, reason_code, reviewer, reviewed_on) VALUES (?, ?, ?, 1, '2026-10-05')`);
  // Written in reverse, so an answer in the order of insertion is never the right one by luck.
  for (const c of [...COMPANIES].reverse()) {
    company.run(c.uid, c.name, c.website, c.country, c.year, c.sector, c.funding, c.currency, c.last_round, c.revenue, c.employees);
    if (c.review) review.run(c.uid, c.review, c.review === 'admitted' ? 'verified' : 'quality_hold');
    nameRows('company', c);
  }
  const list = db.prepare(`INSERT INTO research_fund_sources (source_name, title, terms_status, terms_quote, evidence_url, evidence, verdict, verdict_reason, reviewed_on)
    VALUES (?, ?, 'found', 'Invented terms.', 'https://terms.example/x', 'Invented.', ?, 'Invented.', '2026-10-05')`);
  for (const l of LISTS) if (l.verdict) list.run(l.name, l.name, l.verdict);
  const row = db.prepare(`INSERT INTO research_fund_directory (uid, name, fund_number, hq, sector_focus, fund_size_cents, fund_size_currency, fund_year,
      notable_lps, eif_flag, eifo_flag, record_kind, source_name, source_url, as_of)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'https://lists.example/x', '2026-10-04')`);
  for (const f of [...FUNDS].reverse()) {
    row.run(f.uid, f.name, f.number, f.hq, f.focus, f.size_cents, f.currency, f.year, f.lps, f.eif, f.eifo, f.kind, f.list);
    nameRows('fund', f);
  }
}
