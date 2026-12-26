/**
 * Lazy schema-bootstrap helper for the discovery_interviews.featured
 * column (Task #18). Mirrors `ensurePartnerDirectoryColumns()` /
 * `ensureAdvisorWeekColumn()` — the canonical migration is
 * `072_discovery_interview_featured.sql`, but this helper guarantees the
 * column exists on first request so the worker is self-healing on
 * environments where the migration has not been applied yet.
 *
 * Every helper here runs through `runSchemaBootstrap`, which reads the columns
 * once per binding and issues no ALTER for one that exists, and is remembered as
 * ready only when it succeeded (#5343).
 */
import type { Env } from '../types';
import { bindingKey, runSchemaGroups } from '../util/schemaBootstrap';

const READY = new WeakMap<object, boolean>();
const RATING_READY = new WeakMap<object, boolean>();
const ICP_READY = new WeakMap<object, boolean>();

/**
 * Ensure `discovery_interviews.icp_fit` (TEXT, nullable) exists. Canonical
 * migration is `161_discovery_icp_fit.sql`. Stores the founder's ICP-fit
 * judgement per interview ('strong' | 'partial' | 'none'); null means "not
 * yet assessed" and is never counted as "not ICP" by any consumer.
 *
 * Unlike the featured/rating helpers this one reports whether the column is
 * actually usable, so a caller can degrade to "ICP fit unavailable" instead
 * of emitting SQL that would fail with `no such column`. Readiness is cached
 * only on success — a failed ALTER must not be remembered as ready.
 */
export async function ensureDiscoveryIcpFitColumn(env: Env): Promise<boolean> {
  if (ICP_READY.get(bindingKey(env))) return true;
  const ok = await runSchemaGroups(env, 'discoveryInterviewSchema', [[
    `ALTER TABLE discovery_interviews ADD COLUMN icp_fit TEXT`,
  ]]);
  if (ok) ICP_READY.set(bindingKey(env), true);
  return ok;
}

const EVIDENCE_READY = new WeakMap<object, boolean>();

/**
 * Ensure migration 211's two interview columns exist: `quote_consent`
 * (INTEGER, nullable) and `interviewee_company` (TEXT, nullable). Canonical
 * migration is `211_founder_validate_evidence.sql`; this keeps the worker
 * self-healing on an environment where it has not been applied, the same way
 * `ensureDiscoveryIcpFitColumn` does for 161.
 *
 * Same contract as the icp_fit helper: reports whether the columns are usable,
 * and caches readiness only on success. Both columns are nullable ON PURPOSE —
 * NULL is "not recorded", and for consent that is a different fact from "no".
 * No DEFAULT is added here for the same reason none is in the migration.
 */
export async function ensureDiscoveryEvidenceColumns(env: Env): Promise<boolean> {
  if (EVIDENCE_READY.get(bindingKey(env))) return true;
  const ok = await runSchemaGroups(env, 'discoveryInterviewSchema', [[
    `ALTER TABLE discovery_interviews ADD COLUMN quote_consent INTEGER`,
    `ALTER TABLE discovery_interviews ADD COLUMN interviewee_company TEXT`,
  ]]);
  if (ok) EVIDENCE_READY.set(bindingKey(env), true);
  return ok;
}

const RECORDING_READY = new WeakMap<object, boolean>();

/**
 * Ensure migration 215's eight recording columns exist. Canonical migration is
 * `215_interview_recordings.sql`; this keeps the worker self-healing on an
 * environment where it has not been applied, the same way the two helpers above
 * do for 161 and 211.
 *
 * Reports usability rather than assuming it, and caches readiness only on
 * success — a failed ALTER remembered as ready is a 500 on every later request
 * instead of one degraded reply.
 *
 * Eight literal statements rather than a loop: `check-sql-prepare` refuses any
 * `${}` inside `DB.prepare`, and it is right to. A column name built at runtime
 * is exactly the shape that guard exists to keep out, even when the only source
 * is a const tuple in the same file.
 */
export async function ensureDiscoveryRecordingColumns(env: Env): Promise<boolean> {
  if (RECORDING_READY.get(bindingKey(env))) return true;
  const ok = await runSchemaGroups(env, 'discoveryInterviewSchema', [[
    `ALTER TABLE discovery_interviews ADD COLUMN recording_r2_key TEXT`,
    `ALTER TABLE discovery_interviews ADD COLUMN recording_mime TEXT`,
    `ALTER TABLE discovery_interviews ADD COLUMN recording_size_bytes INTEGER`,
    `ALTER TABLE discovery_interviews ADD COLUMN recording_duration_sec INTEGER`,
    `ALTER TABLE discovery_interviews ADD COLUMN recording_uploaded_at TEXT`,
    `ALTER TABLE discovery_interviews ADD COLUMN transcript TEXT`,
    `ALTER TABLE discovery_interviews ADD COLUMN transcribed_at TEXT`,
    `ALTER TABLE discovery_interviews ADD COLUMN transcribed_by_model TEXT`,
  ]]);
  if (ok) RECORDING_READY.set(bindingKey(env), true);
  return ok;
}

/**
 * Task #14 sibling: ensure `discovery_interviews.validation_rating`
 * (INTEGER 0-5) and `validation_comment` (TEXT) exist. Canonical
 * migration is `074_discovery_validation_rating.sql`; this helper
 * keeps the worker self-healing on prod where 074 has not been applied
 * yet so the Spin-Out Demo Day deck's RatingDistribution component
 * renders without a 500.
 */
export async function ensureDiscoveryValidationRatingColumns(env: Env): Promise<void> {
  if (RATING_READY.get(bindingKey(env))) return;
  const ok = await runSchemaGroups(env, 'discoveryInterviewSchema', [[
    `ALTER TABLE discovery_interviews ADD COLUMN validation_rating INTEGER`,
    `ALTER TABLE discovery_interviews ADD COLUMN validation_comment TEXT`,
  ]]);
  if (ok) RATING_READY.set(bindingKey(env), true);
}

export async function ensureDiscoveryInterviewFeaturedColumn(env: Env): Promise<void> {
  if (READY.get(bindingKey(env))) return;
  const ok = await runSchemaGroups(env, 'discoveryInterviewSchema', [[
    `ALTER TABLE discovery_interviews ADD COLUMN featured INTEGER NOT NULL DEFAULT 0`,
    `CREATE INDEX IF NOT EXISTS idx_discovery_interviews_project_featured
       ON discovery_interviews (project_id, featured)`,
  ]]);
  if (ok) READY.set(bindingKey(env), true);
}
