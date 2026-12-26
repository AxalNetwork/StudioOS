/**
 * Task #68 — Public Job Board: lazy schema bootstrap.
 *
 * Shape-only mirror of sql/migrations/131_job_board.sql so dev/preview D1
 * (which never runs `wrangler d1 execute`) still serves the job-board routes.
 * Every statement is `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT
 * EXISTS` — additive, idempotent, and NEVER seeds a row. Each router calls
 * `ensureJobBoardSchema(env)` before touching the tables (same lazy-bootstrap
 * pattern as services/eventsSchema.ts).
 *
 * NB: unrelated to models/jobs.ts (the async work QUEUE — queue_jobs). This is
 * the founder-facing hiring board.
 */
import type { Env } from '../types';
import { bindingKey, runSchemaGroups } from '../util/schemaBootstrap';

const READY = new WeakMap<object, boolean>();

/** What the three job-board routers answer (503) while the tables are not usable. */
export const JOB_BOARD_NOT_READY = {
  code: 'job_board_schema_not_ready',
  message: 'The job board is not available right now. Nothing was changed. Please try again in a moment.',
};

const STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS job_postings (
     id               INTEGER PRIMARY KEY AUTOINCREMENT,
     slug             TEXT NOT NULL UNIQUE,
     host_user_id     INTEGER REFERENCES users(id),
     project_id       INTEGER REFERENCES projects(id),
     title            TEXT NOT NULL,
     employment_type  TEXT NOT NULL DEFAULT 'full_time',
     location_text    TEXT,
     remote           INTEGER NOT NULL DEFAULT 0,
     seniority        TEXT NOT NULL DEFAULT 'mid',
     summary          TEXT,
     description      TEXT,
     status           TEXT NOT NULL DEFAULT 'draft',
     admin_published  INTEGER NOT NULL DEFAULT 0,
     review_notes     TEXT,
     team             TEXT,
     target_start     TEXT,
     created_at       TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_job_postings_public_feed
     ON job_postings (status, admin_published, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_job_postings_host
     ON job_postings (host_user_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_job_postings_project
     ON job_postings (project_id)`,
  `CREATE INDEX IF NOT EXISTS idx_job_postings_status
     ON job_postings (status, created_at)`,
  `CREATE TABLE IF NOT EXISTS job_applications (
     id             INTEGER PRIMARY KEY AUTOINCREMENT,
     posting_id     INTEGER NOT NULL REFERENCES job_postings(id),
     user_id        INTEGER REFERENCES users(id),
     name           TEXT,
     email          TEXT NOT NULL,
     cover_note     TEXT,
     linkedin_url   TEXT,
     portfolio_url  TEXT,
     resume_key     TEXT,
     resume_name    TEXT,
     status         TEXT NOT NULL DEFAULT 'submitted',
     stage          TEXT NOT NULL DEFAULT 'applied'
                    CHECK (stage IN ('applied', 'screen', 'interview', 'offer', 'hired', 'declined')),
     stage_changed_at TEXT,
     stage_changed_by INTEGER REFERENCES users(id),
     created_at     TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
     UNIQUE (posting_id, email)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_job_applications_posting
     ON job_applications (posting_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_job_applications_user
     ON job_applications (user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_job_applications_email
     ON job_applications (email)`,
  // D664 (migration 443): a team and target start on a role, a moving stage on
  // an application. `runSchemaBootstrap` skips each one whose column exists.
  `ALTER TABLE job_postings ADD COLUMN team TEXT`,
  `ALTER TABLE job_postings ADD COLUMN target_start TEXT`,
  `ALTER TABLE job_applications ADD COLUMN stage TEXT NOT NULL DEFAULT 'applied' CHECK (stage IN ('applied', 'screen', 'interview', 'offer', 'hired', 'declined'))`,
  `ALTER TABLE job_applications ADD COLUMN stage_changed_at TEXT`,
  `ALTER TABLE job_applications ADD COLUMN stage_changed_by INTEGER REFERENCES users(id)`,
  // D691 (migration 462): Open a role's compensation band, on the record unless its founder shows it (#2181).
  `ALTER TABLE job_postings ADD COLUMN comp_min_cents INTEGER`,
  `ALTER TABLE job_postings ADD COLUMN comp_max_cents INTEGER`,
  `ALTER TABLE job_postings ADD COLUMN comp_currency TEXT`,
  `ALTER TABLE job_postings ADD COLUMN equity_pct REAL CHECK (equity_pct IS NULL OR equity_pct BETWEEN 0 AND 100)`,
  // #2181 (migration 507): the founder's switch that shows the band on the public board, off by default.
  `ALTER TABLE job_postings ADD COLUMN comp_public INTEGER NOT NULL DEFAULT 0 CHECK (comp_public IN (0, 1))`,
  // D931 (migration 550): when a posting entered the review queue, written by submitForReview.
  `ALTER TABLE job_postings ADD COLUMN submitted_at TEXT`,
  // D1121 (migration 609): when an admin last approved a posting onto the board.
  `ALTER TABLE job_postings ADD COLUMN published_at TEXT`,
];

/**
 * True when the job-board tables are usable. False after a genuine failure,
 * which is not remembered: the routers answer 503 and the next request tries
 * again (#5343).
 */
export async function ensureJobBoardSchema(env: Env): Promise<boolean> {
  if (READY.get(bindingKey(env))) return true;
  // Production migrations own this schema. Keep the lazy setup for local and
  // preview databases only; do not spend a public request on DDL at the edge.
  if (env.ENVIRONMENT === 'production') {
    READY.set(bindingKey(env), true);
    return true;
  }
  const ok = await runSchemaGroups(env, 'jobBoardSchema', [STATEMENTS]);
  if (ok) READY.set(bindingKey(env), true);
  return ok;
}
