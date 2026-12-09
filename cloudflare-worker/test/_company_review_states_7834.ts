/**
 * A shared fixture for #7834 (S25), prepared by S13 from #7824's consistency test: one company in each review state
 * (listed, held, withdrawn, excluded), all in one market, one country and one tracked sector, so a read over the raw
 * directory and a read over the served rows give different counts. Synthetic records only.
 */
import { DatabaseSync } from 'node:sqlite';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';

export const REVIEW_STATES = ['listed', 'held', 'withdrawn', 'excluded'] as const;
export type ReviewState = typeof REVIEW_STATES[number];
export const STATE_UID = (s: ReviewState) => `co-${s}`;
/** The one label every fixture company carries; the crosswalk maps it to the market below. */
export const FIXTURE_SECTOR_LABEL = 'financial services';
export const FIXTURE_MARKET = 'fintech';
export const FIXTURE_COUNTRY = { name: 'Germany', code: 'DE' } as const;
/** What a read over the served rows counts (D7823: held, withdrawn and excluded are not counted). */
export const SERVED_COUNT = 1;
/** What a read over the raw directory counts today. */
export const RAW_COUNT = REVIEW_STATES.length;

export function companyReviewStatesFixture(opts: { reviewer?: number } = {}) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec('DELETE FROM research_company_directory');
  const reviewer = opts.reviewer ?? 990;
  db.prepare(`INSERT INTO users (id, email, name, role) VALUES (?, 'fixture-admin@example.test', 'Fixture admin', 'admin')`).run(reviewer);
  const add = db.prepare(`INSERT INTO research_company_directory (uid, name, website, country, sector, founded_year, employee_count, source_name, source_url, as_of)
                          VALUES (?, ?, ?, ?, ?, 2019, 20, 'Synthetic Registry A', 'https://example.test/source', '2026-09-30')`);
  for (const s of REVIEW_STATES) add.run(STATE_UID(s), `${s} Payments`, `https://${s}.example`, FIXTURE_COUNTRY.name, FIXTURE_SECTOR_LABEL);
  db.exec(`INSERT OR IGNORE INTO research_market_directory (slug, name, company_count, source_name, source_boundary, as_of)
           VALUES ('${FIXTURE_MARKET}', 'FinTech', 900, 'Axal', 'supplied', '2026-09-30')`);
  const put = db.prepare(`INSERT INTO research_company_reviews (uid, status, reason_code, reviewer, reviewed_on) VALUES (?, ?, ?, ?, '2026-11-20')`);
  put.run(STATE_UID('held'), 'held', 'quality_hold', reviewer);
  put.run(STATE_UID('withdrawn'), 'withdrawn', 'source_withdrawn', reviewer);
  put.run(STATE_UID('excluded'), 'excluded', 'out_of_scope', reviewer);
  return { db, env: { DB: d1Over(db), JWT_SECRET: 'unit-company-review-states-fixture-7834-0123', ENVIRONMENT: 'development' } as any, reviewer };
}
